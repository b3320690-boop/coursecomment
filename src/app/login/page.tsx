"use client";
import { useState } from "react";
import { BackButton } from "@/components/back";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { signInAdmin, signOutUser, useAuthState } from "@/lib/auth";
import { firebaseEnabled } from "@/lib/firebase";

/**
 * 管理員登入頁：電子郵件 + 密碼。
 * 一般使用者不需要登入（發文、按讚、收藏、檢舉都免登入），
 * 這裡只給管理員進後台用，帳號由專案擁有者在 Firebase Console 建立，不開放註冊。
 */
export default function LoginPage() {
  const auth = useAuthState();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!email.trim() || !password) { setMsg("請輸入電子郵件與密碼。"); return; }
    setBusy(true);
    setMsg("");
    try {
      await signInAdmin(email, password);
      router.push("/admin");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "登入失敗，請稍後再試");
    } finally { setBusy(false); }
  }

  return (
    <div className="form-narrow">
      <BackButton />
      <h1>管理員登入</h1>
      <p className="muted">
        一般使用者不需要登入，發文、按讚、收藏都可以直接用。
        這裡只給管理員進後台，帳號由站長在 Firebase Console 建立，不開放註冊。
      </p>
      {!firebaseEnabled && <p className="demo-tag">登入功能尚未啟用（Firebase 未設定）。</p>}
      {auth.user && !auth.user.isAnonymous ? (
        <div className="card">
          <p>已登入：<b>{auth.user.email}</b></p>
          <div className="row gap">
            <Link className="btn" href="/admin">進入管理後台</Link>
            <button className="btn secondary" onClick={async () => { await signOutUser(); setMsg("已登出。"); }}>登出</button>
          </div>
        </div>
      ) : (
        <>
          <label>電子郵件</label>
          <input type="email" autoComplete="username" placeholder="admin@example.com"
            value={email} onChange={(e) => setEmail(e.target.value)} />
          <label>密碼</label>
          <input type="password" autoComplete="current-password" placeholder="管理員密碼"
            value={password} onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") submit(); }} />
          <button className="btn" style={{ marginTop: 14, width: "100%" }} disabled={busy} onClick={submit}>
            {busy ? "登入中…" : "登入後台"}
          </button>
        </>
      )}
      {msg && <p className="error-box" role="alert">{msg}</p>}
    </div>
  );
}
