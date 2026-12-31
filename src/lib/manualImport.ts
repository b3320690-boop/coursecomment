import type { Course, ExternalScore } from "./types";

/**
 * 管理後台「手動匯入」解析器。
 * 管理員手動貼上文章文字，系統截取課程對應、甜/涼/推分數，
 * 以及每門課的評價內文段落。
 * 分數存入公開的 externalScores（只存分數與來源連結）；
 * 評價內文只存入管理員私人集合 privateNotes，前台不顯示、一般使用者讀不到。
 * 外部參考分數與站內評價合併計算平均與排行榜（標示來源組成）；
 * 「內容/料」分數也存公開 externalScores 計入料平均。
 * 本模組為純函式（無瀏覽器/Firebase 相依），可直接以 node 測試。
 */

export interface ImportCandidate {
  courseName: string;
  teacher: string;
  sweet: number | null;
  cool: number | null;
  push: number | null;
  /** 「內容/料」分數：存公開 externalScores 計入料平均，私人筆記也留一份 */
  content: number | null;
  /** 文章標題行寫的修課學期（如 111-2 → "1112"）；沒寫為 undefined */
  semester?: string;
  /** 修課成績（文章寫的，如 A+、90分、通過）；沒寫為 undefined，不計入平均 */
  grade?: string;
  /** 0–1，依分數完整度與課名是否辨識估計 */
  confidence: number;
  warnings: string[];
  /** 10/100 分制換算說明，如「甜 原文 8/10 → 換算 4.0」，供預覽核對 */
  scoreConversions?: string[];
  /** 無分母且 >5 的分數（如「推薦：8」）：不亂猜，待管理員確認換算或手動改 */
  unresolvedScores?: { field: ScoreField; value: number }[];
  /** 推分由系統以甜/涼/料平均自動計算（原文未寫）；管理員手動改推分後設為 false，不再自動覆蓋 */
  pushAuto?: boolean;
  /** 僅自己看（管理員手動勾選）：只存 privateNotes、不存公開分數，邀請成員也看不到。無分數心得預設不勾，朋友（邀請成員）看得到 */
  adminOnly?: boolean;
  /** 解析依據的標題行（僅供後台預覽修正，不寫入資料庫） */
  headerHint: string;
  /** 該門課的評價內文段落（標題與分數之後、下一門課之前）；
   *  只存入管理員私人集合，前台不顯示。可能為空字串。 */
  text: string;
}

export interface CourseMatch {
  course: Course;
  score: number; // 0–1
  nameScore: number;
  teacherScore: number; // 老師相符度（多位老師逐人比對）
  reason: string;
}

type ScoreField = "sweet" | "cool" | "push" | "content";

const LABELS: { field: ScoreField; pattern: string }[] = [
  { field: "sweet", pattern: "甜度|甜" },
  { field: "cool", pattern: "涼度|輕鬆度|涼" },
  // 「推薦程度：5/5」「推薦：4分」「推：4.5」都要能抓
  { field: "push", pattern: "推薦程度|推薦指數|推薦分數|推薦度|推薦|總評|整體評價|整體|推" },
  // 「內容：5/5」對應站內的「料」
  { field: "content", pattern: "內容|料度|料" },
];

/** 全形數字/標點轉半形，方便解析。 */
export function normalizeText(text: string): string {
  return text
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/／/g, "/")
    .replace(/：/g, ":")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/【/g, "[")
    .replace(/】/g, "]")
    .replace(/＋/g, "+")
    .replace(/－/g, "-")
    .replace(/\r\n?/g, "\n");
}

interface ScoreHit {
  field: ScoreField;
  /** 換算後的 5 分制分數；無分母 >5 待確認時為 null */
  value: number | null;
  start: number;
  end: number;
  /** 換算說明，如「原文 8/10 → 換算 4.0」 */
  conversion?: string;
  /** 無分母且 >5 的原始值，待管理員確認是否為 10/100 分制 */
  unresolvedValue?: number;
}

const FIELD_LABEL: Record<ScoreField, string> = {
  sweet: "甜", cool: "涼", content: "料", push: "推",
};

/** 5 分制分數：允許 0–5（如 0.5/5），保留兩位小數（85/100 → 4.25）。 */
function clampScore(v: number): number | null {
  if (!Number.isFinite(v) || v < 0 || v > 5) return null;
  return Math.round(v * 100) / 100;
}

/** 找出所有「標籤 + 分數」：支援 5/5、4.5 分、4.5顆星、★★★★☆、★★★★.5 等寫法。 */
function findScoreHits(text: string): ScoreHit[] {
  const hits: ScoreHit[] = [];
  for (const { field, pattern } of LABELS) {
    // 數字型：甜度 5/5、涼:4.5、推薦度5分、推 4.5顆星；
    // 10/100 分制寫明分母時等比例換算成 5 分制（8/10→4.0、85/100→4.25）；
    // 「甜 90分」有明確標籤且 >10，視為百分制換算（修課成績 90 分無標籤不抓）；
    // 無分母且 >5（如推薦：8）不亂猜，標待確認。
    const numRe = new RegExp(
      `(?:${pattern})\\s*(?:是|為)?\\s*[:：]?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:/\\s*(100|10|5)(?!\\d)|(分|顆星|星))?`,
      "g"
    );
    for (const m of text.matchAll(numRe)) {
      const raw = parseFloat(m[1]);
      const denominator = m[2] ? parseInt(m[2], 10) : null;
      const suffix = m[3] ?? null;
      const base = { field, start: m.index, end: m.index + m[0].length };
      if (denominator != null) {
        if (raw > denominator) {
          hits.push({ ...base, value: null, unresolvedValue: raw });
          continue;
        }
        const value = clampScore((raw / denominator) * 5);
        if (value == null) continue;
        hits.push({
          ...base, value,
          ...(denominator !== 5
            ? { conversion: `${FIELD_LABEL[field]} 原文 ${m[1]}/${denominator} → 換算 ${value.toFixed(2).replace(/0$/, "")}` }
            : {}),
        });
      } else if (suffix === "分" && raw > 10 && raw <= 100) {
        const value = clampScore((raw / 100) * 5);
        if (value == null) continue;
        hits.push({
          ...base, value,
          conversion: `${FIELD_LABEL[field]} 原文 ${m[1]}分（百分制）→ 換算 ${value.toFixed(2).replace(/0$/, "")}`,
        });
      } else if (raw > 5) {
        // 無分母 >5：可能是 10 分制，也可能寫錯，交管理員確認，不直接存
        if (raw <= 100) hits.push({ ...base, value: null, unresolvedValue: raw });
      } else {
        const value = clampScore(raw);
        if (value == null) continue;
        hits.push({ ...base, value });
      }
    }
    // 星號型：甜度 ★★★★★、涼 ★★★★☆、推薦 ★★★★.5
    const starRe = new RegExp(`(?:${pattern})\\s*[:：]?\\s*([★☆]{1,5}(?:\\.5)?)`, "g");
    for (const m of text.matchAll(starRe)) {
      const filled = (m[1].match(/★/g) ?? []).length;
      const value = filled === 0 && !m[1].includes(".5") ? null : clampScore(filled + (m[1].includes(".5") ? 0.5 : 0));
      if (value == null) continue;
      hits.push({ field, value, start: m.index, end: m.index + m[0].length });
    }
  }
  // 月亮 emoji 型：「給分：🌝🌝🌝🌝🌖」「難度：🌝🌚🌚🌚🌚」「推薦程度：🌝🌝🌚🌚🌚」
  // 🌝=1、🌖=0.75、🌗=0.5、🌘=0.25、🌚=0，五顆加總 0–5；
  // 給分→甜、推薦→推；難度→涼反向換算（涼 = 6 - 難度，難度1→涼5、難度5→涼1）。
  const MOON_VALUE: Record<string, number> = {
    "🌝": 1, "🌕": 1, "🌖": 0.75, "🌔": 0.75, "🌗": 0.5, "🌓": 0.5,
    "🌘": 0.25, "🌒": 0.25, "🌚": 0, "🌑": 0,
  };
  const moonRe = /(給分|難度|推薦程度|推薦指數|推薦度|推薦|甜度|涼度|內容|料|推|甜|涼)\s*(?:是|為)?\s*[:：]?\s*([🌝🌕🌖🌔🌗🌓🌘🌒🌚🌑]{1,5})/gu;
  for (const m of text.matchAll(moonRe)) {
    const moons = [...m[2]];
    const raw = moons.reduce((sum, c) => sum + (MOON_VALUE[c] ?? 0), 0);
    const label = m[1];
    const field: ScoreField =
      label === "給分" || label.startsWith("甜") ? "sweet"
      : label === "難度" || label.startsWith("涼") ? "cool"
      : label === "內容" || label === "料" ? "content"
      : "push";
    const value = clampScore(label === "難度" ? 6 - raw : raw);
    if (value == null) continue;
    const fmt = (v: number) => v.toFixed(2).replace(/0$/, "");
    hits.push({
      field, value, start: m.index, end: m.index + m[0].length,
      conversion: label === "難度"
        ? `涼 原文難度 ${m[2]}（${fmt(raw)}）→ 反向換算 ${fmt(value)}`
        : `${FIELD_LABEL[field]} 原文 ${m[2]} → 換算 ${fmt(value)}`,
    });
  }
  // 無標籤、單獨一行的分數視為推分：「4/5」「4.5/5」「8/10」「4.5分」「4.5顆星」
  // （編號標題下一行只寫分數的文章，如「1-體適能 林宗正\n4/5\n心得…」）
  for (const m of text.matchAll(/(?:^|\n)[ \t]*(\d+(?:\.\d+)?)[ \t]*(?:\/[ \t]*(100|10|5)(?!\d)|(分|顆星))[ \t]*(?=\n|$)/g)) {
    const raw = parseFloat(m[1]);
    const denominator = m[2] ? parseInt(m[2], 10) : null;
    const start = m.index + m[0].indexOf(m[1]);
    const base = { field: "push" as ScoreField, start, end: start + m[0].trim().length };
    if (denominator != null) {
      if (raw > denominator) continue;
      const value = clampScore((raw / denominator) * 5);
      if (value == null) continue;
      hits.push({
        ...base, value,
        ...(denominator !== 5
          ? { conversion: `推 原文 ${m[1]}/${denominator} → 換算 ${value.toFixed(2).replace(/0$/, "")}` }
          : {}),
      });
    } else if (raw <= 5) {
      // 「90分」單獨一行多半是修課成績，不當推分；<=5 才視為推分
      const value = clampScore(raw);
      if (value != null) hits.push({ ...base, value });
    }
  }
  // 無標籤、單獨一行的星號視為推薦程度，如「★★★★☆」
  for (const m of text.matchAll(/(?:^|\n)[ \t]*([★☆]{2,5}(?:\.5)?)[ \t]*(?=\n|$)/g)) {
    const filled = (m[1].match(/★/g) ?? []).length;
    const value = filled === 0 && !m[1].includes(".5") ? null : clampScore(filled + (m[1].includes(".5") ? 0.5 : 0));
    if (value == null) continue;
    const start = m.index + m[0].indexOf(m[1]);
    hits.push({ field: "push", value, start, end: start + m[1].length });
  }
  // 同位置重複（例如「甜度」同時被「甜」命中）只留最長者
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const deduped: ScoreHit[] = [];
  for (const h of hits) {
    const prev = deduped[deduped.length - 1];
    if (prev && h.start < prev.end) continue;
    deduped.push(h);
  }
  return deduped;
}

/** 推分缺失時以有填的甜/涼/料平均自動計算（推分是核心，不能空白）；全缺回傳 null。 */
export function computeAutoPush(
  sweet: number | null, cool: number | null, content: number | null
): number | null {
  const xs = [sweet, cool, content].filter((v): v is number => v != null);
  if (!xs.length) return null;
  return Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100;
}

/** 修課成績正規化：字母等級大寫、百分制保留原文加「分」（90 → 90分）、通過/不通過。 */
function normalizeGrade(raw: string): string | undefined {
  const g = raw.trim().replace(/\s+/g, "");
  if (/^(不通過|未通過|fail)$/i.test(g)) return "不通過";
  if (/^(通過|pass)$/i.test(g)) return "通過";
  const letter = g.match(/^([A-Fa-f])([+-])?$/);
  if (letter) return letter[1].toUpperCase() + (letter[2] ?? "");
  const num = g.match(/^(\d{1,3}(?:\.\d+)?)分?$/);
  if (num) {
    const v = parseFloat(num[1]);
    if (v >= 0 && v <= 100) return `${num[1]}分`;
  }
  return undefined;
}

/**
 * 從一段文字擷取修課成績標籤：「修課成績:A+」「修課成績 A-」「成績:90」「成績 85分」
 * 「最後成績:通過」。只認標籤寫法，心得裡的數字（如回答10次、扣0.5分）不誤抓；
 * 「成績公布」「成績單」等非成績值寫法不抓。
 */
export function extractGrade(text: string): string | undefined {
  const m = text.match(
    /(?:修課成績|最後成績|期末成績|學期成績|成績)\s*(?:是|為)?\s*[:：]?\s*(A\+|A-|A|B\+|B-|B|C\+|C-|C|D|E|F|不通過|未通過|通過|\d{1,3}(?:\.\d+)?\s*分)(?![\dA-Za-z+-])/
  );
  if (m) return normalizeGrade(m[1]);
  // 「成績:90」百分制沒寫分（需冒號，避免「成績 90 人」誤抓）
  const n = text.match(/(?:修課成績|最後成績|期末成績|學期成績|成績)\s*[:：]\s*(\d{1,3}(?:\.\d+)?)(?![\d.])/);
  return n ? normalizeGrade(n[1]) : undefined;
}

/** 把相鄰的分數命中聚成一組（一門課的分數通常寫在一起）。 */
function clusterHits(hits: ScoreHit[]): ScoreHit[][] {
  const clusters: ScoreHit[][] = [];
  for (const h of hits) {
    const last = clusters[clusters.length - 1];
    const lastEnd = last ? Math.max(...last.map((x) => x.end)) : -Infinity;
    // 與上一組距離近、且該欄位尚未出現 → 同一門課；欄位重複出現視為下一門課
    if (last && h.start - lastEnd <= 60 && !last.some((x) => x.field === h.field)) {
      last.push(h);
    } else {
      clusters.push([h]);
    }
  }
  return clusters;
}

const NOISE_RE =
  /^(心得|分享|修課心得|選課心得|課程心得|上課方式|評分方式|給分|出席|作業|報告|考試|點名|適合|標籤|總結|結論|補充|注意|推薦給|課程內容|內容|方式|修課成績|成績|學期|年級|ps|p\.s)/i;

/** 分類標題行，如「一、博雅」「ㄧ、跨院」（注音ㄧ誤打）「二、跨院」「通識」「跨院選修」「〔跨院〕」「〔企管系選修〕」。 */
const CATEGORY_RE =
  /^([一二三四五六七八九十ㄧ]+、|第[一二三四五六七八九十\d]+[類部分])|^（?(博雅|通識|跨院|跨院選修|系必修|系選修|必修|選修|體育|其他|研究所|大學部)）?[:：]?$|^[〔【][^〕】]{1,12}[〕】]$/;

/** 是否像課名標題行（短、無句讀），心得句子不算。 */
function looksLikeHeader(line: string): boolean {
  if (line.length < 2 || line.length > 40) return false;
  if (NOISE_RE.test(line) || CATEGORY_RE.test(line)) return false;
  if (/[。，！？；…]/.test(line)) return false;
  if (/^[-—_=~*]+$/.test(line)) return false; // 分隔線
  return true;
}

/** 是否像老師名：2–4 個中文字，或多位老師以「、」分隔。 */
function looksLikeTeacher(s: string): boolean {
  const t = s.replace(/^(老師|教授)/, "").replace(/(老師|教授)$/, "").trim();
  if (!t) return false;
  // 「李教授」只寫姓氏也算老師；多位「于教授、張教授」逐人判斷
  if (/(老師|教授)$/.test(s.trim()) &&
      t.split("、").every((p) => /^[\u4e00-\u9fff]{1,4}$/.test(p.trim()))) return true;
  return t.split("、").every((p) => /^[\u4e00-\u9fff]{2,4}$/.test(p.trim()));
}

function cleanHeaderLine(line: string): string {
  return line
    .replace(/^[\s#>*\-•·\d]+[.、)）:：]?\s*/, "")
    .replace(/\[([^\]]*)\]/g, " $1 ")
    .replace(/#\S+/g, " ")
    .replace(/\b\d{3}[-/][12]\b/g, " ") // 學期如 114-2
    .replace(/\s+/g, " ")
    .trim();
}

interface CourseGuess {
  courseName: string;
  teacher: string;
  semester?: string;
  grade?: string;
  headerHint: string;
  /** 標題在 segment 中的起始位置（切評價內文邊界用）；找不到為 segment 長度 */
  headerStart: number;
}


/** 章節標題行，如「=========第一章：中文思辨與表達=========」 */
const CHAPTER_RE = /^={3,}.*={3,}$/;

/**
 * 結構化標題行：「111-2 中文思辨與表達（二）蔡教授 A」
 * 「111-1 跨院選修(醫) 新藥開發 趙教授 A+」
 * 「114-1 博雅向度四 現今科技與社會 于教授、張教授、薛教授 A+」
 * 「(同學分享) 114-1 博雅向度一 生命禮儀與文化詮釋 楊教授 A」
 * 老師只有姓氏，semester 轉成 1112 格式；類別前綴不混進課名
 * （「運動與健康：體適能」冒號前綴是目錄課名的一部分，保留）。
 */
function parseStructuredHeader(line: string): Omit<CourseGuess, "headerStart"> | null {
  const m = line.match(
    /^(?:\(同學分享\)\s*)?(\d{3})-([123])\s+(.+?)\s*([\u4e00-\u9fff]教授(?:、[\u4e00-\u9fff]教授)*)\s*([A-F][+-]?)?$/
  );
  if (!m) return null;
  const courseName = m[3]
    .replace(/^跨院選修\([^)]*\)\s*/, "")
    .replace(/^博雅向度[一二三四五六]\s*/, "")
    .replace(/^(博雅課程|跨院選修|通識課程)\s+/, "")
    .trim();
  if (!courseName) return null;
  const teacher = m[4].split("、").map((t) => t.replace(/教授$/, "")).join("、");
  return {
    courseName, teacher, semester: `${m[1]}${m[2]}`, headerHint: line,
    ...(m[5] ? { grade: normalizeGrade(m[5]) } : {}),
  };
}

/** 從分數組之前的文字猜課名與老師；猜不準時留空並警告，交管理員修正，不亂配。 */
function guessCourseTeacher(segment: string): CourseGuess {
  // 結構化標題行優先（學期+類別+課名+姓氏教授+成績），取最後一個符合的行
  {
    const rawLines = segment.split("\n");
    let offset = 0;
    let found: CourseGuess | null = null;
    for (const raw of rawLines) {
      const parsed = parseStructuredHeader(normalizeText(raw).trim());
      if (parsed) found = { ...parsed, headerStart: offset };
      offset += raw.length + 1;
    }
    if (found) return found;
  }
  const labeledCourse = segment.match(/(?:課程名稱|課程|課名)\s*[:：]\s*([^\n,，;；]+?)(?=\s*(?:授課老師|授課教師|老師|教師|教授)\s*[:：]|\n|$)/);
  const labeledTeacher = segment.match(/(?:授課老師|授課教師|老師|教師|教授)\s*[:：]\s*([^\n,，;；]+)/);
  if (labeledCourse || labeledTeacher) {
    const starts = [labeledCourse?.index, labeledTeacher?.index].filter(
      (v): v is number => v != null
    );
    let courseName = cleanHeaderLine(labeledCourse?.[1] ?? "");
    let headerStart = starts.length ? Math.min(...starts) : segment.length;
    let headerHint = [labeledCourse?.[0], labeledTeacher?.[0]].filter(Boolean).join(" ");
    // 只有「老師：」標籤、課名寫在前一行：
    // 「1.漁業外交概論\n老師：高世明」「五、服學-弱勢偏鄉服務夏令營（暑期）\n老師：葉博弘」
    // （分類標題本身就是課名）或單純課名一行。往回找最近的非空行，
    // 跳過成績/分數標籤行；分類標題（「二、博雅」）與分隔線不當課名，
    // 但中文數字編號後接長課名且直接跟著老師標籤時，編號後就是課名。
    if (!courseName && labeledTeacher?.index != null) {
      const before = segment.slice(0, labeledTeacher.index);
      const rawLines = before.split("\n");
      let offset = 0;
      const lineStarts = rawLines.map((l) => { const s = offset; offset += l.length + 1; return s; });
      let checked = 0;
      for (let i = rawLines.length - 1; i >= 0 && checked < 3; i--) {
        const line = rawLines[i].trim();
        if (!line) continue;
        if (/^(修課成績|最後成績|期末成績|學期成績|成績|甜度|涼度|內容|推薦程度|推薦|推)\s*[:：]/.test(line)) continue;
        checked++;
        const numbered = line.match(/^\d+\s*[.、)）]\s*(.+)$/);
        const cnNumbered = line.match(/^[一二三四五六七八九十ㄧ]+\s*、\s*(.+)$/);
        const namePart = (numbered?.[1] ?? cnNumbered?.[1] ?? line).trim();
        // 「二、博雅」這類短分類名不當課名；編號課程行與長課名可以
        const isCategoryOnly = !!cnNumbered && namePart.length <= 3 && !/[（(\-]/.test(namePart);
        if (isCategoryOnly || /^[-—_=~*]+$/.test(line)) break;
        if (numbered || cnNumbered || looksLikeHeader(cleanHeaderLine(line))) {
          courseName = cleanHeaderLine(namePart);
          headerStart = lineStarts[i];
          headerHint = `${line} ${headerHint}`;
        }
        break;
      }
    }
    return {
      courseName,
      teacher: cleanHeaderLine(labeledTeacher?.[1] ?? "").replace(/(老師|教授)$/, "").trim(),
      headerHint,
      headerStart,
    };
  }

  // 從分數往回找標題行：跳過「修課成績：A+」、分類標題、分隔線與心得句子，
  // 第一個像標題的行就是這門課的標題（心得在分數之後，不會被誤抓）。
  const rawLines = segment.split("\n");
  const lines = rawLines.map(cleanHeaderLine);
  let header = "";
  let headerStart = segment.length;
  let offset = 0;
  const lineStarts = rawLines.map((l) => { const s = offset; offset += l.length + 1; return s; });
  for (let i = lines.length - 1; i >= 0; i--) {
    if (looksLikeHeader(lines[i])) { header = lines[i]; headerStart = lineStarts[i]; break; }
  }
  if (!header) return { courseName: "", teacher: "", headerHint: "", headerStart };

  // 「傅安德老師的醫學學術英文表達」
  let m = header.match(/^(.{2,5}?)(?:老師|教授)的(.+)$/);
  if (m) return { teacher: m[1].trim(), courseName: m[2].trim(), headerHint: header, headerStart };
  // 「醫學學術英文表達(傅安德)」「醫學學術英文表達 - 傅安德」「醫學學術英文表達/傅安德」
  // 老師可多位以「、」分隔；括號內若不是人名（如「(二)」「(碩)」）視為課名的一部分
  m = header.match(/^(.+?)\s*(?:\(([^)]{2,20})\)|[-/—]\s*(.{2,20}))$/);
  if (m && looksLikeTeacher(m[2] ?? m[3])) {
    return { courseName: m[1].trim(), teacher: (m[2] ?? m[3]).trim(), headerHint: header, headerStart };
  }
  // 空格分隔，兩種順序都支援：
  // 「台灣海岸環境 曾以帆」「現今科技與社會 張玉泉、張美濙、于松桓」（課名 老師）
  // 「傅安德 醫學學術英文表達」（老師 課名）
  let tokens = header.split(/\s+/).filter(Boolean);
  // 分類前綴不是課名：「跨院 醫學媒體識讀與生醫文獻導讀 劉勃佑」→ 去掉「跨院」
  // （「運動與健康：體適能」冒號前綴是課名一部分，不在此列）
  if (tokens.length >= 3 &&
      /^(跨院|跨院選修|博雅|博雅課程|通識|通識課程|體育|系必修|系選修|必修|選修|英文|服學|服務學習|研究所|大學部|其他)$/.test(tokens[0])) {
    tokens = tokens.slice(1);
  }
  // 年級前綴不是課名：「大一上 數位系統設計 李教授」→ 課名數位系統設計、老師李
  if (tokens.length >= 2 && /^(大[一二三四五]|碩[一二三]|博[一二三四])[上下]?$/.test(tokens[0])) {
    tokens = tokens.slice(1);
  }
  // 尾端成績字母擷取後去掉：「… 李教授 A+」→ grade A+
  let headerGrade: string | undefined;
  if (tokens.length >= 3 && /^[A-F][+-]?$/.test(tokens[tokens.length - 1])) {
    headerGrade = normalizeGrade(tokens[tokens.length - 1]);
    tokens = tokens.slice(0, -1);
  }
  const withGrade = <T extends object>(o: T): T =>
    headerGrade ? { ...o, grade: headerGrade } : o;
  if (tokens.length >= 2) {
    // 「課名 李教授」「課名 于教授、張教授」：老師只寫姓氏
    const surnameTeacher = tokens[tokens.length - 1].match(
      /^([\u4e00-\u9fff](?:教授|老師)(?:、[\u4e00-\u9fff](?:教授|老師))*)$/);
    if (surnameTeacher && tokens.slice(0, -1).join("").length >= 2) {
      return withGrade({
        courseName: tokens.slice(0, -1).join(" "),
        teacher: surnameTeacher[1].split("、").map((t) => t.replace(/(教授|老師)$/, "")).join("、"),
        headerHint: header, headerStart,
      });
    }
    const last = tokens[tokens.length - 1];
    // 「資產管理運作實務 (碩)封之遠」：括號標記屬於課名，老師在括號後
    const parenTeacher = last.match(/^(\([^)]+\))([\u4e00-\u9fff]{2,4})$/);
    if (parenTeacher) {
      return withGrade({
        courseName: tokens.slice(0, -1).join(" ") + parenTeacher[1],
        teacher: parenTeacher[2],
        headerHint: header, headerStart,
      });
    }
    if (looksLikeTeacher(last) && tokens.slice(0, -1).join("").length >= 3) {
      return withGrade({
        courseName: tokens.slice(0, -1).join(" "),
        teacher: last.replace(/(老師|教授)$/, "").trim(),
        headerHint: header, headerStart,
      });
    }
    if (looksLikeTeacher(tokens[0]) && tokens.slice(1).join("").length >= 3) {
      return withGrade({ teacher: tokens[0], courseName: tokens.slice(1).join(" "), headerHint: header, headerStart });
    }
  }
  // 只有課名
  return withGrade({ courseName: header, teacher: "", headerHint: header, headerStart });
}

/** 清理評價內文：去掉頭尾的分隔線/分類標題/成績行，壓縮多餘空行。 */
function cleanBodyText(rawBody: string): string {
  let lines = rawBody.split("\n").map((l) => l.trim());
  // 章節標題/分類標題之後是下一章前言，不屬於這門課的評價；
  // 長分隔線之後是文末結語（如「——————————————\n沒想到打這個要花這麼久」），一併切掉
  const cut = lines.findIndex(
    (l) => CHAPTER_RE.test(l) || CATEGORY_RE.test(l) || /^[-—_=~*]{6,}$/.test(l)
  );
  if (cut >= 0) lines = lines.slice(0, cut);
  lines = lines.filter((l) =>
    !/^(修課成績|最後成績|期末成績|學期成績|成績)\s*(是|為)?\s*[:：]?\s*(A\+|A-|A|B\+|B-|B|C\+|C-|C|D|E|F|不通過|未通過|通過|\d{1,3}(\.\d+)?\s*分?)$/.test(l) &&
    !/^(給分|難度|推薦程度|推薦指數|推薦度|推薦|甜度|涼度|內容|料|推|甜|涼)\s*[:：]?\s*[🌝🌕🌖🌔🌗🌓🌘🌒🌚🌑]{1,5}$/u.test(l) &&
    // 單獨一行的分數（推分）與只有標籤分數的行不進內文
    !/^\d+(\.\d+)?\s*\/\s*(5|10|100)$/.test(l) &&
    !/^(甜度|涼度|輕鬆度|內容|料度|推薦程度|推薦指數|推薦分數|推薦度|推薦|總評|整體評價|推|甜|涼|料)\s*(是|為)?\s*[:：]?\s*\d+(\.\d+)?\s*(\/\s*(5|10|100)|分|顆星)?$/.test(l));
  const isJunk = (l: string) =>
    !l || /^[-—_=~*]+$/.test(l) || CATEGORY_RE.test(l) || CHAPTER_RE.test(l) ||
    /^(修課成績|成績)\s*[:：]/.test(l);
  while (lines.length && isJunk(lines[0])) lines.shift();
  while (lines.length && isJunk(lines[lines.length - 1])) lines.pop();
  if (lines.length) lines[0] = lines[0].replace(/^心得\s*[:：]\s*/, "");
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 8000);
}


/**
 * 斜線標題行：「114-1/運動與健康：體適能/曹德弘/A」
 * 「114-1/和諧溝通與衝突解決/陳利銘/社/A-」（多一個分類段：社/醫/博雅4）
 * 「114-2/中醫暨整合醫學/陳貞吟、謝孟倉、張嘉祐/醫/A+」
 * 這類文章常完全沒有甜涼料推分數，只有成績與心得，屬私人心得。
 */
function parseSlashHeader(line: string): Omit<CourseGuess, "headerStart"> | null {
  const parts = line.split("/").map((x) => x.trim());
  if (parts.length < 4 || parts.length > 5) return null;
  const sem = parts[0].match(/^(\d{3})-([123])$/);
  if (!sem) return null;
  const grade = normalizeGrade(parts[parts.length - 1]);
  if (!grade) return null;
  const courseName = parts[1];
  const teacher = parts[2];
  if (!courseName || courseName.length > 40 || !looksLikeTeacher(teacher)) return null;
  // 5 段時第 4 段是分類（社/醫/博雅4/博雅1 等短標記），不混進課名或老師
  if (parts.length === 5 && parts[3].length > 6) return null;
  return { courseName, teacher, semester: `${sem[1]}${sem[2]}`, grade, headerHint: line };
}

/** 斜線標題格式整篇解析：每門標題行到下一門標題行（或分類標題/文末）為一段。 */
function parseSlashArticle(text: string): ImportCandidate[] | null {
  const lines = text.split("\n");
  const starts: { line: number; offset: number; guess: Omit<CourseGuess, "headerStart"> }[] = [];
  let offset = 0;
  lines.forEach((raw, i) => {
    const guess = parseSlashHeader(normalizeText(raw).trim());
    if (guess) starts.push({ line: i, offset, guess });
    offset += raw.length + 1;
  });
  if (!starts.length) return null;
  return starts.map((st, idx) => {
    const segEnd = idx + 1 < starts.length ? starts[idx + 1].offset : text.length;
    const segment = text.slice(st.offset, segEnd);
    const nl = segment.indexOf("\n");
    const body = nl >= 0 ? segment.slice(nl + 1) : "";
    // 段內若有標籤分數一併擷取；沒有就是無分數私人心得
    const scores: Record<ScoreField, number | null> = { sweet: null, cool: null, push: null, content: null };
    const scoreConversions: string[] = [];
    const unresolvedScores: { field: ScoreField; value: number }[] = [];
    for (const h of findScoreHits(body)) {
      if (h.value != null && scores[h.field] == null) scores[h.field] = h.value;
      if (h.conversion) scoreConversions.push(h.conversion);
      if (h.unresolvedValue != null && !unresolvedScores.some((u) => u.field === h.field)) {
        unresolvedScores.push({ field: h.field, value: h.unresolvedValue });
      }
    }
    let pushAuto = false;
    if (scores.push == null && !unresolvedScores.some((u) => u.field === "push")) {
      const auto = computeAutoPush(scores.sweet, scores.cool, scores.content);
      if (auto != null) { scores.push = auto; pushAuto = true; }
    }
    const hasScore = scores.sweet != null || scores.cool != null ||
      scores.content != null || scores.push != null;
    const warnings: string[] = [];
    for (const u of unresolvedScores) {
      warnings.push(`${FIELD_LABEL[u.field]}分數 ${u.value} 未寫分母，可能是 ${u.value <= 10 ? "10" : "100"} 分制，請確認換算或手動修改後才能儲存`);
    }
    if (hasScore) {
      const missing = (["sweet", "cool", "push"] as ScoreField[])
        .filter((f) => scores[f] == null && !unresolvedScores.some((u) => u.field === f))
        .map((f) => FIELD_LABEL[f]);
      if (missing.length) warnings.push(`缺${missing.join("、")}分數`);
    }
    return {
      ...st.guess, ...scores,
      text: cleanBodyText(body),
      confidence: hasScore ? 0.9 : 0.85,
      warnings,
      ...(scoreConversions.length ? { scoreConversions } : {}),
      ...(unresolvedScores.length ? { unresolvedScores } : {}),
      ...(pushAuto ? { pushAuto } : {}),
      // 無分數心得：只存 privateNotes、不存公開分數；預設朋友（邀請成員）看得到
    };
  });
}

/**
 * 月亮 emoji 評分格式標題行：「112-1城市觀光行銷學 A」
 * 「109-1\t[中山x高美館] 城市藝術場域探索與實踐 A-」
 * 「110-2後真相時代的批判性思維（全英） A+」「111-1 商用英文（一）A」
 * 學期+課名+成績、無老師；分數是給分/難度/推薦程度三行月亮 emoji。
 * 老師留空，靠課名+學期對應目錄（該學期只有一位老師才自動選定）。
 */
function parseMoonHeader(line: string): Omit<CourseGuess, "headerStart"> | null {
  const m = line.match(/^(\d{3})-([123])\s*(.+?)\s*([A-F][+-]?)$/);
  if (!m) return null;
  const courseName = m[3].trim();
  if (!courseName || courseName.length > 40) return null;
  if (/[。，！？；🌝🌕🌖🌔🌗🌓🌘🌒🌚🌑]/u.test(courseName)) return null;
  if (/(給分|難度|推薦程度)\s*[:：]/.test(courseName)) return null;
  return {
    courseName, teacher: "", semester: `${m[1]}${m[2]}`,
    grade: normalizeGrade(m[4]), headerHint: line,
  };
}

const MOON_SCORE_LINE_RE =
  /^(給分|難度|推薦程度|推薦指數|推薦度|推薦|甜度|涼度|內容|料|推|甜|涼)\s*[:：]?\s*[🌝🌕🌖🌔🌗🌓🌘🌒🌚🌑]{1,5}/u;

/** 月亮 emoji 格式整篇解析：標題行後緊跟月亮分數行才算一門課，避免心得句子誤判。 */
function parseMoonArticle(text: string): ImportCandidate[] | null {
  const lines = text.split("\n");
  const starts: { offset: number; guess: Omit<CourseGuess, "headerStart"> }[] = [];
  let offset = 0;
  const lineOffsets = lines.map((l) => { const s = offset; offset += l.length + 1; return s; });
  lines.forEach((raw, i) => {
    const guess = parseMoonHeader(normalizeText(raw).trim());
    if (!guess) return;
    // 標題後 6 行內要有月亮分數行（給分/難度/推薦程度）
    const following = lines.slice(i + 1, i + 7).map((l) => normalizeText(l).trim());
    if (!following.some((l) => MOON_SCORE_LINE_RE.test(l))) return;
    starts.push({ offset: lineOffsets[i], guess });
  });
  if (!starts.length) return null;
  return starts.map((st, idx) => {
    const segEnd = idx + 1 < starts.length ? starts[idx + 1].offset : text.length;
    const segment = text.slice(st.offset, segEnd);
    const nl = segment.indexOf("\n");
    const body = nl >= 0 ? segment.slice(nl + 1) : "";
    const scores: Record<ScoreField, number | null> = { sweet: null, cool: null, push: null, content: null };
    const scoreConversions: string[] = [];
    const unresolvedScores: { field: ScoreField; value: number }[] = [];
    for (const h of findScoreHits(body)) {
      if (h.value != null && scores[h.field] == null) {
        scores[h.field] = h.value;
        if (h.conversion) scoreConversions.push(h.conversion);
      }
      if (h.unresolvedValue != null && !unresolvedScores.some((u) => u.field === h.field)) {
        unresolvedScores.push({ field: h.field, value: h.unresolvedValue });
      }
    }
    let pushAuto = false;
    if (scores.push == null && !unresolvedScores.some((u) => u.field === "push")) {
      const auto = computeAutoPush(scores.sweet, scores.cool, scores.content);
      if (auto != null) { scores.push = auto; pushAuto = true; }
    }
    const warnings: string[] = [];
    for (const u of unresolvedScores) {
      warnings.push(`${FIELD_LABEL[u.field]}分數 ${u.value} 未寫分母，可能是 ${u.value <= 10 ? "10" : "100"} 分制，請確認換算或手動修改後才能儲存`);
    }
    const missing = (["sweet", "cool", "push"] as ScoreField[])
      .filter((f) => scores[f] == null && !unresolvedScores.some((u) => u.field === f))
      .map((f) => FIELD_LABEL[f]);
    if (missing.length) warnings.push(`缺${missing.join("、")}分數`);
    // 無老師不警告：對應不到課程時 courseId 為空，批次匯入會自動列需確認
    return {
      ...st.guess, ...scores,
      text: cleanBodyText(body),
      confidence: 0.9,
      warnings,
      ...(scoreConversions.length ? { scoreConversions } : {}),
      ...(unresolvedScores.length ? { unresolvedScores } : {}),
      ...(pushAuto ? { pushAuto } : {}),
    };
  });
}

/**
 * 編號+開課教師標題行：「1.運動與健康:體適能/開課教師: 李佳倫」
 * 「2.身心健康醫學講座/ 開課教師: 王文宏,余靈珊」（半形逗號分隔多老師）
 * 「5.地球科學/開課教師: 楊仁凱,托星豪,張詠斌,方盈智」
 * 這類文章常完全沒有分數與成績，只有心得，屬私人心得（朋友可見、公開不可見）。
 * 內文提到成績（如更新段落「結果有A-」）不擷取，避免誤抓。
 */
function parseNumberedTeacherHeader(line: string): Omit<CourseGuess, "headerStart"> | null {
  const m = line.match(/^\d+\s*[.、)）]\s*(.+?)\s*\/\s*開課教師\s*:\s*(.+)$/);
  if (!m) return null;
  const courseName = m[1].trim();
  if (!courseName || courseName.length > 40) return null;
  if (/[。，！？；…]/.test(courseName)) return null;
  const teacher = m[2].split(/[,、]/).map((t) => t.trim()).filter(Boolean).join("、");
  if (!teacher || !looksLikeTeacher(teacher)) return null;
  return { courseName, teacher, headerHint: line };
}

/** 編號+開課教師格式整篇解析：每門標題行到下一門標題行（或文末）為一段。 */
function parseNumberedTeacherArticle(text: string): ImportCandidate[] | null {
  const lines = text.split("\n");
  const starts: { offset: number; guess: Omit<CourseGuess, "headerStart"> }[] = [];
  let offset = 0;
  lines.forEach((raw) => {
    const guess = parseNumberedTeacherHeader(normalizeText(raw).trim());
    if (guess) starts.push({ offset, guess });
    offset += raw.length + 1;
  });
  if (!starts.length) return null;
  return starts.map((st, idx) => {
    const segEnd = idx + 1 < starts.length ? starts[idx + 1].offset : text.length;
    const segment = text.slice(st.offset, segEnd);
    const nl = segment.indexOf("\n");
    const body = nl >= 0 ? segment.slice(nl + 1) : "";
    // 段內若有標籤分數一併擷取；沒有就是無分數私人心得
    const scores: Record<ScoreField, number | null> = { sweet: null, cool: null, push: null, content: null };
    const scoreConversions: string[] = [];
    const unresolvedScores: { field: ScoreField; value: number }[] = [];
    for (const h of findScoreHits(body)) {
      if (h.value != null && scores[h.field] == null) scores[h.field] = h.value;
      if (h.conversion) scoreConversions.push(h.conversion);
      if (h.unresolvedValue != null && !unresolvedScores.some((u) => u.field === h.field)) {
        unresolvedScores.push({ field: h.field, value: h.unresolvedValue });
      }
    }
    let pushAuto = false;
    if (scores.push == null && !unresolvedScores.some((u) => u.field === "push")) {
      const auto = computeAutoPush(scores.sweet, scores.cool, scores.content);
      if (auto != null) { scores.push = auto; pushAuto = true; }
    }
    const hasScore = scores.sweet != null || scores.cool != null ||
      scores.content != null || scores.push != null;
    const warnings: string[] = [];
    for (const u of unresolvedScores) {
      warnings.push(`${FIELD_LABEL[u.field]}分數 ${u.value} 未寫分母，可能是 ${u.value <= 10 ? "10" : "100"} 分制，請確認換算或手動修改後才能儲存`);
    }
    if (hasScore) {
      const missing = (["sweet", "cool", "push"] as ScoreField[])
        .filter((f) => scores[f] == null && !unresolvedScores.some((u) => u.field === f))
        .map((f) => FIELD_LABEL[f]);
      if (missing.length) warnings.push(`缺${missing.join("、")}分數`);
    }
    return {
      ...st.guess, ...scores,
      text: cleanBodyText(body),
      confidence: hasScore ? 0.9 : 0.85,
      warnings,
      ...(scoreConversions.length ? { scoreConversions } : {}),
      ...(unresolvedScores.length ? { unresolvedScores } : {}),
      ...(pushAuto ? { pushAuto } : {}),
      // 無分數心得：只存 privateNotes、不存公開分數；預設朋友（邀請成員）看得到
    };
  });
}

/**
 * 通用切分 fallback：特定格式都對不上、或分數群組數明顯少於標題數時使用。
 * 以「標題行」為錨點切段，標題辨識涵蓋各種編號寫法：
 * 「1.課名 老師」「1-課名 老師」「1、課名」「(1)課名」「一、課名 老師」
 * 「【課名】老師」「[課名] 老師」「# 課名」，以及下一行就是分數的短標題行。
 * 每段擷取課名/老師/分數/內文；信心低的段落也保留為需確認候選，不丟棄。
 */
const GENERIC_NUMBERED_RE =
  /^\s*(?:\d{1,2}\s*[.、)）\-—:：]|[(（]\d{1,2}[)）]|[一二三四五六七八九十ㄧ]{1,3}\s*[、.．:：]|#{1,3}\s+)\s*(.+)$/;
const GENERIC_BRACKET_RE = /^\s*(?:【([^】]{2,40})】|\[([^\]]{2,40})\])\s*(.*)$/;
const SCORE_LINE_RE =
  /^\d+(\.\d+)?\s*\/\s*(5|10|100)$|^[★☆]{2,5}(\.5)?$|^(給分|難度|甜度|涼度|輕鬆度|內容|料度|推薦程度|推薦指數|推薦分數|推薦度|推薦|總評|整體評價|推|甜|涼|料)\s*(是|為)?\s*[:：]?\s*(\d|[🌝🌕🌖🌔🌗🌓🌘🌒🌚🌑★☆])/u;
const CATEGORY_WORDS = new Set([
  "跨院", "跨院選修", "博雅", "通識", "體育", "系必修", "系選修", "必修", "選修",
  "英文", "服學", "服務學習", "其他", "研究所", "大學部", "中文", "國文",
]);

interface GenericHeader { lineIndex: number; offset: number; headerText: string; numbered: boolean }

function detectGenericHeaders(text: string): GenericHeader[] {
  const lines = text.split("\n");
  const headers: GenericHeader[] = [];
  let offset = 0;
  const offsets = lines.map((l) => { const s = offset; offset += l.length + 1; return s; });
  lines.forEach((raw, i) => {
    const line = normalizeText(raw).trim();
    if (!line || line.length > 50) return;
    if (CHAPTER_RE.test(line) || /^[-—_=~*]{3,}$/.test(line)) return;
    let headerText: string | null = null;
    let numbered = false;
    const num = line.match(GENERIC_NUMBERED_RE);
    const bracket = line.match(GENERIC_BRACKET_RE);
    if (num) { headerText = num[1].trim(); numbered = true; }
    else if (bracket) {
      headerText = [bracket[1] ?? bracket[2], bracket[3]].filter(Boolean).join(" ").trim();
      numbered = true;
    } else {
      // 無編號短標題：下一非空行是分數行才算錨點，避免心得句子誤判
      if (!looksLikeHeader(cleanHeaderLine(line))) return;
      const next = lines.slice(i + 1, i + 4).map((l) => normalizeText(l).trim()).find(Boolean);
      if (!next || !SCORE_LINE_RE.test(next)) return;
      headerText = line;
    }
    if (!headerText || headerText.length < 2 || headerText.length > 45) return;
    if (/[。，！？；…]/.test(headerText)) return;
    if (NOISE_RE.test(headerText) || CATEGORY_RE.test(headerText)) return;
    if (CATEGORY_WORDS.has(headerText)) return; // 「一、跨院」是分類不是課
    if (SCORE_LINE_RE.test(headerText)) return;
    headers.push({ lineIndex: i, offset: offsets[i], headerText, numbered });
  });
  return headers;
}

function parseGenericArticle(text: string): ImportCandidate[] {
  const headers = detectGenericHeaders(text);
  if (!headers.length) return [];
  const out: ImportCandidate[] = [];
  headers.forEach((h, idx) => {
    const segEnd = idx + 1 < headers.length ? headers[idx + 1].offset : text.length;
    const segment = text.slice(h.offset, segEnd);
    const nl = segment.indexOf("\n");
    const body = nl >= 0 ? segment.slice(nl + 1) : "";
    const guess = guessCourseTeacher(h.headerText);
    // 段內前幾行若有「老師：」標籤，補上老師
    if (!guess.teacher) {
      const lt = body.split("\n").slice(0, 4).join("\n")
        .match(/(?:授課老師|授課教師|開課教師|老師|教師|教授)\s*[:：]\s*([^\n,，;；]+)/);
      if (lt) guess.teacher = cleanHeaderLine(lt[1]).replace(/(老師|教授)$/, "").trim();
    }
    const scores: Record<ScoreField, number | null> = { sweet: null, cool: null, push: null, content: null };
    const scoreConversions: string[] = [];
    const unresolvedScores: { field: ScoreField; value: number }[] = [];
    for (const hit of findScoreHits(body)) {
      if (hit.value != null && scores[hit.field] == null) {
        scores[hit.field] = hit.value;
        if (hit.conversion) scoreConversions.push(hit.conversion);
      }
      if (hit.unresolvedValue != null && !unresolvedScores.some((u) => u.field === hit.field)) {
        unresolvedScores.push({ field: hit.field, value: hit.unresolvedValue });
      }
    }
    const hasScore = Object.values(scores).some((v) => v != null) || unresolvedScores.length > 0;
    const bodyText = cleanBodyText(body);
    // 段落要有分數、老師或足夠內文才保留；編號標題但什麼都沒有的多半是內文條列
    if (!hasScore && !guess.teacher && bodyText.length < 20) return;
    if (!guess.courseName) return;
    let pushAuto = false;
    if (scores.push == null && !unresolvedScores.some((u) => u.field === "push")) {
      const auto = computeAutoPush(scores.sweet, scores.cool, scores.content);
      if (auto != null) { scores.push = auto; pushAuto = true; }
    }
    const warnings: string[] = [];
    if (!guess.teacher) warnings.push("未辨識到老師，請確認");
    for (const u of unresolvedScores) {
      warnings.push(`${FIELD_LABEL[u.field]}分數 ${u.value} 未寫分母，可能是 ${u.value <= 10 ? "10" : "100"} 分制，請確認換算或手動修改後才能儲存`);
    }
    if (hasScore) {
      const missing = (["sweet", "cool", "push"] as ScoreField[])
        .filter((f) => scores[f] == null && !unresolvedScores.some((u) => u.field === f))
        .map((f) => FIELD_LABEL[f]);
      if (missing.length) warnings.push(`缺${missing.join("、")}分數`);
    }
    const confidence = Math.min(0.95,
      0.4 + (guess.courseName ? 0.15 : 0) + (guess.teacher ? 0.2 : 0) +
      (scores.push != null ? 0.2 : 0));
    if (confidence < 0.6) warnings.push("通用切分信心較低，請確認課名/老師/分數");
    const { headerStart: _hs, ...rest } = guess;
    out.push({
      ...rest, headerHint: h.headerText,
      grade: rest.grade ?? extractGrade(segment),
      ...scores, text: bodyText, confidence, warnings,
      ...(scoreConversions.length ? { scoreConversions } : {}),
      ...(unresolvedScores.length ? { unresolvedScores } : {}),
      ...(pushAuto ? { pushAuto } : {}),
    });
  });
  return out;
}

export interface ImportDiagnostics {
  /** 通用切分找到的標題錨點數 */
  headerCount: number;
  /** 找到的分數（標籤/獨立行/星號/月亮）總數 */
  scoreCount: number;
  /** 通用切分可切出的候選數 */
  genericCount: number;
}

/** 解析診斷：整篇抓不到時給管理員看找到幾個標題、幾個分數，而不是只顯示失敗。 */
export function diagnoseManualImport(raw: string): ImportDiagnostics {
  const text = normalizeText(raw ?? "");
  return {
    headerCount: detectGenericHeaders(text).length,
    scoreCount: findScoreHits(text).length,
    genericCount: parseGenericArticle(text).length,
  };
}

/**
 * 解析貼上文字，輸出候選清單（一篇多課會拆成多筆）。
 * 回傳課名/老師/分數與該門課的評價內文（text，僅供管理員私人整理）；
 * headerHint 僅供預覽修正、不入庫。
 */
export function parseManualImport(raw: string): ImportCandidate[] {
  const text = normalizeText(raw ?? "");
  if (!text.trim()) return [];
  const slash = parseSlashArticle(text);
  if (slash) return slash;
  const moon = parseMoonArticle(text);
  if (moon) return moon;
  const numberedTeacher = parseNumberedTeacherArticle(text);
  if (numberedTeacher) return numberedTeacher;
  const clusters = clusterHits(findScoreHits(text));
  // 通用切分：標題錨點比分數群組多（分數寫法沒被認得、或無分數多門課）時改用通用切分，
  // 避免只抓到少數幾門；信心低的段落保留為需確認候選，不丟棄。
  const generic = parseGenericArticle(text);
  if (generic.length >= 2 && generic.length > clusters.length) return generic;

  if (clusters.length === 0) {
    if (generic.length >= 1) return generic;
    const guess = guessCourseTeacher(text);
    const looksLikeCourse = /(?:課程名稱|課程|課名)\s*[:：]/.test(text)
      || (guess.headerHint.length <= 24 && !/[。，！？]/.test(guess.headerHint));
    if (!guess.courseName || !looksLikeCourse) return [];
    const { headerStart, ...rest } = guess;
    // 內文 = 標題行之後的文字
    const afterHeader = text.slice(headerStart);
    const nl = afterHeader.indexOf("\n");
    return [{
      ...rest, grade: rest.grade ?? extractGrade(text),
      sweet: null, cool: null, push: null, content: null,
      text: nl >= 0 ? cleanBodyText(afterHeader.slice(nl + 1)) : "",
      confidence: 0.5, warnings: [],
    }];
  }

  // 先算每組分數的標題位置，內文邊界 = 本組分數結束 → 下一門課標題開始
  const bounds = clusters.map((cluster, i) => {
    const start = Math.min(...cluster.map((h) => h.start));
    const end = Math.max(...cluster.map((h) => h.end));
    const segStart = i === 0 ? 0 : Math.max(...clusters[i - 1].map((h) => h.end));
    const guess = guessCourseTeacher(text.slice(segStart, start));
    return { cluster, start, end, segStart, guess, headerAbs: segStart + guess.headerStart };
  });

  const candidates: ImportCandidate[] = [];
  for (let i = 0; i < bounds.length; i++) {
    const { cluster, end } = bounds[i];
    const { headerStart: _hs, ...guess } = bounds[i].guess;
    const bodyEnd = i + 1 < bounds.length ? bounds[i + 1].headerAbs : text.length;
    const bodyText = cleanBodyText(text.slice(end, Math.max(end, bodyEnd)));
    // 修課成績：標題尾端 > 分數前標籤（修課成績:A+）> 內文標籤
    if (!guess.grade) {
      guess.grade = extractGrade(text.slice(bounds[i].segStart, bounds[i].start))
        ?? extractGrade(text.slice(end, Math.max(end, bodyEnd)));
    }
    const scores: Record<ScoreField, number | null> = { sweet: null, cool: null, push: null, content: null };
    const scoreConversions: string[] = [];
    const unresolvedScores: { field: ScoreField; value: number }[] = [];
    for (const h of cluster) {
      if (h.value != null) scores[h.field] = h.value;
      if (h.conversion) scoreConversions.push(h.conversion);
      if (h.unresolvedValue != null) {
        unresolvedScores.push({ field: h.field, value: h.unresolvedValue });
      }
    }

    // 「課名 老師」寫法被猜反時修正：課名含「老師」而老師欄沒有 → 互換
    if (/老師|教授/.test(guess.courseName) && guess.teacher && !/老師|教授/.test(guess.teacher)) {
      const t = guess.teacher;
      guess.teacher = guess.courseName.replace(/(老師|教授)$/, "").trim();
      guess.courseName = t;
    }
    const warnings: string[] = [];
    if (!guess.courseName) warnings.push("課名不明，請手動填寫並選擇對應課程");
    if (!guess.teacher) warnings.push("未辨識到老師，請確認");
    else if (/^[\u4e00-\u9fff](、[\u4e00-\u9fff])*$/.test(guess.teacher)) {
      warnings.push("文章只寫老師姓氏，請確認對應課程的老師全名");
    }
    // 原文只有甜/涼/料、沒寫推分：自動以有填分項平均算推分並標示系統計算
    let pushAuto = false;
    if (scores.push == null && !unresolvedScores.some((u) => u.field === "push")) {
      const auto = computeAutoPush(scores.sweet, scores.cool, scores.content);
      if (auto != null) {
        scores.push = auto;
        pushAuto = true;
        const used = (["sweet", "cool", "content"] as ScoreField[])
          .filter((f) => scores[f] != null).map((f) => FIELD_LABEL[f]).join("");
        scoreConversions.push(`推 原文未寫 → 系統以${used}平均計算 ${auto}`);
      }
    }
    for (const u of unresolvedScores) {
      warnings.push(
        `${FIELD_LABEL[u.field]}分數 ${u.value} 未寫分母，可能是 ${u.value <= 10 ? "10" : "100"} 分制，請確認換算或手動修改後才能儲存`
      );
    }
    const missing = (["sweet", "cool", "push"] as ScoreField[])
      .filter((f) => scores[f] == null && !unresolvedScores.some((u) => u.field === f))
      .map((f) => FIELD_LABEL[f]);
    if (missing.length) warnings.push(`缺${missing.join("、")}分數`);

    const filled = 3 - missing.length;
    const confidence = Math.min(
      1,
      filled * 0.25 + (guess.courseName ? 0.2 : 0) + (guess.teacher ? 0.05 : 0)
    );
    candidates.push({
      ...guess, ...scores, text: bodyText, confidence, warnings,
      ...(scoreConversions.length ? { scoreConversions } : {}),
      ...(unresolvedScores.length ? { unresolvedScores } : {}),
      ...(pushAuto ? { pushAuto } : {}),
    });
  }
  // 主解析有課名抓不到的筆、且通用切分切得出至少一樣多門時，改用通用切分結果
  if (candidates.some((c) => !c.courseName) && generic.length >= candidates.length && generic.length > 0) {
    return generic;
  }
  return candidates;
}

/** 常見異體字正規化（文章與目錄寫法不同時仍能配對，如吳奕昕/吳亦昕、夏皓清/夏晧清）。 */
const VARIANT_CHARS: Record<string, string> = {
  奕: "亦", 晧: "皓", 峯: "峰", 臺: "台", 渰: "湄", 崑: "昆", 堃: "坤",
};

function normKey(s: string): string {
  return s.toLowerCase()
    .replace(/[奕晧峯臺渰崑堃]/g, (c) => VARIANT_CHARS[c] ?? c)
    .replace(/[\s\p{P}\p{S}]/gu, "");
}

/** 已正規化字串的相似度（與舊版 similarity 完全相同算法，只是正規化與字集預先算好）。 */
function similarityNorm(x: string, setX: Set<string>, y: string, setY: Set<string>): number {
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return 0.85;
  const [small, big] = setX.size <= setY.size ? [setX, setY] : [setY, setX];
  let inter = 0;
  for (const c of small) if (big.has(c)) inter++;
  return inter / Math.max(setX.size, setY.size);
}

interface TeacherPart { raw: string; norm: string; set: Set<string> }

function splitTeacherParts(teacher: string): TeacherPart[] {
  return teacher.split(/[,、]/).map((t) => t.trim()).filter(Boolean)
    .map((raw) => { const norm = normKey(raw); return { raw, norm, set: new Set(norm) }; });
}

/**
 * 課程目錄索引：全學期目錄 10,149 門，正規化課名/老師、字集、學期集合、
 * 搜尋字串只在目錄載入後計算一次，之後每次對應/搜尋都重用。
 * （舊版每筆候選、每次 render 都對全目錄重跑 regex 正規化與字集建立，
 *   15 筆候選一次 render 實測約 2.3 秒，是後台填寫對應時卡頓主因。）
 * 以 courses 陣列本身為鍵快取，目錄換新陣列時自動重建。
 */
export interface CourseIndex {
  courses: Course[];
  byId: Map<string, Course>;
  entries: {
    course: Course;
    normName: string; nameSet: Set<string>;
    normNameEn: string; nameEnSet: Set<string> | null; nameEnAsciiOnly: boolean;
    normTeacher: string; teacherSet: Set<string>;
    teacherParts: TeacherPart[];
    semesters: Set<string>;
    haystack: string;
  }[];
}

const indexCache = new WeakMap<Course[], CourseIndex>();

export function buildCourseIndex(courses: Course[]): CourseIndex {
  const cached = indexCache.get(courses);
  if (cached) return cached;
  const index: CourseIndex = {
    courses,
    byId: new Map(courses.map((c) => [c.id, c])),
    entries: courses.map((course) => {
      const normName = normKey(course.nameZh);
      const normNameEn = course.nameEn ? normKey(course.nameEn) : "";
      const normTeacher = normKey(course.teacher);
      return {
        course,
        normName, nameSet: new Set(normName),
        normNameEn, nameEnSet: course.nameEn ? new Set(normNameEn) : null,
        nameEnAsciiOnly: !/[^\x00-\x7f]/.test(normNameEn),
        normTeacher, teacherSet: new Set(normTeacher),
        teacherParts: splitTeacherParts(course.teacher),
        semesters: new Set(course.semesters ?? []),
        haystack: course.nameZh + course.teacher + (course.depts ?? [course.dept]).join(""),
      };
    }),
  };
  indexCache.set(courses, index);
  return index;
}

function toIndex(courses: Course[] | CourseIndex): CourseIndex {
  return Array.isArray(courses) ? buildCourseIndex(courses) : courses;
}

/** 老師相符度：多位老師（、或,分隔）逐人比對取平均最佳配對，
 *  文章只寫其中一位合開老師也能配到；同課名不同老師分數會明顯較低。 */
function teacherSimilarityParts(pa: TeacherPart[], pb: TeacherPart[]): number {
  if (!pa.length || !pb.length) return 0;
  const best = pa.map((x) => Math.max(...pb.map((y) => {
    // 文章只寫姓氏（如「蔡」）時，姓氏相符給 0.9（不給滿分，同姓多人靠學期與人工確認區分）
    if (x.raw.length === 1 && y.raw.startsWith(x.raw)) return 0.9;
    return similarityNorm(x.norm, x.set, y.norm, y.set);
  })));
  return best.reduce((sum, v) => sum + v, 0) / best.length;
}

const isSurnameOnly = (teacher: string) =>
  /^[\u4e00-\u9fff](、[\u4e00-\u9fff])*$/.test(teacher.trim());

/** 依課名+老師在目錄中找候選課程；分數不夠高時不自動配對，避免亂配。
 *  評分公式與舊版完全相同，只是改用預先計算的索引與同名/同老師快取。 */
export function matchCourses(
  candidate: Pick<ImportCandidate, "courseName" | "teacher" | "semester">,
  courses: Course[] | CourseIndex,
  limit = 5
): CourseMatch[] {
  const index = toIndex(courses);
  const surnameOnly = !!candidate.teacher && isSurnameOnly(candidate.teacher);
  // 文章常寫「社會文化分析（全英）」，目錄課名不含（全英）（另有 english 欄位），比對時去掉
  const candName = normKey(candidate.courseName.replace(/[（(]全英[）)]/g, ""));
  const candNameSet = new Set(candName);
  const candTeacher = normKey(candidate.teacher);
  const candTeacherSet = new Set(candTeacher);
  const candTeacherParts = splitTeacherParts(candidate.teacher);
  // 候選課名沒有英數字時，純英文課名的相似度必為 0（無共同字元），可直接跳過
  const candHasAscii = /[a-z0-9]/.test(candName);
  // 同課名（跨系所/分班重複條目）與同老師在目錄中大量重複，快取後只算一次
  const nameScoreCache = new Map<string, number>();
  const teacherScoreCache = new Map<string, number>();
  const swappedNameCache = new Map<string, number>(); // sim(老師, 課名)
  const swappedTeacherCache = new Map<string, number>(); // sim(課名, 老師)

  type Scored = Omit<CourseMatch, "reason"> & { offeredInSemester: boolean };
  const scored: Scored[] = [];
  for (const e of index.entries) {
    const nameKey = `${e.normName}\0${e.normNameEn}`;
    let nameScore = nameScoreCache.get(nameKey);
    if (nameScore === undefined) {
      nameScore = Math.max(
        similarityNorm(candName, candNameSet, e.normName, e.nameSet),
        e.nameEnSet && (candHasAscii || !e.nameEnAsciiOnly)
          ? similarityNorm(candName, candNameSet, e.normNameEn, e.nameEnSet) : 0
      );
      nameScoreCache.set(nameKey, nameScore);
    }
    // 課名與老師互換寫法（「課名 老師」被猜反）時也能配到
    let swappedByName = swappedNameCache.get(e.normName);
    if (swappedByName === undefined) {
      swappedByName = similarityNorm(candTeacher, candTeacherSet, e.normName, e.nameSet) * 0.9;
      swappedNameCache.set(e.normName, swappedByName);
    }
    let swappedByTeacher = swappedTeacherCache.get(e.course.teacher);
    if (swappedByTeacher === undefined) {
      swappedByTeacher = similarityNorm(candName, candNameSet, e.normTeacher, e.teacherSet) * 0.5;
      swappedTeacherCache.set(e.course.teacher, swappedByTeacher);
    }
    const swapped = Math.max(swappedByName, swappedByTeacher);
    // 上界剪枝：主分數最高 nameScore*0.7+0.25+0.05，連同 swapped 都不到門檻就不必算老師分
    if (Math.max(nameScore * 0.7 + 0.3, swapped) < 0.45) continue;
    let teacherScore = 0;
    if (candidate.teacher) {
      const cached = teacherScoreCache.get(e.course.teacher);
      if (cached !== undefined) teacherScore = cached;
      else {
        teacherScore = teacherSimilarityParts(candTeacherParts, e.teacherParts);
        teacherScoreCache.set(e.course.teacher, teacherScore);
      }
    }
    const offeredInSemester = !!candidate.semester && e.semesters.has(candidate.semester);
    // 文章沒寫老師（如月亮 emoji 格式只有學期+課名+成績）：
    // 只靠課名+學期評分，課名完全相符且該學期有開課才拿滿分；
    // 同課名多位老師時靠學期加分區分，學期不在目錄（109/110）則同分列需確認。
    const score = Math.min(1, Math.max(
      candidate.teacher
        ? nameScore * 0.7 + teacherScore * 0.25 + (offeredInSemester ? 0.05 : 0)
        : nameScore * 0.95 + (offeredInSemester ? 0.05 : 0),
      swapped
    ));
    if (score >= 0.45) {
      scored.push({ course: e.course, score, nameScore, teacherScore, offeredInSemester });
    }
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ offeredInSemester, ...m }) => {
      const baseReason =
        m.nameScore >= 0.99 && m.teacherScore >= 0.99 ? "課名與老師完全符合"
        : m.nameScore >= 0.85 && surnameOnly && m.teacherScore >= 0.85
          ? "課名符合、老師姓氏符合（文章只寫姓氏）"
        : m.nameScore >= 0.85 ? "課名高度相符"
        : m.teacherScore >= 0.99 ? "老師符合、課名部分相符"
        : "部分相符，請人工確認";
      const reason = offeredInSemester ? `${baseReason}、${candidate.semester} 有開課` : baseReason;
      return { ...m, reason };
    });
}

/** 手動搜尋選課：用預先串好的 haystack 比對，湊滿 limit 筆就停，不掃完整份目錄。
 *  結果順序與舊版 filter().slice() 相同（目錄順序前 N 筆）。 */
export function searchCourses(
  courses: Course[] | CourseIndex,
  term: string,
  limit = 8
): Course[] {
  const q = term.trim();
  if (!q) return [];
  const index = toIndex(courses);
  const out: Course[] = [];
  for (const e of index.entries) {
    if (e.haystack.includes(q)) {
      out.push(e.course);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** 自動選定條件：課名與老師都要高度相符（老師對不上不自動選，
 *  例如同課名不同老師、或異體字夏皓清/夏晧清，交管理員確認）；
 *  且明顯領先第二名。例外：前幾名是同課名+同老師的跨系所/分班重複條目時，
 *  選開課學期最多、最近開課的那筆。 */
export function autoMatch(
  matches: CourseMatch[], candidateTeacher = "", candidateSemester?: string
): Course | null {
  const [top] = matches;
  if (!top || top.score < 0.8 || top.nameScore < 0.85) return null;
  if (candidateTeacher && top.teacherScore < 0.85) return null;
  // 文章沒寫老師：課名要完全相符、且該學期目錄有開課才自動選定；
  // 學期不在目錄（109/110）或沒寫學期，列需確認給候選，不亂配。
  if (!candidateTeacher) {
    if (top.nameScore < 0.99) return null;
    if (!candidateSemester || !(top.course.semesters ?? []).includes(candidateSemester)) return null;
  }
  // 學期有開課的加分（0.05）是有效區分，只把幾乎同分者視為平手
  const tied = matches.filter((m) => top.score - m.score < 0.02);
  if (tied.length > 1) {
    const sameCourse = tied.every(
      (m) => m.course.nameZh === top.course.nameZh && m.course.teacher === top.course.teacher
    );
    if (!sameCourse) return null;
    return [...tied].sort((a, b) =>
      (b.course.semesters?.length ?? 0) - (a.course.semesters?.length ?? 0) ||
      (b.course.semester ?? "").localeCompare(a.course.semester ?? "")
    )[0].course;
  }
  return top.course;
}

/**
 * 目錄反查修正：解析出的課名/老師對應不到目錄時，把標題文字拿去目錄反查——
 * 目錄課名與老師姓名都出現在標題裡就拆對（如「跨院 醫學媒體識讀與生醫文獻導讀 劉勃佑」
 * 去掉分類前綴）；也試去掉分類前綴詞的變體，配對分數明顯較好才採用。
 * 已能自動對應的候選不動，避免改壞。
 */
export function refineCandidateWithCatalog(
  candidate: ImportCandidate,
  courses: Course[] | CourseIndex
): ImportCandidate {
  const index = toIndex(courses);
  const origMatches = matchCourses(candidate, index);
  if (autoMatch(origMatches, candidate.teacher, candidate.semester)) return candidate;
  const origTop = origMatches[0]?.score ?? 0;

  // 1) 目錄反查：標題（headerHint+課名+老師）同時包含目錄課名與老師姓名
  const headerNorm = normKey(
    `${candidate.headerHint} ${candidate.courseName} ${candidate.teacher}`);
  let best: { course: Course; rank: number } | null = null;
  if (headerNorm.length >= 4) {
    for (const e of index.entries) {
      if (e.normName.length < 3 || !headerNorm.includes(e.normName)) continue;
      const teacherHit = e.teacherParts.some(
        (p) => p.norm.length >= 2 && headerNorm.includes(p.norm));
      if (!teacherHit) continue;
      const rank = e.normName.length * 2 +
        (candidate.semester && e.semesters.has(candidate.semester) ? 5 : 0);
      if (!best || rank > best.rank) best = { course: e.course, rank };
    }
  }
  if (best) {
    return {
      ...candidate,
      courseName: best.course.nameZh,
      teacher: best.course.teacher,
      warnings: candidate.warnings.filter((w) => !w.startsWith("未辨識到老師")),
    };
  }

  // 2) 去分類前綴變體：「跨院 醫學…」「博雅向度四 現今科技與社會」等
  const stripped = candidate.courseName
    .replace(/^(跨院選修|跨院|博雅課程|博雅向度[一二三四五六]|博雅|通識課程|通識|系必修|系選修|必修|選修|體育|英文|服學|服務學習|其他)[\s:：]*/, "")
    .trim();
  if (stripped && stripped !== candidate.courseName) {
    const variant = { ...candidate, courseName: stripped };
    const top = matchCourses(variant, index)[0]?.score ?? 0;
    if (top > origTop + 0.05) return variant;
  }
  return candidate;
}

/**
 * 內容指紋：評價內文（正規化）+ 分數 + 成績的雜湊。
 * 沒有來源連結時用它判重：不同文章評同一門課、內容不同 → 指紋不同 → 兩筆都保留；
 * 同一篇文章重複貼上 → 指紋相同 → 跳過。只存雜湊，不存內文到公開集合。
 */
export function contentFingerprint(input: {
  text?: string; sweet: number | null; cool: number | null;
  content?: number | null; push: number | null; grade?: string;
}): string {
  const raw = [normalizeText(input.text ?? ""), input.sweet ?? "", input.cool ?? "",
    input.content ?? "", input.push ?? "", input.grade ?? ""].join("|");
  let h1 = 0x811c9dc5, h2 = 5381;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (Math.imul(h2, 33) ^ c) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

/**
 * 去重鍵：只有「同一來源連結 + 同一課程」算重複匯入；
 * 不同來源連結的同課程是不同人的評價，兩筆都保留計入平均。
 * 沒有來源連結時改用內容指紋判重；舊紀錄兩者都沒有時以 id 為鍵，永遠不誤擋新匯入。
 */
export function externalScoreKey(
  s: Pick<ExternalScore, "courseId" | "courseName" | "teacher" | "sourceUrl"> &
    { fingerprint?: string; id?: string }
): string {
  const coursePart = s.courseId ?? `${normKey(s.courseName)}|${normKey(s.teacher)}`;
  const url = (s.sourceUrl ?? "").trim().toLowerCase();
  if (url) return `url::${url}::${coursePart}`;
  if (s.fingerprint) return `fp::${s.fingerprint}::${coursePart}`;
  return `legacy::${s.id ?? Math.random().toString(36).slice(2)}::${coursePart}`;
}

export function aggregateExternalScores(list: ExternalScore[]) {
  const active = list.filter((s) => s.status === "active");
  const avg = (pick: (s: ExternalScore) => number | null) => {
    const xs = active.map(pick).filter((v): v is number => v != null);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  return {
    count: active.length,
    sweet: avg((s) => s.sweet),
    cool: avg((s) => s.cool),
    push: avg((s) => s.push),
    content: avg((s) => s.content ?? null),
    sources: active
      .filter((s) => s.sourceUrl)
      .map((s) => ({ url: s.sourceUrl as string, label: s.sourceLabel })),
  };
}

/** 從貼上文字擷取來源連結（優先 Dcard 連結），供批次匯入自動帶入。 */
export function extractSourceUrl(text: string): string | undefined {
  const urls = text.match(/https?:\/\/[^\s<>"'）)]+/g) ?? [];
  const cleaned = urls.map((u) => u.replace(/[，。；、]+$/, ""));
  return cleaned.find((u) => /dcard\.tw/i.test(u)) ?? cleaned[0];
}

/** 批次貼上多篇文章：以單獨一行 ===（或 ＝＝＝）分隔。 */
export function splitBatchArticles(text: string): string[] {
  return text
    .split(/^\s*(?:={3,}|＝{3,})\s*$/m)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 批次匯入時是否需要管理員逐筆確認（其餘高信心自動選定、收合摘要）。 */
export function candidateNeedsReview(
  c: Pick<ImportCandidate, "warnings" | "unresolvedScores" | "confidence" | "courseName">,
  courseId: string | null,
  duplicate: boolean
): boolean {
  return duplicate || !courseId || !c.courseName.trim() ||
    (c.warnings?.length ?? 0) > 0 ||
    (c.unresolvedScores?.length ?? 0) > 0 ||
    c.confidence < 0.6;
}
