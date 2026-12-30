"use client";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useAppData, upsertReview } from "@/lib/store";
import type { Course, Review, ScoreKey } from "@/lib/types";
import { SCORE_META } from "@/lib/types";
import { useAuthState } from "@/lib/auth";
import { findExistingReview } from "@/lib/account";
import { checkClientRateLimit } from "@/lib/ratelimit";

const VALUES = [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];

function ScorePicker({ k, value, onChange }: { k: ScoreKey; value: number | null; onChange: (v: number) => void }) {
  return (
    <div>
      <label style={{ color: SCORE_META[k].color }}>{SCORE_META[k].label} <span className="muted small">{SCORE_META[k].desc}</span></label>
      <div className="score-row">
        {VALUES.map((v) => (
          <button type="button" key={v} className={value === v ? "score-btn selected" : "score-btn"} onClick={() => onChange(v)}>{v}</button>
        ))}
      </div>
    </div>
  );
}

function PostForm() {
  const params = useSearchParams();
  const data = useAppData();
  const auth = useAuthState();
  const editId = params.get("edit");
  const [q, setQ] = useState("");
  const [course, setCourse] = useState<Course | null>(null);
  const [mode, setMode] = useState<"quick" | "full">("full");
  const [scores, setScores] = useState<Record<ScoreKey, number | null>>({ sweet: null, easy: null, content: null, push: null });
  const [pushTouched, setPushTouched] = useState(false);
  const [identity, setIdentity] = useState<"anonymous" | "nickname">("anonymous");
  const [nickname, setNickname] = useState("");
  const [text, setText] = useState("");
  const [teaching, setTeaching] = useState("");
  const [grading, setGrading] = useState("");
  const [suitableFor, setSuitableFor] = useState("");
  const [tags, setTags] = useState("");
  const [checks, setChecks] = useState({ homework: false, report: false, exam: false, attendance: false, group: false });
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<Course | null>(null);

  const editing = editId ? data.reviews.find((r) => r.id === editId) : undefined;

  useEffect(() => {
    if (data.loading) return;
    if (editing) {
      setCourse(data.courses.find((c) => c.id === editing.courseId) ?? null);
      setMode(editing.mode);
      setScores({ sweet: editing.sweet, easy: editing.easy, content: editing.content, push: editing.push });
      setPushTouched(editing.pushSource === "author");
      setIdentity(editing.identity); setNickname(editing.nickname ?? "");
      setText(editing.text ?? ""); setTeaching(editing.teaching ?? "");
      setGrading(editing.grading ?? ""); setSuitableFor(editing.suitableFor ?? "");
      setTags(editing.tags.join(" ")); setChecks(editing.checks);
    } else if (params.get("course")) {
      setCourse(data.courses.find((c) => c.id === params.get("course")) ?? null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.loading]);

  const systemPush = useMemo(() => {
    const { sweet, easy, content } = scores;
    return sweet != null && easy != null && content != null
      ? Math.round(((sweet + easy + content) / 3) * 10) / 10 : null;
  }, [scores]);
  const effectivePush = mode === "full" && !pushTouched ? systemPush : scores.push;
  const pushSource: Review["pushSource"] = mode === "full" && !pushTouched ? "system" : "author";

  const candidates = q.trim()
    ? data.courses.filter((c) => (c.nameZh + c.teacher + c.dept).includes(q.trim())).slice(0, 10) : [];

  async function submit() {
    if (submitting) return;
    setError("");
    if (!course) return setError("請先選擇課程");
    if (identity === "nickname" && !nickname.trim()) return setError("請填暱稱，或改選匿名");
    if (mode === "quick" && scores.push == null) return setError("快速評分請填推分");
    if (mode === "full" && (scores.sweet == null || scores.easy == null || scores.content == null))
      return setError("完整評分請填甜、涼、料");
    if (effectivePush == null) return setError("推分尚未填寫");
    const rate = checkClientRateLimit("post");
    if (!rate.ok) return setError(`操作太頻繁，請 ${rate.waitSec} 秒後再送出`);
    // 一人一課一則：登入以帳號（uid）認定，未登入以裝置認定；已有評價改為編輯原評價
    const existing = editing ?? findExistingReview(data.reviews, course.id, auth.user?.uid ?? null, data.device);
    const now = Date.now();
    const review: Review = {
      id: existing?.id ?? crypto.randomUUID(),
      courseId: course.id, courseName: course.nameZh, teacher: course.teacher, dept: course.dept,
      semester: course.semester, mode,
      sweet: mode === "full" ? scores.sweet : null,
      easy: mode === "full" ? scores.easy : null,
      content: mode === "full" ? scores.content : null,
      push: effectivePush, pushSource, identity,
      nickname: identity === "nickname" ? nickname.trim() : undefined,
      text: text.trim() || undefined, teaching: teaching.trim() || undefined,
      grading: grading.trim() || undefined, suitableFor: suitableFor.trim() || undefined,
      tags: tags.split(/[\s,，#]+/).filter(Boolean), checks,
      status: existing?.status ?? "published",
      likes: existing?.likes ?? 0, reportCount: existing?.reportCount ?? 0,
      deviceId: data.device, ownerUid: auth.user?.uid ?? existing?.ownerUid ?? null, createdAt: existing?.createdAt ?? now, updatedAt: now,
    };
    setSubmitting(true);
    try {
      await upsertReview(review, data.reviews);
      setDone(course);
      window.scrollTo({ top: 0 });
    } catch (err) {
      console.error("[post] 送出評價失敗", err);
      const code = (err as { code?: string })?.code ?? "";
      if (code === "permission-denied") {
        setError("送出失敗：權限被拒，評價還沒有上架。這不是你的網路問題，請截圖這則訊息通知管理員。");
      } else if (code === "unavailable" || code === "deadline-exceeded" || code === "network-request-failed") {
        setError("送出失敗，評價還沒有上架。看起來是連線中斷，請檢查網路後再按一次送出。");
      } else if (code === "resource-exhausted") {
        setError("送出失敗：今日免費額度已用完，評價還沒有上架，請明天再試或通知管理員。");
      } else {
        setError(`送出失敗，評價還沒有上架（錯誤代碼：${code || "unknown"}）。請再按一次送出，若持續失敗請截圖通知管理員。`);
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (done) {
    return (
      <div className="form-narrow success-box" role="status">
        <div className="success-check" aria-hidden="true">✓</div>
        <h1>{editing ? "修改已儲存！" : "評分已上架！"}</h1>
        <p>你對<b>「{done.nameZh}」</b>（{done.teacher}）的評價已經成功送出，其他同學現在就能看到了。</p>
        <div className="row wrap gap" style={{ justifyContent: "center", marginTop: 20 }}>
          <a className="btn" href={`/courses/${encodeURIComponent(done.id)}/`}>查看課程頁</a>
          <a className="btn secondary" href="/post">再評一門課</a>
          <a className="btn secondary" href="/">回首頁</a>
        </div>
      </div>
    );
  }

  return (
    <div className="form-narrow">
      <h1>{editing ? "編輯評價" : "評分"}</h1>
      <h2>1. 選擇課程</h2>
      {course ? (
        <div className="card row between">
          <span><b>{course.nameZh}</b><span className="muted">・{course.teacher}・{course.dept}</span></span>
          {!editing && <button className="text-btn" onClick={() => setCourse(null)}>重選</button>}
        </div>
      ) : (
        <>
          <input placeholder="搜尋課名或老師…" value={q} onChange={(e) => setQ(e.target.value)} />
          {candidates.map((c) => (
            <div key={c.id} className="rank-row" onClick={() => setCourse(c)} style={{ cursor: "pointer", marginTop: 8 }}>
              <span>{c.nameZh}<span className="muted small">・{c.teacher}・{c.dept}</span></span>
            </div>
          ))}
        </>
      )}

      <h2>2. 評分</h2>
      <div className="tabs">
        <button className={mode === "quick" ? "tab active" : "tab"} onClick={() => setMode("quick")}>快速評分（只填推）</button>
        <button className={mode === "full" ? "tab active" : "tab"} onClick={() => setMode("full")}>完整評分（甜涼料）</button>
      </div>
      {mode === "full" && (
        <>
          {(["sweet", "easy", "content"] as ScoreKey[]).map((k) => (
            <ScorePicker key={k} k={k} value={scores[k]} onChange={(v) => setScores({ ...scores, [k]: v })} />
          ))}
          <p className="small muted">
            系統建議推分：{systemPush?.toFixed(1) ?? "填完甜涼料後自動計算"}
            {pushTouched ? "（你已手動調整，標示為作者自填）" : "（標示為系統平均）"}
          </p>
          {!pushTouched
            ? <button className="btn secondary" onClick={() => { setPushTouched(true); setScores({ ...scores, push: systemPush }); }}>自己調整推薦度</button>
            : <ScorePicker k="push" value={scores.push} onChange={(v) => setScores({ ...scores, push: v })} />}
        </>
      )}
      {mode === "quick" && (
        <ScorePicker k="push" value={scores.push} onChange={(v) => setScores({ ...scores, push: v })} />
      )}

      <h2>3. 心得（全部選填）</h2>
      <label>顯示身分</label>
      <div className="tabs">
        <button className={identity === "anonymous" ? "tab active" : "tab"} onClick={() => setIdentity("anonymous")}>匿名</button>
        <button className={identity === "nickname" ? "tab active" : "tab"} onClick={() => setIdentity("nickname")}>暱稱</button>
      </div>
      {identity === "nickname" && <input placeholder="顯示暱稱（不代表身分驗證）" value={nickname} onChange={(e) => setNickname(e.target.value)} />}
      <details style={{ marginTop: 14 }}>
        <summary>寫心得與更多欄位（選填）</summary>
        <label>心得</label><textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} />
        <label>上課方式</label><textarea rows={2} value={teaching} onChange={(e) => setTeaching(e.target.value)} />
        <label>評分方式</label><textarea rows={2} value={grading} onChange={(e) => setGrading(e.target.value)} />
        <label>適合誰</label><input value={suitableFor} onChange={(e) => setSuitableFor(e.target.value)} />
        <label>標籤（空白分隔）</label><input placeholder="例如 跨院選修 ESP" value={tags} onChange={(e) => setTags(e.target.value)} />
        <label>課程負擔勾選</label>
        <div className="row wrap gap">
          {([["homework", "作業"], ["report", "報告"], ["exam", "考試"], ["attendance", "點名"], ["group", "小組合作"]] as const).map(([k, label]) => (
            <button type="button" key={k} className={checks[k] ? "score-btn selected" : "score-btn"}
              onClick={() => setChecks({ ...checks, [k]: !checks[k] })}>有{label}</button>
          ))}
        </div>
      </details>
      <p className="small muted">防灌水：同一裝置發文有 30 秒節流，文章直接上架、被檢舉 3 次自動隱藏待管理員確認。</p>
      {auth.user
        ? <p className="small muted">已登入 {auth.user.email}，評價將以帳號認定（一帳號一門課一則）。</p>
        : <p className="small muted">未登入以這台裝置認定（一裝置一門課一則），登入後可認領。</p>}
      {error && <p className="error-box" role="alert">{error}</p>}
      <button className="btn" onClick={submit} disabled={submitting} style={{ width: "100%", marginTop: 16, padding: "16px 20px", fontSize: 18 }}>
        {submitting ? "送出中…請稍候" : editing ? "儲存修改" : "送出評價（直接上架）"}
      </button>
      {submitting && <p className="small muted" style={{ textAlign: "center" }}>正在上架你的評價，不要重複點擊或關閉頁面。</p>}
    </div>
  );
}

export default function PostPage() {
  return <Suspense><PostForm /></Suspense>;
}
