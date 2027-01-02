"use client";
import type { PrivateNote } from "./types";
import { getDb, firebaseEnabled } from "./firebase";
import { externalScoreKey, contentFingerprint } from "./manualImport";
import { ensureCourseAliases, resolveCourseId, courseIdVariants } from "./catalogAliases";

/**
 * 私人評價整理資料層。
 * Firestore: privateNotes 集合，rules 限定管理員（super/content）寫入；
 * 讀取為管理員或已兌換邀請碼的朋友（課程頁「課程評論」，見 lib/invite.ts），
 * 無權限者讀不到（403），搜尋/首頁/老師頁不讀取此集合。
 * 未設定 Firebase 時用 localStorage 示範。
 */
const LS_KEY = "hkt-private-notes-v1";
/** 讀取上限：心得已逾 1,100 筆，舊上限 1,000 會截斷邀請/後台清單與匯入去重；
 * 以實際回傳文件數計讀取，拉高上限不增加現有讀取量。 */
const READ_LIMIT = 5000;

function readLocal(): PrivateNote[] {
  try {
    const v = localStorage.getItem(LS_KEY);
    return v ? (JSON.parse(v) as PrivateNote[]) : [];
  } catch { return []; }
}
function writeLocal(list: PrivateNote[]) {
  localStorage.setItem(LS_KEY, JSON.stringify(list));
}

/**
 * 私人筆記清單，新到舊。
 * scope="admin"：全部（含 adminOnly 僅自己看）；管理員讀取時順手把舊文件
 * 缺的 adminOnly 補成 false，讓邀請成員的 where 查詢查得到。
 * scope="invite"：只查 adminOnly==false，rules 也擋 adminOnly，雙重保險。
 */
export async function loadPrivateNotes(scope: "admin" | "invite" = "admin"): Promise<PrivateNote[]> {
  await ensureCourseAliases();
  const norm = (list: PrivateNote[]) => list.map((n) => ({ ...n, courseId: resolveCourseId(n.courseId) }));
  if (!firebaseEnabled) {
    const local = scope === "invite" ? readLocal().filter((n) => n.adminOnly !== true) : readLocal();
    return norm(local).sort((a, b) => b.createdAt - a.createdAt);
  }
  const { collection, getDocs, query, orderBy, limit, where, doc, updateDoc } =
    await import("firebase/firestore");
  const db = getDb()!;
  if (scope === "invite") {
    const snap = await getDocs(query(
      collection(db, "privateNotes"), where("adminOnly", "==", false), limit(READ_LIMIT)
    ));
    return norm(snap.docs.map((d) => ({ ...(d.data() as PrivateNote), id: d.id })))
      .sort((a, b) => b.createdAt - a.createdAt);
  }
  const snap = await getDocs(
    query(collection(db, "privateNotes"), orderBy("createdAt", "desc"), limit(READ_LIMIT))
  );
  const list = snap.docs.map((d) => ({ ...(d.data() as PrivateNote), id: d.id }));
  const missing = list.filter((n) => n.adminOnly === undefined);
  if (missing.length) {
    // 背景補欄位（不擋讀取）；補完邀請成員才查得到這些舊心得
    void Promise.allSettled(missing.map((n) =>
      updateDoc(doc(db, "privateNotes", n.id), { adminOnly: false })));
    for (const n of missing) n.adminOnly = false;
  }
  return norm(list);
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
    saved.push({ ...item, adminOnly: item.adminOnly === true, id: crypto.randomUUID(), createdAt: now, updatedAt: now });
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
  const note: PrivateNote = { ...item, adminOnly: item.adminOnly === true, id: crypto.randomUUID(), createdAt: now, updatedAt: now };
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

/**
 * 課程頁「課程評論」：讀單一課程的評價內文。
 * 權限由 firestore.rules 把關（管理員或已兌換邀請碼且碼仍有效）；
 * 無權限時 getDocs 丟 permission-denied，呼叫端顯示邀請碼入口。
 * 不用 orderBy 避免複合索引，前端排序即可。
 */
export async function loadPrivateNotesForCourse(
  courseId: string, scope: "admin" | "invite" = "admin"
): Promise<PrivateNote[]> {
  await ensureCourseAliases();
  const variants = courseIdVariants(courseId);
  if (!firebaseEnabled) {
    return readLocal()
      .filter((n) => n.courseId != null && variants.includes(n.courseId)
        && (scope === "admin" || n.adminOnly !== true))
      .sort((a, b) => b.createdAt - a.createdAt);
  }
  const { collection, getDocs, query, where } = await import("firebase/firestore");
  const db = getDb()!;
  const out: PrivateNote[] = [];
  for (let i = 0; i < variants.length; i += 10) {
    const snap = await getDocs(scope === "invite"
      ? query(collection(db, "privateNotes"),
          where("courseId", "in", variants.slice(i, i + 10)),
          where("adminOnly", "==", false))
      : query(collection(db, "privateNotes"),
          where("courseId", "in", variants.slice(i, i + 10))));
    out.push(...snap.docs.map((d) => ({ ...(d.data() as PrivateNote), id: d.id })));
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * 前台合併顯示用：有權限（管理員/邀請成員）時一次讀全部評論內文，
 * 首頁/搜尋/課程頁共用同一份快取，不重複讀 Firestore。
 * 無權限時 loadPrivateNotes 會被 rules 拒（permission-denied），不快取失敗。
 */
let notesCache: Promise<PrivateNote[]> | null = null;
let notesCacheScope: "admin" | "invite" | null = null;
export function loadPrivateNotesCached(scope: "admin" | "invite"): Promise<PrivateNote[]> {
  if (!notesCache || notesCacheScope !== scope) {
    notesCacheScope = scope;
    notesCache = loadPrivateNotes(scope).catch((e) => {
      notesCache = null; notesCacheScope = null; throw e;
    });
  }
  return notesCache;
}
export function clearPrivateNotesCache(): void { notesCache = null; notesCacheScope = null; }
