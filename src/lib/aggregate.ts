import type { Aggregate, ExternalScore, Review } from "./types";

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
