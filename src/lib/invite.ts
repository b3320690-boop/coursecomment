"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { getDb, getFirebaseAuth, firebaseEnabled } from "./firebase";
import { useAuthState } from "./auth";
import { loadAdminProfile } from "./account";
import type { InviteCode, InviteMember } from "./types";
import { clearPrivateNotesCache } from "./privateNotes";
import { clearReviewTextsCache } from "./reviewTexts";

/**
 * 邀請碼（朋友限定看課程評論 privateNotes 內文）。
 *
 * 安全模型（Spark 免費版、無 Cloud Functions）：
 * - inviteCodes/{code} 只有管理員（super/content）可讀寫，兌換者讀不到、
 *   列舉不了碼文件；兌換時本人寫 inviteMembers/{uid} {code, redeemedAt}，
 *   firestore.rules 用 get() 驗證碼存在、active、未過期才允許寫入。
 * - privateNotes 讀取：管理員 OR 成員文件存在且其碼仍 active 未過期
 *   （rules 每次讀取都驗證，停用/過期/撤銷即刻失效）；寫入仍只管理員。
 * - 兌換身分用 Firebase Anonymous Auth（需擁有者在 Console 啟用匿名登入）；
 *   管理員 email 登入優先、直接有權限，不會被匿名登入踢掉——已登入者
 *   （含管理員）兌換時直接用現有 uid 寫成員文件，不切換帳號。
 * - 碼記在裝置 localStorage，session 遺失時自動重新兌換，免重輸；
 *   清除權限會刪成員文件、清掉記住的碼並登出匿名帳號。
 * 未設定 Firebase 時用 localStorage 示範（碼與成員都存本機，僅供預覽）。
 */
const LS_CODES = "hkt-invite-codes-v1";
const LS_MEMBER = "hkt-invite-member-v1";
const LS_REMEMBERED = "hkt-invite-code";

export function normalizeInviteCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "");
}

/** 隨機易讀碼：避開易混淆字元（0/O、1/I/L），如 HKTT-7K2M-9QX4。 */
export function generateInviteCode(): string {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const pick = (n: number) =>
    Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => chars[b % chars.length]).join("");
  return `HKTT-${pick(4)}-${pick(4)}`;
}

function readLocalCodes(): InviteCode[] {
  try { return JSON.parse(localStorage.getItem(LS_CODES) ?? "[]") as InviteCode[]; } catch { return []; }
}
function writeLocalCodes(list: InviteCode[]) {
  localStorage.setItem(LS_CODES, JSON.stringify(list));
}

export type InviteStatus = "loading" | "none" | "member" | "admin";

export interface InviteAccess {
  status: InviteStatus;
  /** 已兌換的碼（member 時） */
  code: string | null;
  /** 兌換/自動兌換的錯誤訊息（清楚提示，不白畫面） */
  error: string | null;
  redeem: (raw: string) => Promise<boolean>;
  clearAccess: () => Promise<void>;
}

/** 兌換核心：確保有身分（已登入用現有 uid；未登入才匿名登入）後寫成員文件。 */
async function redeemWithCode(code: string): Promise<void> {
  if (!firebaseEnabled) {
    const found = readLocalCodes().find((c) => c.code === code);
    if (!found || !found.active || (found.expiresAt != null && found.expiresAt <= Date.now())) {
      throw new Error("邀請碼無效、已停用或已過期，請確認後再試。");
    }
    localStorage.setItem(LS_MEMBER, JSON.stringify({ uid: "demo", code, redeemedAt: Date.now() }));
    return;
  }
  const auth = getFirebaseAuth()!;
  let user = auth.currentUser;
  if (!user) {
    const { signInAnonymously } = await import("firebase/auth");
    try {
      user = (await signInAnonymously(auth)).user;
    } catch (e) {
      const errCode = (e as { code?: string })?.code ?? "";
      if (errCode === "auth/operation-not-allowed" || errCode === "auth/admin-restricted-operation") {
        throw new Error("邀請功能尚未啟用：管理員需先在 Firebase Console 的 Authentication → 登入方式 啟用「匿名」登入。");
      }
      if (errCode === "auth/network-request-failed") throw new Error("連線失敗，請檢查網路後再試。");
      throw new Error("兌換失敗，請稍後再試。");
    }
  }
  const { doc, setDoc } = await import("firebase/firestore");
  try {
    await setDoc(doc(getDb()!, "inviteMembers", user.uid), { code, redeemedAt: Date.now() });
  } catch (e) {
    const errCode = (e as { code?: string })?.code ?? "";
    if (errCode === "permission-denied") {
      throw new Error("邀請碼無效、已停用或已過期，請確認後再試。");
    }
    throw new Error("兌換失敗，請稍後再試。");
  }
}

/**
 * 邀請權限 hook：判斷目前身分（管理員 / 已兌換成員 / 無權限），
 * 處理 ?invite=CODE 連結自動兌換與記住的碼自動重新兌換。
 */
export function useInviteAccess(): InviteAccess {
  const auth = useAuthState();
  const [status, setStatus] = useState<InviteStatus>("loading");
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const autoTried = useRef(false);

  const redeem = useCallback(async (raw: string): Promise<boolean> => {
    const normalized = normalizeInviteCode(raw);
    if (!normalized) { setError("請輸入邀請碼。"); return false; }
    setError(null);
    try {
      await redeemWithCode(normalized);
      localStorage.setItem(LS_REMEMBERED, normalized);
      setCode(normalized);
      setStatus((s) => (s === "admin" ? "admin" : "member"));
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "兌換失敗，請稍後再試。");
      return false;
    }
  }, []);

  const clearAccess = useCallback(async () => {
    localStorage.removeItem(LS_REMEMBERED);
    clearPrivateNotesCache();
    clearReviewTextsCache();
    setCode(null);
    if (!firebaseEnabled) {
      localStorage.removeItem(LS_MEMBER);
      setStatus("none");
      return;
    }
    const authInst = getFirebaseAuth();
    const user = authInst?.currentUser;
    if (user) {
      try {
        const { doc, deleteDoc } = await import("firebase/firestore");
        await deleteDoc(doc(getDb()!, "inviteMembers", user.uid));
      } catch { /* 成員文件不存在或已被撤銷，忽略 */ }
      // 只登出匿名帳號；管理員 email 登入不動（清除邀請權限不踢管理員）
      if (user.isAnonymous) {
        const { signOut } = await import("firebase/auth");
        await signOut(authInst!).catch(() => {});
      }
    }
    setStatus((s) => (s === "admin" ? "admin" : "none"));
  }, []);

  // 身分判斷：管理員優先；其次成員文件；都沒有則 none。
  useEffect(() => {
    if (auth.loading) return;
    let cancelled = false;
    (async () => {
      if (!firebaseEnabled) {
        try {
          const m = JSON.parse(localStorage.getItem(LS_MEMBER) ?? "null") as InviteMember | null;
          if (!cancelled) { setStatus(m ? "member" : "none"); setCode(m?.code ?? null); }
        } catch { if (!cancelled) setStatus("none"); }
        return;
      }
      const user = auth.user;
      if (!user) { if (!cancelled) { setStatus("none"); setCode(null); } return; }
      if (!user.isAnonymous) {
        const admin = await loadAdminProfile(user.uid);
        if (cancelled) return;
        if (admin) { setStatus("admin"); return; }
      }
      try {
        const { doc, getDoc } = await import("firebase/firestore");
        const snap = await getDoc(doc(getDb()!, "inviteMembers", user.uid));
        if (cancelled) return;
        if (snap.exists()) {
          setStatus("member");
          setCode((snap.data() as InviteMember).code ?? null);
        } else {
          setStatus("none");
          setCode(null);
        }
      } catch {
        if (!cancelled) setStatus("none");
      }
    })();
    return () => { cancelled = true; };
  }, [auth.loading, auth.user]);

  // ?invite=CODE 自動兌換；或記住的碼在 session 遺失（未登入）時自動重新兌換。
  useEffect(() => {
    if (auth.loading || autoTried.current) return;
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get("invite");
    if (fromUrl) {
      autoTried.current = true;
      params.delete("invite");
      const qs = params.toString();
      window.history.replaceState(null, "", window.location.pathname + (qs ? `?${qs}` : ""));
      void redeem(fromUrl);
      return;
    }
    if (!auth.user) {
      const remembered = localStorage.getItem(LS_REMEMBERED);
      if (remembered) {
        autoTried.current = true;
        // 靜默重新兌換；失敗（碼已停用等）清掉記住的碼，回到無權限入口
        redeemWithCode(remembered)
          .then(() => { setCode(remembered); setStatus("member"); })
          .catch(() => localStorage.removeItem(LS_REMEMBERED));
      }
    }
  }, [auth.loading, auth.user, redeem]);

  return { status, code, error, redeem, clearAccess };
}

/* ---------- 管理員：邀請碼與成員管理 ---------- */

export async function loadInviteCodes(): Promise<InviteCode[]> {
  if (!firebaseEnabled) return readLocalCodes().sort((a, b) => b.createdAt - a.createdAt);
  const { collection, getDocs } = await import("firebase/firestore");
  const snap = await getDocs(collection(getDb()!, "inviteCodes"));
  return snap.docs
    .map((d) => ({ ...(d.data() as Omit<InviteCode, "code">), code: d.id }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function createInviteCode(input: {
  code?: string; note: string; expiresAt: number | null; createdBy: string;
}): Promise<InviteCode> {
  const code = normalizeInviteCode(input.code ?? "") || generateInviteCode();
  if (!/^[A-Z0-9][A-Z0-9-]{3,31}$/.test(code)) {
    throw new Error("邀請碼只能用英文大寫、數字與連字號，長度 4–32。");
  }
  const now = Date.now();
  const entry: InviteCode = {
    code, note: input.note.trim(), active: true,
    expiresAt: input.expiresAt, createdBy: input.createdBy,
    createdAt: now, updatedAt: now,
  };
  if (!firebaseEnabled) {
    const list = readLocalCodes();
    if (list.some((c) => c.code === code)) throw new Error("這個邀請碼已存在，換一個。");
    writeLocalCodes([entry, ...list]);
    return entry;
  }
  const { doc, getDoc, setDoc } = await import("firebase/firestore");
  const ref = doc(getDb()!, "inviteCodes", code);
  if ((await getDoc(ref)).exists()) throw new Error("這個邀請碼已存在，換一個。");
  const { code: _omit, ...data } = entry;
  await setDoc(ref, data);
  return entry;
}

export async function updateInviteCode(
  code: string, patch: Partial<Pick<InviteCode, "note" | "active" | "expiresAt">>
): Promise<void> {
  const updatedAt = Date.now();
  if (!firebaseEnabled) {
    writeLocalCodes(readLocalCodes().map((c) => (c.code === code ? { ...c, ...patch, updatedAt } : c)));
    return;
  }
  const { doc, updateDoc } = await import("firebase/firestore");
  await updateDoc(doc(getDb()!, "inviteCodes", code), { ...patch, updatedAt });
}

export async function deleteInviteCode(code: string): Promise<void> {
  if (!firebaseEnabled) {
    writeLocalCodes(readLocalCodes().filter((c) => c.code !== code));
    return;
  }
  const { doc, deleteDoc } = await import("firebase/firestore");
  await deleteDoc(doc(getDb()!, "inviteCodes", code));
}

export async function loadInviteMembers(): Promise<InviteMember[]> {
  if (!firebaseEnabled) {
    try {
      const m = JSON.parse(localStorage.getItem(LS_MEMBER) ?? "null") as InviteMember | null;
      return m ? [m] : [];
    } catch { return []; }
  }
  const { collection, getDocs } = await import("firebase/firestore");
  const snap = await getDocs(collection(getDb()!, "inviteMembers"));
  return snap.docs
    .map((d) => ({ ...(d.data() as Omit<InviteMember, "uid">), uid: d.id }))
    .sort((a, b) => b.redeemedAt - a.redeemedAt);
}

/** 撤銷成員：刪成員文件，對方立刻讀不到評論（rules 每次讀取都驗證）。 */
export async function revokeInviteMember(uid: string): Promise<void> {
  if (!firebaseEnabled) { localStorage.removeItem(LS_MEMBER); return; }
  const { doc, deleteDoc } = await import("firebase/firestore");
  await deleteDoc(doc(getDb()!, "inviteMembers", uid));
}
