"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

export function showToast(message: string) {
  window.dispatchEvent(new CustomEvent("hktt-toast", { detail: message }));
}

export function ToastHost() {
  const [msg, setMsg] = useState("");
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const onToast = (e: Event) => {
      setMsg((e as CustomEvent<string>).detail);
      clearTimeout(timer);
      timer = setTimeout(() => setMsg(""), 2400);
    };
    window.addEventListener("hktt-toast", onToast);
    return () => { window.removeEventListener("hktt-toast", onToast); clearTimeout(timer); };
  }, []);
  return msg ? <div className="toast" role="status">{msg}</div> : null;
}
import type { Aggregate, Course, Review } from "@/lib/types";
import { SCORE_META, deptLabel } from "@/lib/types";
import { countLabel, fmt } from "@/lib/aggregate";
import { courseOutlineLinks, outlineUrl } from "@/lib/outline";

/** 學校課程大綱小連結（新分頁）；給 semester+courseNo 或整門 course 皆可，組不出連結時不顯示。 */
export function OutlineLink({ course, semester, courseNo, label = "學校課程大綱 ↗" }: {
  course?: Course; semester?: string | null; courseNo?: string | null; label?: string;
}) {
  const url = course ? courseOutlineLinks(course)[0]?.url : outlineUrl(semester, courseNo);
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="outline-link"
      onClick={(e) => e.stopPropagation()}>{label}</a>
  );
}

export function BottomNav() {
  const path = usePathname();
  const item = (href: string, label: string) => (
    <Link href={href} className={path === href ? "nav-item active" : "nav-item"}>{label}</Link>
  );
  return (
    <nav className="bottom-nav">
      {item("/", "首頁")}
      {item("/rankings", "排行榜")}
      {item("/schedule", "排課")}
      <Link href="/post" className="nav-post" aria-label="評分">＋評分</Link>
      {item("/favorites", "收藏")}
      {item("/my", "我的")}
    </nav>
  );
}

export function TopNav() {
  const path = usePathname();
  const item = (href: string, label: string) => (
    <Link href={href} className={path === href ? "top-nav-item active" : "top-nav-item"}>{label}</Link>
  );
  return (
    <nav className="top-nav" aria-label="主導覽">
      {item("/", "首頁")}
      {item("/rankings", "排行榜")}
      {item("/schedule", "排課")}
      {item("/favorites", "收藏")}
      {item("/my", "我的")}
      <Link href="/post" className="nav-post top-post" aria-label="評分">＋評分</Link>
    </nav>
  );
}

export function ScoreBadges({ a }: { a: Aggregate }) {
  return (
    <span className="badges">
      {(["sweet", "easy", "content"] as const).map((k) => (
        <span key={k} className="badge" style={{ color: SCORE_META[k].color, borderColor: SCORE_META[k].color }}>
          {SCORE_META[k].label} {fmt(a[k])}
        </span>
      ))}
    </span>
  );
}

export function CourseCard({ course, a, fav, onFav, preview }: {
  course: Course; a: Aggregate; fav: boolean; onFav: () => void;
  /** 有邀請權限時顯示的最新心得摘要（外部匯入與站內同樣式）；無權限不傳、不洩漏 */
  preview?: string;
}) {
  // a 為合併平均（站內評價 + 外部參考）；筆數組成標示來源，不混淆。
  return (
    <div className="card">
    <div className="course-card">
      <a href={`/courses/${encodeURIComponent(course.id)}/`} className="course-main">
        <div className="course-name">{course.nameZh}</div>
        <div className="muted">{course.teacher}・{deptLabel(course)}{course.semester ? `・最近開課 ${course.semester}` : ""}</div>
        <ScoreBadges a={a} />
        <span className="muted small">{countLabel(a)}</span>
      </a>
      <div className="push-score">
        <div className="push-num">{fmt(a.push)}</div>
        <div className="muted small">推</div>
        <button className="icon-btn" aria-pressed={fav} aria-label="收藏"
          onClick={() => { onFav(); showToast(fav ? "已取消收藏" : "★ 已加入收藏"); }}>{fav ? "★" : "☆"}</button>
      </div>
    </div>
    <div style={{ marginTop: 6 }}><OutlineLink course={course} /></div>
    {preview && (
      <a href={`/courses/${encodeURIComponent(course.id)}/`} className="small" style={{ display: "block", marginTop: 8 }}>
        <span className="muted">最新心得：</span>
        {preview.length > 90 ? `${preview.slice(0, 90)}…` : preview}
        <span style={{ color: "#c2255c", fontWeight: 700 }}> 看完整心得 →</span>
      </a>
    )}
    </div>
  );
}

const CHECK_LABELS: [keyof Review["checks"], string][] = [
  ["homework", "作業"], ["report", "報告"], ["exam", "考試"], ["attendance", "點名"], ["group", "小組"],
];

export function ReviewCard({ r, liked, reported, onLike, onReport, source, locked }: {
  r: Review; liked: boolean; reported: boolean; onLike: () => void; onReport: () => void;
  /** 無邀請碼：有心得文字但不顯示，改鎖定提示（分數照常） */
  locked?: boolean;
  /** 外部匯入心得（邀請限定）：同卡片樣式混入評價串，只多一行來源小字、無按讚檢舉 */
  source?: { label: string; url?: string; semester?: string; noScore?: boolean; adminOnly?: boolean };
}) {
  return (
    <article className="card">
      <div className="row between">
        <strong>{r.identity === "nickname" && r.nickname ? r.nickname : "匿名"}</strong>
        <span className="muted small">{new Date(r.createdAt).toLocaleDateString("zh-TW")}</span>
      </div>
      {r.isDemo && <div className="demo-tag">示範評價（非真實評價）</div>}
      <div className="row wrap gap">
        {source?.noScore ? (
          <span className="badge big">無分數・私人心得{source.adminOnly ? "（僅自己看）" : ""}</span>
        ) : (
          <span className="badge big" style={{ color: SCORE_META.push.color, borderColor: SCORE_META.push.color }}>
            推 {r.push.toFixed(1)}
          </span>
        )}
        {(["sweet", "easy", "content"] as const).map((k) =>
          r[k] != null ? (
            <span key={k} className="badge" style={{ color: SCORE_META[k].color, borderColor: SCORE_META[k].color }}>
              {SCORE_META[k].label} {r[k]!.toFixed(1)}
            </span>
          ) : null
        )}
        {!source?.noScore && (
          <span className="muted small">推分來源：{r.pushSource === "system" ? "系統平均" : "作者自填"}</span>
        )}
        {r.grade && r.grade !== "其他/不透露" && (
          <span className="badge">修課成績 {r.grade}</span>
        )}
      </div>
      {locked && r.hasText && !r.text && (
        <p className="small muted">🔒 心得內容需邀請碼查看（分數公開）</p>
      )}
      {r.text && <p>{r.text}</p>}
      {r.teaching && <p className="small"><b>上課方式：</b>{r.teaching}</p>}
      {r.grading && <p className="small"><b>評分方式：</b>{r.grading}</p>}
      {r.suitableFor && <p className="small"><b>適合誰：</b>{r.suitableFor}</p>}
      <div className="row wrap gap">
        {CHECK_LABELS.filter(([k]) => r.checks[k]).map(([, label]) => (
          <span key={label} className="chip">有{label}</span>
        ))}
        {r.tags.map((t) => <span key={t} className="chip">#{t}</span>)}
      </div>
      {source ? (
        <p className="small muted" style={{ margin: "8px 0 0" }}>
          {source.semester ? `${source.semester}・` : ""}來源：{source.label}
          {source.url && <>・<a href={source.url} target="_blank" rel="noreferrer" style={{ color: "#c2255c" }}>原文連結</a></>}
        </p>
      ) : (
      <div className="row gap">
        <button className={liked ? "text-btn liked" : "text-btn"} aria-pressed={liked}
          onClick={() => { onLike(); showToast(liked ? "已取消按讚" : "♥ 已按讚"); }}>{liked ? "♥" : "♡"} {r.likes}</button>
        <button className="text-btn muted" disabled={reported}
          onClick={onReport}>{reported ? "已檢舉" : "檢舉"}</button>
      </div>
      )}
    </article>
  );
}
