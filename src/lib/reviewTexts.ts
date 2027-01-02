"use client";
import type { Review, ReviewText } from "./types";
import { getDb, firebaseEnabled } from "./firebase";

/**
 * 站內評價心得文字資料層（v1.6.2 起邀請碼限定）：
 * 公開 reviews 只存分數與 hasText 旗標；text/上課方式/評分方式/適合誰/標籤
 * 存 reviewTexts/{reviewId}，firestore.rules 限定管理員或邀請成員讀取，
 * 未登入/無邀請碼讀不到（403）。有權限時讀回來合併進 Review 顯示（同卡片）。
 */
const READ_LIMIT = 5000;
let cache: ReviewText[] | null = null;
let inflight: Promise<ReviewText[]> | null = null;

export function clearReviewTextsCache(): void { cache = null; inflight = null; }

export async function loadReviewTextsCached(): Promise<ReviewText[]> {
  if (!firebaseEnabled) return [];
  if (cache) return cache;
  if (inflight) return inflight;
  inflight = (async () => {
    const { collection, getDocs, query, limit } = await import("firebase/firestore");
    const snap = await getDocs(query(collection(getDb()!, "reviewTexts"), limit(READ_LIMIT)));
    cache = snap.docs.map((d) => ({ ...(d.data() as ReviewText), id: d.id }));
    return cache;
  })();
  try { return await inflight; } finally { inflight = null; }
}

/** 把心得文字合併進評價（無文字或未讀到時原樣回傳，卡片顯示鎖定提示）。 */
export function mergeReviewText(r: Review, byId: Map<string, ReviewText>): Review {
  const t = byId.get(r.id);
  if (!t) return r;
  return { ...r, text: t.text, teaching: t.teaching, grading: t.grading,
    suitableFor: t.suitableFor, tags: t.tags ?? [], hasText: true };
}

export function reviewHasTextContent(r: Pick<Review, "text"|"teaching"|"grading"|"suitableFor"|"tags">): boolean {
  return Boolean(r.text?.trim() || r.teaching?.trim() || r.grading?.trim()
    || r.suitableFor?.trim() || (r.tags?.length ?? 0) > 0);
}
