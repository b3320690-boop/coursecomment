"use client";
import { useCallback, useEffect, useState } from "react";
import type { Course, ExternalScore, Review, ReviewText } from "./types";
import { loadReviewTextsCached, mergeReviewText, reviewHasTextContent, clearReviewTextsCache } from "./reviewTexts";
import { SAMPLE_COURSES, SAMPLE_REVIEWS } from "./seed";
import { getDb, firebaseEnabled } from "./firebase";
import { REPORT_HIDE_THRESHOLD } from "./types";
import { checkClientRateLimit } from "./ratelimit";
import { setCourseAliases, resolveCourseId, ensureCourseAliases, type CourseAliases } from "./catalogAliases";
import { loadActiveExternalScores } from "./externalScores";

const LS = { reviews: "hkt-reviews-v1", device: "hkt-device", likes: "hkt-likes", favs: "hkt-favs", reports: "hkt-reports" };
const read = <T,>(k: string, fallback: T): T => {
  try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
};
const write = (k: string, v: unknown) => localStorage.setItem(k, JSON.stringify(v));

export function deviceId(): string {
  let id = localStorage.getItem(LS.device);
  if (!id) { id = crypto.randomUUID(); localStorage.setItem(LS.device, id); }
  return id;
}

export interface AppData {
  courses: Course[];
  reviews: Review[];
  likes: Set<string>;
  favs: Set<string>;
  reports: Set<string>;
  device: string;
  loading: boolean;
  catalogSource: "api" | "sample";
  aliases: CourseAliases;
  /** active 外部參考分數（匯入），與站內評價合併計算平均與排行榜 */
  externalScores: ExternalScore[];
  /** active 外部參考分數依課程分組（courseId 已解析為合併後 id） */
  externalByCourse: Map<string, ExternalScore[]>;
  /** 外部參考分數載入失敗訊息（null = 正常）；首頁會顯示提示，不靜默空白 */
  externalError: string | null;
  resolveCourseId: (id: string | null | undefined) => string | null;
  refresh: () => void;
  /** 只重讀裝置本機狀態（收藏等），不重抓遠端資料 */
  refreshLocal: () => void;
}

interface RemoteData {
  courses: Course[];
  reviews: Review[];
  catalogSource: "api" | "sample";
  aliases: CourseAliases;
  externalScores: ExternalScore[];
  externalByCourse: Map<string, ExternalScore[]>;
  externalError: string | null;
}

/** 模組層快取：目錄/評價/外部參考在同一次瀏覽只抓一次，
 * 頁面間切換（首頁→排行榜→搜尋）直接用快取，不重抓、不重算。
 * refresh()（發文/按讚/檢舉/刪除後）會清快取重抓。 */
const EMPTY_EXTERNAL_BY_COURSE = new Map<string, ExternalScore[]>();
let remoteCache: RemoteData | null = null;
let remoteInflight: Promise<RemoteData> | null = null;

/** 清掉模組層快取，下次進頁面重抓（後台編輯已匯入紀錄後呼叫，
 * 讓前台平均/排行榜即時反映，不用等重新整理整個瀏覽器工作階段）。 */
export function invalidateRemoteCache(): void {
  remoteCache = null;
  remoteInflight = null;
}
// 後台資料層（externalScores/privateNotes）寫入後派發此事件，避免循環 import
if (typeof window !== "undefined") {
  window.addEventListener("hkt:invalidate-remote", invalidateRemoteCache);
}

async function loadRemoteData(): Promise<RemoteData> {
  if (remoteCache) return remoteCache;
  if (remoteInflight) return remoteInflight;
  remoteInflight = (async (): Promise<RemoteData> => {
    let courses: Course[] = SAMPLE_COURSES;
    let catalogSource: "api" | "sample" = "sample";
    let aliases: CourseAliases = {};
    // 課程目錄：靜態 JSON（CDN 快取），不耗 Firestore 讀取
    try {
      // no-cache：每次向伺服器確認版本（ETag 未變回 304），部署新目錄後重新整理就拿到新的
      const res = await fetch("/data/catalog.json", { cache: "no-cache" });
      if (res.ok) {
        const data = (await res.json()) as { courses?: Course[]; aliases?: CourseAliases };
        setCourseAliases(data.aliases);
        aliases = data.aliases ?? {};
        if (data.courses?.length) { courses = data.courses; catalogSource = "api"; }
      }
    } catch { /* 使用範例目錄 */ }
    // 免費版：首頁/排行榜/平均分一律由前端用 reviews 即時計算，
    // 不依賴 Cloud Function 重建的快照（Spark 無 Functions）。
    let reviews: Review[];
    if (firebaseEnabled) {
      const { collection, getDocs, query, where, orderBy, limit } = await import("firebase/firestore");
      const db = getDb()!;
      // 公開讀取只查 published（rules 也只開放 published 給一般使用者）；
      // 管理後台另外用 loadAllReviewsForAdmin 讀全部狀態。
      const snap = await getDocs(query(
        collection(db, "reviews"),
        where("status", "==", "published"),
        orderBy("createdAt", "desc"),
        limit(5000), // 上限拉高避免評價成長後排行榜/平均被截斷（以實際回傳數計讀取）
      ));
      reviews = snap.docs.map((d) => { const r = { ...(d.data() as Review), id: d.id }; return { ...r, courseId: resolveCourseId(r.courseId) ?? r.courseId }; });
    } else {
      reviews = read<Review[]>(LS.reviews, SAMPLE_REVIEWS).map((r) => ({ ...r, courseId: resolveCourseId(r.courseId) ?? r.courseId }));
    }
    // 外部參考分數：與站內評價合併計算平均與排行榜；讀取失敗不擋主畫面
    let externalScores: ExternalScore[] = [];
    const externalByCourse = new Map<string, ExternalScore[]>();
    let externalError: string | null = null;
    try {
      externalScores = await loadActiveExternalScores();
      for (const s of externalScores) {
        if (!s.courseId) continue;
        const arr = externalByCourse.get(s.courseId);
        if (arr) arr.push(s); else externalByCourse.set(s.courseId, [s]);
      }
    } catch (e) {
      // 不靜默空白：console 留紀錄，首頁顯示可見提示
      console.error("外部參考分數載入失敗", e);
      externalError = "外部參考分數暫時載入失敗，請重新整理再試。";
    }
    remoteCache = { courses, reviews, catalogSource, aliases, externalScores, externalByCourse, externalError };
    return remoteCache;
  })();
  try {
    return await remoteInflight;
  } finally {
    remoteInflight = null;
  }
}

export function useAppData(): AppData {
  const [remote, setRemote] = useState<RemoteData | null>(remoteCache);
  const [likes, setLikes] = useState<Set<string>>(new Set());
  const [favs, setFavs] = useState<Set<string>>(new Set());
  const [reports, setReports] = useState<Set<string>>(new Set());
  const [device, setDevice] = useState("");
  const [loading, setLoading] = useState(!remoteCache);
  const [tick, setTick] = useState(0);

  const readLocal = useCallback(() => {
    setDevice(deviceId());
    setLikes(new Set(read<string[]>(LS.likes, [])));
    setReports(new Set(read<string[]>(LS.reports, [])));
    // 收藏若存的是合併前的舊 courseId，解析成合併後 id 並寫回裝置
    const rawFavs = read<string[]>(LS.favs, []);
    const resolvedFavs = [...new Set(rawFavs.map((id) => resolveCourseId(id) ?? id))];
    if (resolvedFavs.join() !== rawFavs.join()) write(LS.favs, resolvedFavs);
    setFavs(new Set(resolvedFavs));
  }, []);

  useEffect(() => {
    let cancelled = false;
    readLocal();
    if (remoteCache) { setRemote(remoteCache); setLoading(false); return; }
    setLoading(true);
    loadRemoteData().then((data) => {
      if (cancelled) return;
      setRemote(data);
      readLocal(); // alias 載入後再解析一次收藏舊 id
      setLoading(false);
    }).catch((e) => {
      console.error("資料載入失敗", e);
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [tick, readLocal]);

  const refresh = useCallback(() => {
    remoteCache = null;
    remoteInflight = null;
    setTick((t) => t + 1);
  }, []);
  /** 只重讀裝置本機狀態（收藏/按讚標記），不重抓目錄與評價。 */
  const refreshLocal = useCallback(() => { readLocal(); }, [readLocal]);

  return {
    courses: remote?.courses ?? SAMPLE_COURSES,
    reviews: remote?.reviews ?? [],
    likes, favs, reports, device, loading,
    catalogSource: remote?.catalogSource ?? "sample",
    aliases: remote?.aliases ?? {},
    externalScores: remote?.externalScores ?? [],
    externalByCourse: remote?.externalByCourse ?? EMPTY_EXTERNAL_BY_COURSE,
    externalError: remote?.externalError ?? null,
    resolveCourseId, refresh, refreshLocal,
  };
}

function saveLocalReviews(reviews: Review[]) { write(LS.reviews, reviews); }

/** Firestore SDK 遇到 undefined 欄位會直接 throw（invalid-argument），
 * 選填欄位沒填時必須整欄省略，不能留 undefined。寫入前遞迴清掉。 */
export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripUndefined) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, stripUndefined(v)]),
    ) as T;
  }
  return value;
}

export async function upsertReview(review: Review, all: Review[]): Promise<void> {
  if (firebaseEnabled) {
    const { doc, setDoc, deleteDoc } = await import("firebase/firestore");
    const db = getDb()!;
    // 心得文字拆到 reviewTexts（邀請碼/管理員可讀）；公開 reviews 只留分數與 hasText，
    // rules 也禁止公開文件帶文字欄位，避免繞過前端讀到心得。
    const hasText = reviewHasTextContent(review);
    const { text, teaching, grading, suitableFor, tags, ...pub } = review;
    await setDoc(doc(db, "reviews", review.id),
      stripUndefined({ ...pub, tags: [], hasText: hasText || review.hasText === true }));
    if (hasText) {
      const body: ReviewText = stripUndefined({
        id: review.id, reviewId: review.id, courseId: review.courseId,
        text, teaching, grading, suitableFor, tags: tags ?? [],
        ownerUid: review.ownerUid ?? null,
        createdAt: review.createdAt, updatedAt: review.updatedAt,
      });
      const { id: _omit, ...data } = body;
      await setDoc(doc(db, "reviewTexts", review.id), data);
    } else if (review.hasText === false) {
      // 明確清空心得時刪文字文件；hasText 未知（舊資料/未載入）不刪，避免誤刪
      await deleteDoc(doc(db, "reviewTexts", review.id)).catch(() => {});
    }
    clearReviewTextsCache();
    return;
  }
  const next = all.some((r) => r.id === review.id)
    ? all.map((r) => (r.id === review.id ? review : r))
    : [review, ...all];
  saveLocalReviews(next);
}

export async function deleteReview(id: string, all: Review[]): Promise<void> {
  if (firebaseEnabled) {
    const { doc, deleteDoc } = await import("firebase/firestore");
    await deleteDoc(doc(getDb()!, "reviews", id));
    await deleteDoc(doc(getDb()!, "reviewTexts", id)).catch(() => {});
    clearReviewTextsCache();
    return;
  }
  saveLocalReviews(all.filter((r) => r.id !== id));
}

export async function toggleLike(review: Review, all: Review[], liked: boolean): Promise<void> {
  const likes = new Set(read<string[]>(LS.likes, []));
  if (liked) likes.delete(review.id); else likes.add(review.id);
  write(LS.likes, [...likes]);
  const delta = liked ? -1 : 1;
  if (firebaseEnabled) {
    const { doc, updateDoc, increment } = await import("firebase/firestore");
    await updateDoc(doc(getDb()!, "reviews", review.id), { likes: increment(delta) });
    return;
  }
  saveLocalReviews(all.map((r) => (r.id === review.id ? { ...r, likes: Math.max(0, r.likes + delta) } : r)));
}

export function toggleFav(courseId: string): void {
  const favs = new Set(read<string[]>(LS.favs, []));
  if (favs.has(courseId)) favs.delete(courseId); else favs.add(courseId);
  write(LS.favs, [...favs]);
}

/** 檢舉：同裝置一次；達門檻由前端直接把 status 改為 hidden（免費版無 Cloud Function，
 * firestore.rules 只允許檢舉者改 reportCount/status 且必須達門檻才可隱藏）。 */
export async function reportReview(review: Review, all: Review[], reason: string): Promise<void> {
  if (!checkClientRateLimit("report").ok) return; // 前端節流（免費版無伺服器端速率限制）
  const reports = new Set(read<string[]>(LS.reports, []));
  if (reports.has(review.id)) return;
  reports.add(review.id);
  write(LS.reports, [...reports]);
  if (firebaseEnabled) {
    const { collection, addDoc, doc, updateDoc, increment } = await import("firebase/firestore");
    const db = getDb()!;
    await addDoc(collection(db, "reports"), { reviewId: review.id, reason, deviceId: deviceId(), createdAt: Date.now(), status: "pending" });
    const nextCount = review.reportCount + 1;
    await updateDoc(doc(db, "reviews", review.id), nextCount >= REPORT_HIDE_THRESHOLD
      ? { reportCount: increment(1), status: "hidden" }
      : { reportCount: increment(1) });
    return;
  }
  saveLocalReviews(all.map((r) => {
    if (r.id !== review.id) return r;
    const reportCount = r.reportCount + 1;
    return { ...r, reportCount, status: reportCount >= REPORT_HIDE_THRESHOLD ? ("hidden" as const) : r.status };
  }));
}

/** 管理後台專用：讀全部狀態的評價（含 hidden/removed）。
 * firestore.rules 只允許管理員這樣讀；非管理員呼叫會被拒絕，回傳空陣列。 */
export async function loadAllReviewsForAdmin(): Promise<Review[]> {
  await ensureCourseAliases();
  if (!firebaseEnabled) return read<Review[]>(LS.reviews, SAMPLE_REVIEWS).map((r) => ({ ...r, courseId: resolveCourseId(r.courseId) ?? r.courseId }));
  const { collection, getDocs, query, orderBy, limit } = await import("firebase/firestore");
  try {
    const snap = await getDocs(query(collection(getDb()!, "reviews"), orderBy("createdAt", "desc"), limit(5000)));
    const texts = new Map((await loadReviewTextsCached().catch(() => [])).map((t) => [t.id, t]));
    return snap.docs.map((d) => { const r = { ...(d.data() as Review), id: d.id };
      return mergeReviewText({ ...r, courseId: resolveCourseId(r.courseId) ?? r.courseId }, texts); });
  } catch { return []; }
}
