/**
 * 貼連結匯入：管理員手動貼單篇 Dcard 連結時，嘗試抓文章文字。
 * 不是整批爬蟲：不翻板、不搜尋蒐集，只抓管理員貼上的連結。
 * 瀏覽器直連 Dcard 會被 CORS 擋，改走公開 CORS 代理；抓不到就 throw，
 * 由呼叫端改用 Gemini URL context 或提示改貼全文，絕不假裝成功。
 */

/** 從貼上文字擷取 Dcard 文章連結（一行一個，也容許混在文字裡）。 */
export function extractDcardUrls(raw: string): string[] {
  const found = raw.match(/https?:\/\/(?:www\.)?dcard\.tw\/[^\s"'<>]+/gi) ?? [];
  const cleaned = found.map((u) => u.replace(/[)\]}>，。；、]+$/, ""));
  return [...new Set(cleaned)];
}

const PROXIES: ((url: string) => string)[] = [
  (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
  (u) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}`,
];

function looksBlocked(html: string): boolean {
  return /cloudflare|attention required|just a moment|verify you are human|cf-challenge/i.test(html.slice(0, 4000));
}

/** 從 Dcard 頁面 HTML 擷取文章內文（__NEXT_DATA__ JSON 優先，退回 og:description／正文文字）。 */
export function extractArticleText(html: string): string {
  // __NEXT_DATA__ 裡通常有 post content
  const nextData = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (nextData) {
    try {
      const json = JSON.parse(nextData[1]) as unknown;
      const contents: string[] = [];
      const walk = (v: unknown) => {
        if (!v || typeof v !== "object") return;
        const o = v as Record<string, unknown>;
        if (typeof o.content === "string" && o.content.length > 80 &&
            (typeof o.title === "string" || typeof o.forumAlias === "string" || o.id != null)) {
          contents.push(`${typeof o.title === "string" ? `${o.title}\n` : ""}${o.content}`);
        }
        for (const x of Object.values(o)) walk(x);
      };
      walk(json);
      const best = contents.sort((a, b) => b.length - a.length)[0];
      if (best && best.length > 100) return best.trim();
    } catch { /* 落到下方文字擷取 */ }
  }
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("script,style,nav,header,footer").forEach((el) => el.remove());
    const title = doc.querySelector("h1")?.textContent?.trim() ?? "";
    const body = (doc.body?.innerText ?? "").replace(/\n{3,}/g, "\n\n").trim();
    if (body.length > 200) return `${title ? `${title}\n` : ""}${body}`;
    const og = doc.querySelector('meta[property="og:description"]')?.getAttribute("content") ?? "";
    if (og.length > 100) return `${title ? `${title}\n` : ""}${og}`;
  }
  return "";
}

/** 逐一嘗試公開代理抓文章文字；全失敗 throw 中文原因。 */
export async function fetchArticleText(url: string): Promise<string> {
  const errors: string[] = [];
  for (const proxy of PROXIES) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 25_000);
      const res = await fetch(proxy(url), { signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) { errors.push(`代理回 HTTP ${res.status}`); continue; }
      const html = await res.text();
      if (looksBlocked(html)) { errors.push("Dcard 擋下代理抓取（Cloudflare）"); continue; }
      const text = extractArticleText(html);
      if (text.length > 100) return text;
      errors.push("抓到的頁面沒有文章內文（可能需登入或已刪除）");
    } catch {
      errors.push("代理連線失敗");
    }
  }
  throw new Error(`抓不到文章文字（${[...new Set(errors)].join("；")}）`);
}
