"use client";
import type { PrivateNote } from "./types";
import { getDb, firebaseEnabled } from "./firebase";
import { externalScoreKey, contentFingerprint } from "./manualImport";
import { ensureCourseAliases, resolveCourseId } from "./catalogAliases";

/**
 * 管理員私人評價整理資料層。
 * Firestore: privateNotes 集合，rules 限定管理員（super/content）讀寫；
 * 前台不讀取這個集合，一般使用者完全看不到。
 * 未設定 Firebase 時用 localStorage 示範。
 */
const LS_KEY = "hkt-private-notes-v1";

function readLocal(): PrivateNote[] {
  try {
    const v = localStorage.getItem(LS_KEY);
    return v ? (JSON.parse(v) as PrivateNote[]) : [];
  } catch { return []; }
}
function writeLocal(list: PrivateNote[]) {
  localStorage.setItem(LS_KEY, JSON.stringify(list));
}

/** 後台清單：全部私人筆記，新到舊。 */
export async function loadPrivateNotes(): Promise<PrivateNote[]> {
  await ensureCourseAliases();
  const norm = (list: PrivateNote[]) => list.map((n) => ({ ...n, courseId: resolveCourseId(n.courseId) }));
  if (!firebaseEnabled) return norm(readLocal()).sort((a, b) => b.createdAt - a.createdAt);
  const { collection, getDocs, query, orderBy, limit } = await import("firebase/firestore");
  const snap = await getDocs(
    query(collection(getDb()!, "privateNotes"), orderBy("createdAt", "desc"), limit(1000))
  );
  return norm(snap.docs.map((d) => ({ ...(d.data() as PrivateNote), id: d.id })));
}

export interface SaveNotesResult {
  saved: PrivateNote[];
  duplicates: PrivateNote[];
  /** 逐筆寫入失敗（不整批連坐），含課名與錯誤代碼供後台顯示。 */
  failed: { courseName: string; error: string }[];
}

/**
 * 批次儲存匯入的評價內文；同一來源連結+課程已存在時跳過（不同文章同課程兩筆都保留）。
 * 沒有來源連結時以內容指紋（內文+分數）去重，手動新增不走這裡。
 */
export async function savePrivateNotes(
  items: Omit<PrivateNote, "id" | "createdAt" | "updatedAt">[],
  existing: PrivateNote[]
): Promise<SaveNotesResult> {
  // 同來源連結+同課程才算重複；無連結用內容指紋（舊筆記無指紋時以內文即時計算）
  const keyOf = (n: PrivateNote | Omit<PrivateNote, "id" | "createdAt" | "updatedAt">) =>
    externalScoreKey({ ...n, fingerprint: n.fingerprint ?? contentFingerprint(n) });
  const seen = new Set(existing.map(keyOf));
  const saved: PrivateNote[] = [];
  const duplicates: PrivateNote[] = [];
  const now = Date.now();
  for (const item of items) {
    if (!item.text.trim()) continue;
    const key = keyOf(item);
    if (seen.has(key)) { duplicates.push({ ...item, id: "", createdAt: now, updatedAt: now }); continue; }
    seen.add(key);
    saved.push({ ...item, id: crypto.randomUUID(), createdAt: now, updatedAt: now });
  }
  if (saved.length === 0) return { saved, duplicates, failed: [] };

  if (!firebaseEnabled) {
    writeLocal([...saved, ...readLocal()]);
    return { saved, duplicates, failed: [] };
  }
  // 逐筆寫入：一筆不合規只失敗該筆，不用 batch 整批連坐。
  const { doc, setDoc } = await import("firebase/firestore");
  const db = getDb()!;
  const ok: PrivateNote[] = [];
  const failed: SaveNotesResult["failed"] = [];
  for (const n of saved) {
    try {
      await setDoc(doc(db, "privateNotes", n.id), n);
      ok.push(n);
    } catch (e) {
      failed.push({
        courseName: n.courseName,
        error: (e as { code?: string })?.code ?? (e instanceof Error ? e.message : String(e)),
      });
    }
  }
  return { saved: ok, duplicates, failed };
}

/** 手動新增一筆（不去重）。 */
export async function addPrivateNote(
  item: Omit<PrivateNote, "id" | "createdAt" | "updatedAt">
): Promise<PrivateNote> {
  const now = Date.now();
  const note: PrivateNote = { ...item, id: crypto.randomUUID(), createdAt: now, updatedAt: now };
  if (!firebaseEnabled) {
    writeLocal([note, ...readLocal()]);
    return note;
  }
  const { doc, setDoc } = await import("firebase/firestore");
  await setDoc(doc(getDb()!, "privateNotes", note.id), note);
  return note;
}

export async function updatePrivateNote(
  id: string,
  patch: Partial<Omit<PrivateNote, "id" | "createdAt">>,
  all: PrivateNote[]
): Promise<void> {
  const updatedAt = Date.now();
  if (!firebaseEnabled) {
    writeLocal(all.map((n) => {
      if (n.id !== id) return n;
      const next: Record<string, unknown> = { ...n, ...patch, updatedAt };
      for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
      return next as unknown as PrivateNote;
    }));
    return;
  }
  const { doc, updateDoc, deleteField } = await import("firebase/firestore");
  const data: Record<string, unknown> = { updatedAt };
  for (const [k, v] of Object.entries(patch)) data[k] = v === undefined ? deleteField() : v;
  await updateDoc(doc(getDb()!, "privateNotes", id), data);
}

export async function deletePrivateNote(id: string, all: PrivateNote[]): Promise<void> {
  if (!firebaseEnabled) {
    writeLocal(all.filter((n) => n.id !== id));
    return;
  }
  const { doc, deleteDoc } = await import("firebase/firestore");
  await deleteDoc(doc(getDb()!, "privateNotes", id));
}
