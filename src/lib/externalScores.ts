"use client";
import type { ExternalScore, ExternalScoreStatus } from "./types";
import { getDb, firebaseEnabled } from "./firebase";
import { externalScoreKey } from "./manualImport";
import { ensureCourseAliases, resolveCourseId, courseIdVariants } from "./catalogAliases";

/**
 * 外部參考分數資料層（管理員手動匯入）。
 * 只存課程對應、甜/涼/料/推、學期、來源連結與標籤、狀態；
 * 絕不存文章全文或作者身分。與站內評價合併計算平均與排行榜。
 * Firestore: externalScores 集合；未設定 Firebase 時用 localStorage 示範。
 */
const LS_KEY = "hkt-external-scores-v1";
/** 讀取上限：active 已逾 600 筆，舊上限 500 會截斷排行榜/平均；
 * Firestore 以實際回傳文件數計讀取，拉高上限不增加現有讀取量，
 * 只是預留成長空間（接近上限時再改分頁或聚合快照）。 */
const READ_LIMIT = 5000;

function readLocal(): ExternalScore[] {
  try {
    const v = localStorage.getItem(LS_KEY);
    return v ? (JSON.parse(v) as ExternalScore[]) : [];
  } catch { return []; }
}
function writeLocal(list: ExternalScore[]) {
  localStorage.setItem(LS_KEY, JSON.stringify(list));
}

/** 後台清單：全部（含 hidden/pending），新到舊。 */
export async function loadExternalScores(): Promise<ExternalScore[]> {
  await ensureCourseAliases();
  const norm = (list: ExternalScore[]) => list.map((s) => ({ ...s, courseId: resolveCourseId(s.courseId) }));
  if (!firebaseEnabled) return norm(readLocal()).sort((a, b) => b.createdAt - a.createdAt);
  const { collection, getDocs, query, orderBy, limit } = await import("firebase/firestore");
  const snap = await getDocs(
    query(collection(getDb()!, "externalScores"), orderBy("createdAt", "desc"), limit(READ_LIMIT))
  );
  return norm(snap.docs.map((d) => ({ ...(d.data() as ExternalScore), id: d.id })));
}

/** 前台：讀全部 active 外部參考分數，與站內評價合併計算平均與排行榜。
 * courseId 已解析為合併後 id。 */
export async function loadActiveExternalScores(): Promise<ExternalScore[]> {
  await ensureCourseAliases();
  const norm = (list: ExternalScore[]) =>
    list.filter((s) => s.status === "active" && s.courseId)
      .map((s) => ({ ...s, courseId: resolveCourseId(s.courseId) }));
  if (!firebaseEnabled) return norm(readLocal());
  const { collection, getDocs, query, where, orderBy, limit } = await import("firebase/firestore");
  const snap = await getDocs(query(
    collection(getDb()!, "externalScores"),
    where("status", "==", "active"),
    orderBy("createdAt", "desc"),
    limit(READ_LIMIT)
  ));
  return norm(snap.docs.map((d) => ({ ...(d.data() as ExternalScore), id: d.id })));
}

/** 課程頁：只讀該課程 active 的外部參考分數。 */
export async function loadExternalScoresForCourse(courseId: string): Promise<ExternalScore[]> {
  await ensureCourseAliases();
  // 合併前存的外部參考分數可能用舊班別 id，canonical 與所有舊 id 一起查
  const variants = courseIdVariants(courseId);
  if (!firebaseEnabled) {
    return readLocal().filter((s) => s.courseId != null && variants.includes(s.courseId) && s.status === "active");
  }
  const { collection, getDocs, query, where } = await import("firebase/firestore");
  const db = getDb()!;
  const out: ExternalScore[] = [];
  for (let i = 0; i < variants.length; i += 10) {
    const snap = await getDocs(query(
      collection(db, "externalScores"),
      where("courseId", "in", variants.slice(i, i + 10)),
      where("status", "==", "active")
    ));
    out.push(...snap.docs.map((d) => ({ ...(d.data() as ExternalScore), id: d.id })));
  }
  return out;
}

export interface SaveExternalResult {
  saved: ExternalScore[];
  duplicates: ExternalScore[];
  /** 逐筆寫入失敗（不整批連坐），含課名與錯誤代碼供後台顯示。 */
  failed: { courseName: string; error: string }[];
}

/**
 * 批次儲存匯入結果；同一來源連結+課程已存在時列為重複並跳過（不覆寫），
 * 由後台顯示警告，管理員可先刪除舊筆再重新匯入。
 */
export async function saveExternalScores(
  items: Omit<ExternalScore, "id" | "createdAt" | "updatedAt">[],
  existing: ExternalScore[]
): Promise<SaveExternalResult> {
  const seen = new Set(existing.map(externalScoreKey));
  const saved: ExternalScore[] = [];
  const duplicates: ExternalScore[] = [];
  const now = Date.now();
  for (const item of items) {
    const key = externalScoreKey(item);
    if (seen.has(key)) { duplicates.push({ ...item, id: "", createdAt: now, updatedAt: now }); continue; }
    seen.add(key);
    saved.push({ ...item, id: crypto.randomUUID(), createdAt: now, updatedAt: now });
  }
  if (saved.length === 0) return { saved, duplicates, failed: [] };

  if (!firebaseEnabled) {
    writeLocal([...saved, ...readLocal()]);
    invalidateRemote();
    return { saved, duplicates, failed: [] };
  }
  // 逐筆寫入：一筆不合規（例如分數超出 rules 範圍）只失敗該筆，
  // 不用 batch 整批連坐，後台能指出是哪一門課出問題。
  const { doc, setDoc } = await import("firebase/firestore");
  const db = getDb()!;
  const ok: ExternalScore[] = [];
  const failed: SaveExternalResult["failed"] = [];
  for (const s of saved) {
    try {
      await setDoc(doc(db, "externalScores", s.id), s);
      ok.push(s);
    } catch (e) {
      failed.push({
        courseName: s.courseName,
        error: (e as { code?: string })?.code ?? (e instanceof Error ? e.message : String(e)),
      });
    }
  }
  invalidateRemote();
  return { saved: ok, duplicates, failed };
}

/** 寫入後通知 store 清快取，前台平均/排行榜下次進頁面即時反映。 */
function invalidateRemote() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("hkt:invalidate-remote"));
}

/**
 * 編輯已匯入紀錄（補對應課程、改分數/學期/來源/狀態等）。
 * patch 中 undefined 的欄位代表清除（Firestore 用 deleteField，本機移除 key）。
 */
export async function updateExternalScore(
  id: string,
  patch: Partial<Omit<ExternalScore, "id" | "createdAt" | "createdBy">>,
  all: ExternalScore[]
): Promise<void> {
  const updatedAt = Date.now();
  if (!firebaseEnabled) {
    writeLocal(all.map((s) => {
      if (s.id !== id) return s;
      const next: Record<string, unknown> = { ...s, ...patch, updatedAt };
      for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
      return next as unknown as ExternalScore;
    }));
    invalidateRemote();
    return;
  }
  const { doc, updateDoc, deleteField } = await import("firebase/firestore");
  const data: Record<string, unknown> = { updatedAt };
  for (const [k, v] of Object.entries(patch)) data[k] = v === undefined ? deleteField() : v;
  await updateDoc(doc(getDb()!, "externalScores", id), data);
  invalidateRemote();
}

/** 隱藏/恢復/標記待對應（原作者要求移除時先隱藏，再決定刪除）。 */
export async function setExternalScoreStatus(
  id: string, status: ExternalScoreStatus, all: ExternalScore[]
): Promise<void> {
  if (!firebaseEnabled) {
    writeLocal(all.map((s) => (s.id === id ? { ...s, status, updatedAt: Date.now() } : s)));
    invalidateRemote();
    return;
  }
  const { doc, updateDoc } = await import("firebase/firestore");
  await updateDoc(doc(getDb()!, "externalScores", id), { status, updatedAt: Date.now() });
  invalidateRemote();
}

export async function deleteExternalScore(id: string, all: ExternalScore[]): Promise<void> {
  if (!firebaseEnabled) {
    writeLocal(all.filter((s) => s.id !== id));
    invalidateRemote();
    return;
  }
  const { doc, deleteDoc } = await import("firebase/firestore");
  await deleteDoc(doc(getDb()!, "externalScores", id));
  invalidateRemote();
}
