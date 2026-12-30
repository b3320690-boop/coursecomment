"use client";
import { useEffect, useState } from "react";
import type { User } from "firebase/auth";
import { getFirebaseAuth, firebaseEnabled } from "./firebase";

/**
 * 管理員登入（電子郵件 + 密碼）。
 * 一般使用者完全免登入：匿名/暱稱發文、按讚、收藏、檢舉都不需要帳號，
 * 文章以裝置認定。登入只保留給管理員進後台，帳號由專案擁有者在
 * Firebase Console 手動建立（Authentication → 使用者 → 新增使用者），
 * 網站不開放註冊，也不收集學校選課系統 / SSO 密碼。
 * 未設定 Firebase 時所有函式安全回傳 null / 丟出清楚錯誤，本機示範模式不受影響。
 */
export async function signInAdmin(email: string, password: string): Promise<User> {
  const auth = getFirebaseAuth();
  if (!auth) throw new Error("Firebase 尚未設定，管理員登入尚未啟用");
  const { signInWithEmailAndPassword } = await import("firebase/auth");
  try {
    const cred = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
    return cred.user;
  } catch (e) {
    const code = (e as { code?: string })?.code ?? "";
    if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
      throw new Error("電子郵件或密碼錯誤，請確認後再試。管理員帳號需先在 Firebase Console 建立。");
    }
    if (code === "auth/invalid-email") throw new Error("電子郵件格式不正確。");
    if (code === "auth/too-many-requests") throw new Error("嘗試次數太多，請稍後再試。");
    if (code === "auth/operation-not-allowed") {
      throw new Error("Firebase 尚未啟用 Email/Password 登入，請先在 Firebase Console 的 Authentication 啟用。");
    }
    if (code === "auth/network-request-failed") throw new Error("連線失敗，請檢查網路後再試。");
    throw new Error("登入失敗，請稍後再試。");
  }
}

export async function signOutUser(): Promise<void> {
  const auth = getFirebaseAuth();
  if (!auth) return;
  const { signOut } = await import("firebase/auth");
  await signOut(auth);
}

export interface AuthState { user: User | null; loading: boolean; enabled: boolean }

/** 管理員登入狀態 hook。未設定 Firebase 時 user 永遠 null、loading 直接結束。 */
export function useAuthState(): AuthState {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(firebaseEnabled);
  useEffect(() => {
    const auth = getFirebaseAuth();
    if (!auth) { setLoading(false); return; }
    let unsub = () => {};
    (async () => {
      const { onAuthStateChanged } = await import("firebase/auth");
      unsub = onAuthStateChanged(auth, (u) => {
        setUser(u);
        setLoading(false);
      });
    })();
    return () => unsub();
  }, []);
  return { user, loading, enabled: firebaseEnabled };
}
