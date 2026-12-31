import { computeAutoPush, type ImportCandidate } from "./manualImport";

/**
 * Gemini 解析（管理後台專用）：
 * API 金鑰只存管理員這台裝置的 localStorage，由瀏覽器直接呼叫 Gemini，
 * 不進程式碼、不上傳 Firestore、不寫入匯入草稿。
 * 結果轉成與規則解析相同的 ImportCandidate，走同一預覽/對應/儲存流程。
 */

const LS_KEY = "hktt:gemini-api-key:v1";
const LS_MODEL = "hktt:gemini-model:v1";
/**
 * 預設用 flash-lite（快、適合結構化解析）；3.8 Flash 思考量大，長文容易逾時，
 * 只當 fallback。新金鑰可能無權使用舊型號（如 gemini-2.5-flash），不可用自動換下一個。
 */
export const GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
  "gemini-2.5-flash",
] as const;
export type GeminiModel = (typeof GEMINI_MODELS)[number];
export const GEMINI_MODEL: GeminiModel = GEMINI_MODELS[0];
/** 逾時自動重試用的最快型號。 */
const FASTEST_MODEL: GeminiModel = "gemini-3.5-flash-lite";
const TIMEOUT_MS = 180_000;

export function loadGeminiModel(): GeminiModel {
  try {
    const m = localStorage.getItem(LS_MODEL);
    return (GEMINI_MODELS as readonly string[]).includes(m ?? "") ? (m as GeminiModel) : GEMINI_MODEL;
  } catch { return GEMINI_MODEL; }
}
export function saveGeminiModel(model: GeminiModel): void {
  try { localStorage.setItem(LS_MODEL, model); } catch { /* ignore */ }
}

export function loadGeminiKey(): string {
  try { return localStorage.getItem(LS_KEY) ?? ""; } catch { return ""; }
}
export function saveGeminiKey(key: string): void {
  try { localStorage.setItem(LS_KEY, key.trim()); } catch { /* 儲存失敗靜默 */ }
}
export function clearGeminiKey(): void {
  try { localStorage.removeItem(LS_KEY); } catch { /* ignore */ }
}
export function maskGeminiKey(key: string): string {
  const k = key.trim();
  return k.length <= 4 ? "••••" : `••••${k.slice(-4)}`;
}

const PROMPT = `你是台灣中山大學選課心得文章的資料擷取器。把使用者貼上的文章拆成一門一門課程，只輸出符合 schema 的 JSON。

每門課擷取：
- courseName：課名（去掉編號、分類前綴如跨院/博雅/通識/體育、英文分類標記；保留課名本身的括號冊別如（一）、（二）、（中高級））
- teacher：老師姓名，多位以「、」連接；只寫姓氏就只填姓氏；沒寫老師填空字串，不要編造
- sweet：甜（給分友善程度）0–5；標籤「甜/甜度/給分」對應甜
- cool：涼（負擔輕鬆程度）0–5；標籤「涼/涼度/輕鬆度」對應涼
- content：料（內容實用度/收穫）0–5；標籤「料/內容」對應料
- push：推（推薦程度/總評）0–5；標籤「推/推薦/推薦程度/推薦指數/整體評價」對應推；標題下一行單獨的「4/5」也是推
- grade：修課成績原文（如 A+、A-、90分、通過）；沒寫填 null，不要從心得推測
- semester：修課學期，格式如 "1112"（111-2 轉 1112、114上轉 1141、114下轉 1142）；沒寫填 null
- text：該門課的心得內文原文（不含標題行與分數行，保留原意不要改寫摘要；沒有心得填空字串）

分數換算規則：
- 10 分制等比例換成 5 分制（8/10→4.0），100 分制同理（85/100→4.25）
- 「難度」是反向的：涼 = 6 − 難度（難度 1→涼 5、難度 5→涼 1、難度 2.5→涼 3.5）；難度若是 10 分制先換成 5 分制再反向
- 月亮 emoji：🌝=1、🌖=0.75、🌗=0.5、🌘=0.25、🌚=0，五顆加總為該項分數（給分→甜、難度→反向涼、推薦程度→推）
- 星號：★=1、☆=0，加總為推分（除非標籤另有說明）
- 沒寫的分數一律填 null，不要編造、不要用心得語氣推測分數
- 心得內文裡的數字（考試佔 30%、回答 10 次、期末 50 題等）不是評分，不要誤抓
- 文章前言、分類標題、文末結語不是課程，不要輸出
- 同一門課只輸出一次`;

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    courses: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          courseName: { type: "STRING" },
          teacher: { type: "STRING" },
          sweet: { type: "NUMBER", nullable: true },
          cool: { type: "NUMBER", nullable: true },
          content: { type: "NUMBER", nullable: true },
          push: { type: "NUMBER", nullable: true },
          grade: { type: "STRING", nullable: true },
          semester: { type: "STRING", nullable: true },
          text: { type: "STRING" },
        },
        required: ["courseName", "teacher", "text"],
      },
    },
  },
  required: ["courses"],
};

interface GeminiCourse {
  courseName?: unknown; teacher?: unknown;
  sweet?: unknown; cool?: unknown; content?: unknown; push?: unknown;
  grade?: unknown; semester?: unknown; text?: unknown;
}

const clampScore = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 5 ? Math.round(n * 100) / 100 : null;
};

function normalizeSemester(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const m = v.trim().match(/^(\d{3})[- ]?([123])$/);
  return m ? `${m[1]}${m[2]}` : undefined;
}

export function geminiCoursesToCandidates(courses: GeminiCourse[]): ImportCandidate[] {
  return courses
    .filter((c) => typeof c?.courseName === "string" && c.courseName.trim())
    .map((c) => {
      const sweet = clampScore(c.sweet), cool = clampScore(c.cool);
      const content = clampScore(c.content);
      let push = clampScore(c.push);
      const pushAuto = push == null && computeAutoPush(sweet, cool, content) != null;
      if (pushAuto) push = computeAutoPush(sweet, cool, content);
      const grade = typeof c.grade === "string" && c.grade.trim() ? c.grade.trim().slice(0, 20) : undefined;
      return {
        courseName: (c.courseName as string).trim(),
        teacher: typeof c.teacher === "string" ? c.teacher.trim() : "",
        sweet, cool, content, push,
        pushAuto: pushAuto || undefined,
        grade,
        semester: normalizeSemester(c.semester),
        confidence: 0.85,
        warnings: ["Gemini 解析：請確認課名、老師與分數無誤"],
        headerHint: "Gemini 解析",
        text: typeof c.text === "string" ? c.text.trim() : "",
      };
    });
}

interface GeminiErrorData {
  error?: { message?: string; status?: string; details?: { reason?: string }[] };
}

function sanitizeDetail(detail: string, key: string): string {
  let d = detail || "";
  if (key) d = d.split(key).join("•••");
  return d.replace(/AIza[0-9A-Za-z_-]+/g, "•••").replace(/AQ\.[0-9A-Za-z_-]+/g, "•••").slice(0, 300);
}

function friendlyError(status: number, detail: string, model: string): string {
  const raw = detail ? `（Google 回傳：${detail}）` : "";
  if (status === 400 && /api key/i.test(detail)) return `Gemini 金鑰無效，請檢查金鑰是否完整貼上。${raw}`;
  if (status === 401 || status === 403) {
    return "Gemini 金鑰被拒絕。最常見原因：金鑰的 API 限制只勾了「Gemini API」，但這個 endpoint 需要「Generative Language API」。" +
      "請到 Google Cloud Console → API 和服務 → 憑證 → 點你的金鑰 → API 限制改勾「Generative Language API」→ 儲存，等 1–2 分鐘再按「測試金鑰」。" + raw;
  }
  if (status === 404) return `找不到模型 ${model}（可能已下架或新金鑰無權使用）。${raw}`;
  if (status === 429) return `Gemini 免費額度已用完或請求太頻繁，請稍後再試（文章與草稿都還在）。${raw}`;
  if (status >= 500) return `Gemini 伺服器暫時忙碌，請稍後再試（文章與草稿都還在）。${raw}`;
  return `Gemini 請求失敗（HTTP ${status}）。${raw}`;
}

class GeminiHttpError extends Error {
  constructor(public status: number, public detail: string, public model: string) {
    super(friendlyError(status, detail, model));
  }
  /** 型號不存在/無權使用該型號時，換下一個 flash 型號再試。 */
  get modelUnavailable(): boolean {
    return this.status === 404 ||
      /model.*(not found|not available|not supported|no longer|does not exist)|not.*available.*model/i.test(this.detail);
  }
}

class GeminiTimeoutError extends Error {
  constructor(public model: string) {
    super(`Gemini（${model}）超過 ${TIMEOUT_MS / 1000} 秒沒有回應，已取消。`);
  }
}

async function callGemini(model: string, key: string, body: unknown): Promise<{
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string;
    urlContextMetadata?: { urlMetadata?: { retrievedUrl?: string; urlRetrievalStatus?: string }[] } }[];
  promptFeedback?: { blockReason?: string };
}> {
  let res: Response;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        // 新版綁服務帳戶金鑰與舊版金鑰都用 header 傳遞，不放網址
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      },
    );
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      throw new GeminiTimeoutError(model);
    }
    throw new Error("網路連不上 Gemini（可能是瀏覽器擋下或網路問題），請檢查網路後再試（文章與草稿都還在）。");
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json().catch(() => null) as (GeminiErrorData & {
    candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string;
      urlContextMetadata?: { urlMetadata?: { retrievedUrl?: string; urlRetrievalStatus?: string }[] } }[];
    promptFeedback?: { blockReason?: string };
  }) | null;
  if (!res.ok) {
    const reason = data?.error?.details?.map((d) => d.reason).filter(Boolean).join(", ");
    const detail = sanitizeDetail(
      [data?.error?.message, data?.error?.status, reason].filter(Boolean).join(" / ") ||
      `HTTP ${res.status}，Google 沒有回傳錯誤內容`, key);
    throw new GeminiHttpError(res.status, detail, model);
  }
  return data ?? {};
}

export interface GeminiOptions {
  model?: GeminiModel;
  /** 進度通知（目前模型、逾時換快模型重試等），供 UI 顯示。 */
  onProgress?: (text: string) => void;
}

/** 低思考量設定：解析是結構化擷取，不需要深度思考；3.x 用 thinkingLevel、2.5 用 thinkingBudget。 */
function thinkingConfig(model: string): Record<string, unknown> {
  return model.startsWith("gemini-2.5")
    ? { thinkingBudget: 0 }
    : { thinkingLevel: "minimal" };
}

/**
 * 依序嘗試型號（使用者選的優先，其餘照 GEMINI_MODELS 順序）：
 * 型號不可用換下一個；逾時自動改用最快 flash-lite 重試一次；
 * thinkingConfig 不被支援（400）時拿掉該設定重試同型號。
 */
async function callGeminiWithFallback(
  key: string,
  makeBody: (model: string, withThinking: boolean) => unknown,
  opts: GeminiOptions = {},
) {
  const preferred = opts.model ?? GEMINI_MODEL;
  const order: string[] = [preferred, ...GEMINI_MODELS.filter((m) => m !== preferred)];
  let last: GeminiHttpError | null = null;
  let timeoutRetried = false;
  for (let i = 0; i < order.length; i++) {
    const model = order[i];
    opts.onProgress?.(`Gemini 解析中（模型 ${model}）…`);
    try {
      try {
        const data = await callGemini(model, key, makeBody(model, true));
        return { data, model };
      } catch (e) {
        // thinkingConfig 格式不被該型號支援時，拿掉重試一次
        if (e instanceof GeminiHttpError && e.status === 400 && /thinking/i.test(e.detail)) {
          const data = await callGemini(model, key, makeBody(model, false));
          return { data, model };
        }
        throw e;
      }
    } catch (e) {
      if (e instanceof GeminiTimeoutError) {
        // 逾時：還沒用最快型號就換它重試一次；已是最快就換次快的 lite
        const faster = model === FASTEST_MODEL ? "gemini-3.1-flash-lite" : FASTEST_MODEL;
        if (!timeoutRetried && faster !== model) {
          timeoutRetried = true;
          opts.onProgress?.(`${model} 逾時，改用更快的 ${faster} 重試…`);
          order.splice(i + 1, 0, faster);
          continue;
        }
        throw new Error(`${e.message}已換快模型重試仍逾時，請再試一次或把文章拆短一點（文章與草稿都還在）。`);
      }
      if (e instanceof GeminiHttpError && e.modelUnavailable) { last = e; continue; }
      throw e;
    }
  }
  throw new Error(`所有 Gemini flash 型號都無法使用。最後錯誤：${last?.message ?? "未知"}`);
}

/** 測試金鑰：送最小請求，回報可用型號；失敗 throw 中文錯誤（含 Google 原文）。 */
export async function testGeminiKey(apiKey: string, opts: GeminiOptions = {}): Promise<string> {
  const key = apiKey.trim();
  if (!key) throw new Error("尚未設定 Gemini 金鑰，請先貼上金鑰並按「儲存金鑰」。");
  const { model } = await callGeminiWithFallback(key, (m, withThinking) => ({
    contents: [{ role: "user", parts: [{ text: "只回覆 OK" }] }],
    generationConfig: {
      temperature: 0, maxOutputTokens: 16,
      ...(withThinking ? { thinkingConfig: thinkingConfig(m) } : {}),
    },
  }), opts);
  return model;
}

/** 呼叫 Gemini 解析一篇文章，回傳候選清單；失敗 throw 中文錯誤訊息。 */
export async function parseWithGemini(
  article: string, apiKey: string, opts: GeminiOptions = {},
): Promise<ImportCandidate[]> {
  const key = apiKey.trim();
  if (!key) throw new Error("尚未設定 Gemini 金鑰，請先在上方 Gemini 設定貼上金鑰。");
  if (!article.trim()) throw new Error("沒有文章內容可解析。");
  const { data } = await callGeminiWithFallback(key, (m, withThinking) => ({
    contents: [{ role: "user", parts: [{ text: `${PROMPT}\n\n--- 文章開始 ---\n${article}\n--- 文章結束 ---` }] }],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 32768,
      responseMimeType: "application/json",
      responseSchema: RESPONSE_SCHEMA,
      ...(withThinking ? { thinkingConfig: thinkingConfig(m) } : {}),
    },
  }), opts);
  return candidatesFromGeminiData(data);
}

function candidatesFromGeminiData(data: {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
}): ImportCandidate[] {
  if (data?.promptFeedback?.blockReason) {
    throw new Error(`Gemini 擋下了這篇文章（內容政策：${data.promptFeedback.blockReason}），請改用規則解析或手動新增。`);
  }
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  if (!text.trim()) {
    const reason = data?.candidates?.[0]?.finishReason;
    throw new Error(`Gemini 沒有回傳結果${reason ? `（finishReason: ${reason}）` : ""}，請再試一次（文章與草稿都還在）。`);
  }
  let parsed: { courses?: GeminiCourse[] };
  try {
    const jsonText = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    const start = jsonText.indexOf("{"), end = jsonText.lastIndexOf("}");
    parsed = JSON.parse(start >= 0 && end > start ? jsonText.slice(start, end + 1) : jsonText) as { courses?: GeminiCourse[] };
  }
  catch { throw new Error(`Gemini 回傳格式無法讀取，請再試一次。回傳開頭：${text.slice(0, 120)}`); }
  const candidates = geminiCoursesToCandidates(Array.isArray(parsed.courses) ? parsed.courses : []);
  if (!candidates.length) throw new Error("Gemini 沒有解析出課程，請確認文章內容，或改用規則解析／手動新增。");
  return candidates;
}

/**
 * 用 Gemini URL context 直接讀連結內容並解析（管理員手動貼的單篇連結）。
 * Google 端抓取，繞過瀏覽器 CORS；抓取失敗會看 urlContextMetadata 明確報錯。
 * 工具與 responseSchema 不能併用，改在 prompt 要求只輸出 JSON 再容錯解析。
 */
export async function parseUrlWithGemini(
  url: string, apiKey: string, opts: GeminiOptions = {},
): Promise<ImportCandidate[]> {
  const key = apiKey.trim();
  if (!key) throw new Error("尚未設定 Gemini 金鑰，請先在上方 Gemini 設定貼上金鑰。");
  const { data } = await callGeminiWithFallback(key, (m, withThinking) => ({
    contents: [{ role: "user", parts: [{ text:
      `${PROMPT}\n\n請讀取這個網址的文章內容並擷取課程：${url}\n` +
      `只輸出 JSON，格式 {"courses":[{"courseName":"","teacher":"","sweet":null,"cool":null,"content":null,"push":null,"grade":null,"semester":null,"text":""}]}，不要加任何說明文字。` +
      `若讀不到文章內容，只輸出 {"courses":[]}。` }] }],
    tools: [{ urlContext: {} }],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 32768,
      ...(withThinking ? { thinkingConfig: thinkingConfig(m) } : {}),
    },
  }), opts);
  const meta = data?.candidates?.[0]?.urlContextMetadata?.urlMetadata ?? [];
  const failed = meta.filter((x) => x.urlRetrievalStatus && x.urlRetrievalStatus !== "URL_RETRIEVAL_STATUS_SUCCESS");
  if (meta.length && failed.length === meta.length) {
    throw new Error(`Gemini 讀不到這個連結（${failed[0].urlRetrievalStatus}），可能需登入或被擋。請改貼文章全文匯入。`);
  }
  try {
    return candidatesFromGeminiData(data);
  } catch (e) {
    if (e instanceof Error && /沒有解析出課程/.test(e.message)) {
      throw new Error("Gemini 讀不到這篇文章的課程內容（可能需登入、被擋或不是心得文）。請改貼文章全文匯入。");
    }
    throw e;
  }
}
