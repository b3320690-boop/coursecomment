import type { Aggregate, Course, ExternalScore, Review } from "./types";

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/**
 * 合併平均：站內 published 評價 + active 外部參考分數一起算（Chu 定案，
 * 站內資料太少，外部參考直接當網站參考資料）。
 * 各分項只計有填的筆數（快速評分／只有推分的外部筆不稀釋甜涼料）。
 * count 為合併筆數，siteCount/externalCount 供標示組成。
 */
export function aggregate(reviews: Review[], external: ExternalScore[] = []): Aggregate {
  const pub = reviews.filter((r) => r.status === "published");
  const ext = external.filter((s) => s.status === "active");
  const pick = (site: (number | null)[], extVals: (number | null)[]) =>
    avg([...site, ...extVals].filter((v): v is number => v != null));
  return {
    count: pub.length + ext.length,
    siteCount: pub.length,
    externalCount: ext.length,
    push: pick(pub.map((r) => r.push), ext.map((s) => s.push)),
    sweet: pick(pub.map((r) => r.sweet), ext.map((s) => s.sweet)),
    easy: pick(pub.map((r) => r.easy), ext.map((s) => s.cool)),
    content: pick(pub.map((r) => r.content), ext.map((s) => s.content ?? null)),
    likes: pub.reduce((a, r) => a + r.likes, 0),
    latestAt: Math.max(
      pub.reduce((a, r) => Math.max(a, r.createdAt), 0),
      ext.reduce((a, s) => Math.max(a, s.createdAt), 0),
    ),
  };
}

/** 無任何評價的課程共用空聚合，避免為 9,515 門課逐門建立物件。 */
export const EMPTY_AGGREGATE: Aggregate = {
  count: 0, siteCount: 0, externalCount: 0,
  push: null, sweet: null, easy: null, content: null, likes: 0, latestAt: 0,
};

/**
 * 依課程聚合（一次遍歷評價 + 外部參考）。
 * 只回傳有評價/外部參考的課程；其餘課程用 EMPTY_AGGREGATE。
 * 舊寫法是每門課 filter 全部評價（9,515 × 評價數），排行榜/首頁/搜尋都卡。
 */
export function aggregateByCourse(
  reviews: Review[],
  externalByCourse: Map<string, ExternalScore[]>,
): Map<string, Aggregate> {
  const reviewsByCourse = new Map<string, Review[]>();
  for (const r of reviews) {
    const arr = reviewsByCourse.get(r.courseId);
    if (arr) arr.push(r); else reviewsByCourse.set(r.courseId, [r]);
  }
  const out = new Map<string, Aggregate>();
  for (const [id, rs] of reviewsByCourse) out.set(id, aggregate(rs, externalByCourse.get(id) ?? []));
  for (const [id, es] of externalByCourse) if (!out.has(id)) out.set(id, aggregate([], es));
  return out;
}

/**
 * 依老師聚合（一次遍歷）：站內評價以評價上的 teacher 歸戶，
 * 外部參考以其課程的老師歸戶（與舊排行榜算法一致）。
 * 只回傳目錄中有課程的老師；舊寫法是每位老師掃全目錄（2,092 × 9,515）。
 */
export function aggregateByTeacher(
  courses: Course[],
  reviews: Review[],
  externalScores: ExternalScore[],
): Map<string, Aggregate> {
  const teacherByCourse = new Map<string, string>();
  for (const c of courses) teacherByCourse.set(c.id, c.teacher);
  const reviewsByTeacher = new Map<string, Review[]>();
  for (const r of reviews) {
    const arr = reviewsByTeacher.get(r.teacher);
    if (arr) arr.push(r); else reviewsByTeacher.set(r.teacher, [r]);
  }
  const externalByTeacher = new Map<string, ExternalScore[]>();
  for (const s of externalScores) {
    if (s.courseId == null) continue;
    const t = teacherByCourse.get(s.courseId);
    if (t == null) continue;
    const arr = externalByTeacher.get(t);
    if (arr) arr.push(s); else externalByTeacher.set(t, [s]);
  }
  const catalogTeachers = new Set(teacherByCourse.values());
  const out = new Map<string, Aggregate>();
  for (const [t, rs] of reviewsByTeacher) {
    if (catalogTeachers.has(t)) out.set(t, aggregate(rs, externalByTeacher.get(t) ?? []));
  }
  for (const [t, es] of externalByTeacher) if (!out.has(t)) out.set(t, aggregate([], es));
  return out;
}

export const fmt = (v: number | null | undefined) => (v == null ? "—" : v.toFixed(1));

/** 筆數組成標示：有外部參考時寫清楚來源組成，沒有就只寫站內則數。 */
export function countLabel(a: Aggregate): string {
  if (a.count === 0) return "尚無評價";
  if (a.externalCount === 0) return `${a.siteCount} 則評價`;
  return `共 ${a.count} 筆（站內 ${a.siteCount}・外部參考 ${a.externalCount}）`;
}

/** 熱門分數：合併筆數、按讚、收藏與近期活動的簡單加權（權重可調）。 */
export function hotScore(a: Aggregate, favorites: number, now = Date.now()): number {
  const recency = a.latestAt ? Math.max(0, 1 - (now - a.latestAt) / (30 * 864e5)) : 0;
  return a.count * 3 + a.likes + favorites * 2 + recency * 5;
}
