"use client";
import { useCallback, useEffect, useState } from "react";
import type { Course, ExternalScore, Review } from "./types";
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
}

export function useAppData(): AppData {
  const [courses, setCourses] = useState<Course[]>(SAMPLE_COURSES);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [likes, setLikes] = useState<Set<string>>(new Set());
  const [favs, setFavs] = useState<Set<string>>(new Set());
  const [reports, setReports] = useState<Set<string>>(new Set());
  const [device, setDevice] = useState("");
  const [loading, setLoading] = useState(true);
  const [catalogSource, setCatalogSource] = useState<"api" | "sample">("sample");
  const [aliases, setAliases] = useState<CourseAliases>({});
  const [externalScores, setExternalScores] = useState<ExternalScore[]>([]);
  const [externalByCourse, setExternalByCourse] = useState<Map<string, ExternalScore[]>>(new Map());
  const [externalError, setExternalError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    (async () => {
      setDevice(deviceId());
      setLikes(new Set(read<string[]>(LS.likes, [])));
      setReports(new Set(read<string[]>(LS.reports, [])));
      // 課程目錄：靜態 JSON（CDN 快取），不耗 Firestore 讀取
      try {
        // no-cache：每次向伺服器確認版本（ETag 未變回 304），部署新目錄後重新整理就拿到新的
        const res = await fetch("/data/catalog.json", { cache: "no-cache" });
        if (res.ok) {
          const data = (await res.json()) as { courses?: Course[]; aliases?: CourseAliases };
          setCourseAliases(data.aliases);
          setAliases(data.aliases ?? {});
          if (data.courses?.length) { setCourses(data.courses); setCatalogSource("api"); }
        }
      } catch { /* 使用範例目錄 */ }
      // 收藏若存的是合併前的舊 courseId，解析成合併後 id 並寫回裝置
      const rawFavs = read<string[]>(LS.favs, []);
      const resolvedFavs = [...new Set(rawFavs.map((id) => resolveCourseId(id) ?? id))];
      if (resolvedFavs.join() !== rawFavs.join()) write(LS.favs, resolvedFavs);
      setFavs(new Set(resolvedFavs));
      // 免費版：首頁/排行榜/平均分一律由前端用 reviews 即時計算，
      // 不依賴 Cloud Function 重建的快照（Spark 無 Functions）。
      if (firebaseEnabled) {
        const { collection, getDocs, query, where, orderBy, limit } = await import("firebase/firestore");
        const db = getDb()!;
        // 公開讀取只查 published（rules 也只開放 published 給一般使用者）；
        // 管理後台另外用 loadAllReviewsForAdmin 讀全部狀態。
        const snap = await getDocs(query(
          collection(db, "reviews"),
          where("status", "==", "published"),
          orderBy("createdAt", "desc"),
          limit(500),
        ));
        setReviews(snap.docs.map((d) => { const r = { ...(d.data() as Review), id: d.id }; return { ...r, courseId: resolveCourseId(r.courseId) ?? r.courseId }; }));
      } else {
        setReviews(read<Review[]>(LS.reviews, SAMPLE_REVIEWS).map((r) => ({ ...r, courseId: resolveCourseId(r.courseId) ?? r.courseId })));
      }
      // 外部參考分數：與站內評價合併計算平均與排行榜；讀取失敗不擋主畫面
      try {
        const ext = await loadActiveExternalScores();
        const grouped = new Map<string, ExternalScore[]>();
        for (const s of ext) {
          if (!s.courseId) continue;
          grouped.set(s.courseId, [...(grouped.get(s.courseId) ?? []), s]);
        }
        setExternalScores(ext);
        setExternalByCourse(grouped);
        setExternalError(null);
      } catch (e) {
        // 不靜默空白：console 留紀錄，首頁顯示可見提示
        console.error("外部參考分數載入失敗", e);
        setExternalError("外部參考分數暫時載入失敗，請重新整理再試。");
      }
      setLoading(false);
    })();
  }, [tick]);

  return { courses, reviews, likes, favs, reports, device, loading, catalogSource, aliases, externalScores, externalByCourse, externalError, resolveCourseId, refresh: useCallback(() => setTick((t) => t + 1), []) };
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
    const { doc, setDoc } = await import("firebase/firestore");
    await setDoc(doc(getDb()!, "reviews", review.id), stripUndefined(review));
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
    const snap = await getDocs(query(collection(getDb()!, "reviews"), orderBy("createdAt", "desc"), limit(500)));
    return snap.docs.map((d) => { const r = { ...(d.data() as Review), id: d.id }; return { ...r, courseId: resolveCourseId(r.courseId) ?? r.courseId }; });
  } catch { return []; }
}
