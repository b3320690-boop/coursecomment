"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  loadInviteCodes, createInviteCode, updateInviteCode, deleteInviteCode,
  loadInviteMembers, revokeInviteMember, generateInviteCode,
} from "@/lib/invite";
import { showToast } from "@/components/ui";
import type { InviteCode, InviteMember } from "@/lib/types";

/**
 * 後台「邀請碼」管理（私人功能，不寫進公開更新說明）：
 * 產生邀請碼（隨機易讀或自訂、備註、有效期限）、啟用/停用/刪除、
 * 複製邀請連結（?invite=CODE 打開自動兌換）、成員清單與撤銷。
 * 停用/刪除/過期/撤銷後，對方立刻讀不到課程評論（rules 每次驗證）。
 */
export default function InviteAdmin({ canEdit, createdBy }: { canEdit: boolean; createdBy: string }) {
  const [codes, setCodes] = useState<InviteCode[]>([]);
  const [members, setMembers] = useState<InviteMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [customCode, setCustomCode] = useState("");
  const [expiryDays, setExpiryDays] = useState("0"); // 0 = 不過期
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [c, m] = await Promise.all([loadInviteCodes(), loadInviteMembers()]);
      setCodes(c);
      setMembers(m);
      setError(null);
    } catch (e) {
      const code = (e as { code?: string })?.code ?? "";
      setError(code === "permission-denied"
        ? "讀不到邀請碼清單：請確認已用管理員帳號登入，且 firestore.rules 已部署最新版。"
        : "邀請碼清單載入失敗，請稍後再試。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const redeemedCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of members) map.set(m.code, (map.get(m.code) ?? 0) + 1);
    return map;
  }, [members]);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const days = Number(expiryDays);
      const entry = await createInviteCode({
        code: customCode || undefined,
        note,
        expiresAt: days > 0 ? Date.now() + days * 24 * 60 * 60 * 1000 : null,
        createdBy,
      });
      setNote("");
      setCustomCode("");
      showToast(`已產生邀請碼 ${entry.code}`);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "產生邀請碼失敗。");
    } finally {
      setBusy(false);
    }
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`已複製${label}`);
    } catch {
      prompt(`複製${label}：`, text);
    }
  }

  const inviteLink = (code: string) => `${window.location.origin}/my/?invite=${encodeURIComponent(code)}`;
  const fmtDate = (t: number) => new Date(t).toLocaleDateString("zh-TW");

  return (
    <div>
      <p className="small muted">
        朋友輸入邀請碼（或打開邀請連結）後，可在課程頁看「課程評論」完整內文；沒兌換的人只看得到公開分數與站內評價。
        停用、刪除、過期或撤銷成員後，對方立刻看不到。
      </p>
      <div className="card">
        <b>產生邀請碼</b>
        <div className="grid2" style={{ marginTop: 10 }}>
          <label className="small">
            備註（給誰的）
            <input placeholder="例如：給小明的" value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <label className="small">
            有效期限
            <select value={expiryDays} onChange={(e) => setExpiryDays(e.target.value)}>
              <option value="0">不過期</option>
              <option value="7">7 天</option>
              <option value="30">30 天</option>
              <option value="90">90 天</option>
              <option value="180">180 天</option>
            </select>
          </label>
          <label className="small">
            自訂邀請碼（留空自動產生）
            <input
              placeholder={generateInviteCode()}
              value={customCode}
              onChange={(e) => setCustomCode(e.target.value.toUpperCase())}
              style={{ textTransform: "uppercase" }}
            />
          </label>
        </div>
        <p style={{ marginTop: 12 }}>
          <button className="btn" disabled={!canEdit || busy} onClick={() => void create()}>
            {busy ? "產生中…" : "產生邀請碼"}
          </button>
        </p>
        {!canEdit && <p className="small muted">你的角色沒有內容管理權限。</p>}
        {error && <p className="small" style={{ color: "#c92a2a" }}>{error}</p>}
      </div>

      <h2>邀請碼清單（{codes.length}）</h2>
      {loading && <p className="muted">載入中…</p>}
      {!loading && codes.length === 0 && <p className="muted">還沒有邀請碼，先在上方產生一組給朋友。</p>}
      {codes.map((c) => {
        const expired = c.expiresAt != null && c.expiresAt <= Date.now();
        return (
          <div key={c.code} className="card">
            <p style={{ margin: "0 0 4px" }}>
              <b style={{ fontSize: 18, letterSpacing: 1 }}>{c.code}</b>
              {c.note && <span className="muted">・{c.note}</span>}
              <span className="demo-tag">{!c.active ? "已停用" : expired ? "已過期" : "啟用中"}</span>
            </p>
            <p className="small muted" style={{ margin: "0 0 8px" }}>
              已兌換 {redeemedCount.get(c.code) ?? 0} 人・建立 {fmtDate(c.createdAt)}
              ・{c.expiresAt ? `到期 ${fmtDate(c.expiresAt)}` : "不過期"}
            </p>
            <div className="row gap" style={{ flexWrap: "wrap" }}>
              <button className="btn secondary" onClick={() => void copyText(c.code, "邀請碼")}>複製邀請碼</button>
              <button className="btn secondary" onClick={() => void copyText(inviteLink(c.code), "邀請連結")}>複製邀請連結</button>
              <button
                className="btn secondary" disabled={!canEdit}
                onClick={async () => { await updateInviteCode(c.code, { active: !c.active }); await reload(); }}
              >
                {c.active ? "停用" : "啟用"}
              </button>
              <button
                className="btn secondary" disabled={!canEdit}
                onClick={async () => {
                  if (confirm(`確定刪除邀請碼 ${c.code}？用這組碼兌換的人會立刻看不到課程評論。`)) {
                    await deleteInviteCode(c.code);
                    await reload();
                  }
                }}
              >
                刪除
              </button>
            </div>
          </div>
        );
      })}

      <h2>已兌換成員（{members.length}）</h2>
      {members.length === 0 && <p className="muted">還沒有人兌換。</p>}
      {members.map((m) => (
        <div key={m.uid} className="card row between">
          <span className="small">
            邀請碼 <b>{m.code}</b>・兌換 {fmtDate(m.redeemedAt)}
            <span className="muted">・裝置 {m.uid.slice(0, 8)}…</span>
          </span>
          <button
            className="btn secondary" disabled={!canEdit}
            onClick={async () => {
              if (confirm("確定撤銷這位成員？對方會立刻看不到課程評論。")) {
                await revokeInviteMember(m.uid);
                await reload();
              }
            }}
          >
            撤銷
          </button>
        </div>
      ))}
    </div>
  );
}
