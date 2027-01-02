"use client";
import { useEffect, useMemo, useState } from "react";
import { useInviteAccess, type InviteAccess } from "@/lib/invite";
import { loadPrivateNotesCached } from "@/lib/privateNotes";
import { showToast } from "@/components/ui";
import type { PrivateNote, Review, ReviewText } from "@/lib/types";
import { loadReviewTextsCached, mergeReviewText } from "@/lib/reviewTexts";

/**
 * 邀請碼前台（私人功能，不寫進公開更新說明）：
 * 有邀請權限（管理員/已兌換朋友）時，外部匯入心得（privateNotes 內文）
 * 直接混入原本的評價串/搜尋/首頁，用同一種卡片顯示，看不出差異；
 * 無權限完全不讀、不顯示內文，只在「我的」頁與課程頁評價區留低調入口。
 * 權限最終由 firestore.rules 把關，前端隱藏只是體驗。
 */

/** 外部匯入心得轉成站內評價同形狀，用同一張 ReviewCard 顯示。 */
export function noteAsReview(n: PrivateNote): Review {
  const parts = [n.sweet, n.cool, n.content ?? null].filter((v): v is number => v != null);
  const push = n.push ?? (parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : 0);
  return {
    id: `ext-${n.id}`,
    courseId: n.courseId ?? "",
    courseName: n.courseName,
    teacher: n.teacher,
    dept: "",
    semester: n.semester,
    mode: parts.length ? "full" : "quick",
    sweet: n.sweet,
    easy: n.cool,
    content: n.content ?? null,
    push,
    pushSource: n.pushAuto ? "system" : "author",
    grade: n.grade,
    identity: "anonymous",
    text: n.text,
    tags: [],
    checks: { homework: false, report: false, exam: false, attendance: false, group: false },
    status: "published",
    likes: 0,
    reportCount: 0,
    deviceId: "",
    ownerUid: null,
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
  };
}

export interface InviteNotes {
  access: InviteAccess;
  allowed: boolean;
  /** 全部外部心得（有權限才有值），新到舊 */
  notes: PrivateNote[];
  notesByCourse: Map<string, PrivateNote[]>;
  /** 權限失效（碼停用/過期/被撤銷）時的提示 */
  loadError: string | null;
  /** 站內評價心得文字（有權限才讀 reviewTexts）；withText 合併進評價卡片 */
  reviewTextsById: Map<string, ReviewText>;
  withText: (r: Review) => Review;
}

/** 有權限才讀外部心得內文（共用快取）；無權限不發任何讀取。 */
export function useInviteNotes(): InviteNotes {
  const access = useInviteAccess();
  const allowed = access.status === "member" || access.status === "admin";
  const [notes, setNotes] = useState<PrivateNote[]>([]);
  const [reviewTexts, setReviewTexts] = useState<ReviewText[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!allowed) { setNotes([]); setReviewTexts([]); setLoadError(null); return; }
    let cancelled = false;
    loadReviewTextsCached().then((list) => { if (!cancelled) setReviewTexts(list); }).catch(() => {});
    loadPrivateNotesCached(access.status === "admin" ? "admin" : "invite")
      .then((list) => { if (!cancelled) { setNotes(list); setLoadError(null); } })
      .catch((e) => {
        if (cancelled) return;
        setNotes([]);
        const code = (e as { code?: string })?.code ?? "";
        setLoadError(code === "permission-denied"
          ? "邀請權限已失效（邀請碼停用、過期或被撤銷），請輸入新的邀請碼。"
          : null);
      });
    return () => { cancelled = true; };
  }, [allowed, access.code, access.status]);

  const notesByCourse = useMemo(() => {
    const map = new Map<string, PrivateNote[]>();
    for (const n of notes) {
      if (!n.courseId) continue;
      const arr = map.get(n.courseId);
      if (arr) arr.push(n); else map.set(n.courseId, [n]);
    }
    return map;
  }, [notes]);

  const reviewTextsById = useMemo(
    () => new Map(reviewTexts.map((t) => [t.id, t])), [reviewTexts]);
  return { access, allowed, notes, notesByCourse, loadError, reviewTextsById,
    withText: (r: Review) => mergeReviewText(r, reviewTextsById) };
}

function RedeemForm({ access, autoFocus }: { access: InviteAccess; autoFocus?: boolean }) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    const ok = await access.redeem(input);
    setBusy(false);
    if (ok) { setInput(""); showToast("邀請碼兌換成功，心得已解鎖"); }
  }
  return (
    <div>
      <div className="row gap" style={{ alignItems: "stretch" }}>
        <input
          placeholder="輸入邀請碼，如 HKTT-XXXX-XXXX"
          value={input}
          autoFocus={autoFocus}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
          style={{ flex: 1, textTransform: "uppercase" }}
        />
        <button className="btn" disabled={busy || !input.trim()} onClick={() => void submit()}>
          {busy ? "兌換中…" : "兌換"}
        </button>
      </div>
      {access.error && <p className="small" style={{ color: "#c92a2a", marginTop: 8 }}>{access.error}</p>}
    </div>
  );
}

/**
 * 課程頁評價區下方的小字入口：無權限時低調一行，點擊展開輸入；
 * 權限失效時提示重輸；有權限不顯示（心得已混入評價串）。
 */
export function InviteRedeemInline({ invite }: { invite: InviteNotes }) {
  const { access, allowed, loadError } = invite;
  const [open, setOpen] = useState(false);
  if (access.status === "loading") return null;
  if (allowed && !loadError) return null;
  if (allowed && loadError) {
    return (
      <div className="card" style={{ marginTop: 12 }}>
        <p className="small" style={{ color: "#c92a2a", marginTop: 0 }}>{loadError}</p>
        <RedeemForm access={access} />
        <p className="small muted" style={{ marginTop: 8 }}>
          <button className="text-btn" onClick={() => void access.clearAccess()}>清除邀請權限</button>
        </p>
      </div>
    );
  }
  if (!open) {
    return (
      <p className="small muted" style={{ marginTop: 12 }}>
        <button className="text-btn muted" onClick={() => setOpen(true)}>心得內容需邀請碼查看・有邀請碼？輸入解鎖</button>
      </p>
    );
  }
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <p className="small muted" style={{ marginTop: 0 }}>分數公開可看；心得內容需邀請碼，輸入朋友給你的邀請碼即可解鎖。</p>
      <RedeemForm access={access} autoFocus />
    </div>
  );
}

export function InviteStatusCard() {
  const access = useInviteAccess();
  const [open, setOpen] = useState(false);
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <b>邀請碼</b>
      {access.status === "loading" && <p className="small muted">確認權限中…</p>}
      {access.status === "admin" && (
        <p className="small muted">管理員身分，可直接看完整心得；邀請碼在管理後台「邀請碼」分頁產生與管理。</p>
      )}
      {access.status === "member" && (
        <p className="small muted">
          已兌換邀請碼 {access.code ?? ""}，搜尋與課程頁可看完整心得，這台裝置免重輸。
          <button className="text-btn" style={{ color: "#c2255c" }} onClick={() => void access.clearAccess()}>
            清除權限
          </button>
        </p>
      )}
      {access.status === "none" && !open && (
        <p className="small muted">
          有邀請碼可以看完整心得。
          <button className="text-btn" style={{ color: "#c2255c", fontWeight: 700 }} onClick={() => setOpen(true)}>
            輸入邀請碼
          </button>
        </p>
      )}
      {access.status === "none" && open && (
        <div style={{ marginTop: 8 }}>
          <RedeemForm access={access} autoFocus />
        </div>
      )}
    </div>
  );
}
