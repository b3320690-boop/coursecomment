/**
 * 草稿暫存：只存在這台裝置的瀏覽器 localStorage，不上傳 Firestore。
 * 目的：手動匯入與填寫評論時，網頁刷新或離開再回來，資料不遺失。
 * 寫入失敗（容量不足／隱私模式）一律吞掉，不讓頁面壞掉；
 * 舊格式或損壞的草稿解析失敗就丟棄。
 * 本模組不直接相依 React，可注入 storage 以 node 測試。
 */

export const DRAFT_VERSION = 1;

export const MANUAL_IMPORT_DRAFT_KEY = "hktt:draft:manual-import:v1";
export const POST_NEW_DRAFT_KEY = "hktt:draft:post:new:v1";
/** 編輯既有評價的草稿以評價 id 分開存，不會和新增草稿互相覆蓋。 */
export const postEditDraftKey = (reviewId: string) =>
  `hktt:draft:post:edit:${reviewId}:v1`;

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface StoredDraft<T> {
  savedAt: number;
  data: T;
}

function defaultStorage(): DraftStorage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** 儲存草稿；成功回傳儲存時間，失敗（容量/隱私模式）回傳 null，不丟例外。 */
export function saveDraft<T>(
  key: string,
  data: T,
  storage: DraftStorage | null = defaultStorage(),
  now: number = Date.now()
): number | null {
  if (!storage) return null;
  try {
    storage.setItem(key, JSON.stringify({ v: DRAFT_VERSION, savedAt: now, data }));
    return now;
  } catch {
    return null;
  }
}

/** 讀取草稿；不存在、版本不符或格式損壞時丟棄並回傳 null。 */
export function loadDraft<T>(
  key: string,
  storage: DraftStorage | null = defaultStorage()
): StoredDraft<T> | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { v?: unknown; savedAt?: unknown; data?: unknown };
    if (
      parsed.v !== DRAFT_VERSION ||
      typeof parsed.savedAt !== "number" ||
      !Number.isFinite(parsed.savedAt) ||
      parsed.data == null ||
      typeof parsed.data !== "object"
    ) {
      throw new Error("invalid draft");
    }
    return { savedAt: parsed.savedAt, data: parsed.data as T };
  } catch {
    clearDraft(key, storage);
    return null;
  }
}

export function clearDraft(
  key: string,
  storage: DraftStorage | null = defaultStorage()
): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    /* 忽略：清不掉也不影響使用 */
  }
}

/** 草稿時間顯示（Asia/Taipei 本地時間，給使用者核對用）。 */
export function formatDraftTime(savedAt: number): string {
  try {
    return new Date(savedAt).toLocaleString("zh-TW", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return "";
  }
}
