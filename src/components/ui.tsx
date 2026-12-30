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
import type { ExternalAggregate } from "@/lib/store";
import { SCORE_META } from "@/lib/types";
import { fmt } from "@/lib/aggregate";

export function BottomNav() {
  const path = usePathname();
  const item = (href: string, label: string) => (
    <Link href={href} className={path === href ? "nav-item active" : "nav-item"}>{label}</Link>
  );
  return (
    <nav className="bottom-nav">
      {item("/", "首頁")}
      {item("/rankings", "排行榜")}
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

export function CourseCard({ course, a, ext, fav, onFav }: { course: Course; a: Aggregate; ext?: ExternalAggregate; fav: boolean; onFav: () => void }) {
  // 站內尚無評價但有匯入的外部參考分數時，大數字改顯示外部參考推分並明確標示，
  // 避免卡片只剩「—」讓人以為匯入沒生效；兩者仍分開、不混算。
  const extOnly = a.count === 0 && ext != null && ext.count > 0;
  return (
    <div className="card course-card">
      <a href={`/courses/${encodeURIComponent(course.id)}/`} className="course-main">
        <div className="course-name">{course.nameZh}</div>
        <div className="muted">{course.teacher}・{course.dept}{course.semester ? `・最近開課 ${course.semester}` : ""}</div>
        {extOnly ? (
          <>
            <span className="badges">
              <span className="badge" style={{ color: SCORE_META.sweet.color, borderColor: SCORE_META.sweet.color }}>甜 {fmt(ext.sweet)}</span>
              <span className="badge" style={{ color: SCORE_META.easy.color, borderColor: SCORE_META.easy.color }}>涼 {fmt(ext.cool)}</span>
            </span>
            <span className="muted small">站內尚無評價・外部參考 {ext.count} 筆</span>
          </>
        ) : (
          <>
            <ScoreBadges a={a} />
            <span className="muted small">{a.count} 則評價</span>
            {ext && ext.count > 0 && (
              <span className="badge" style={{ display: "block", marginTop: 6, width: "fit-content" }}>
                外部參考 推 {fmt(ext.push)}・甜 {fmt(ext.sweet)}・涼 {fmt(ext.cool)}（{ext.count} 筆）
              </span>
            )}
          </>
        )}
      </a>
      <div className="push-score">
        <div className="push-num">{fmt(extOnly ? ext.push : a.push)}</div>
        <div className="muted small">{extOnly ? "外部參考推" : "推"}</div>
        <button className="icon-btn" aria-pressed={fav} aria-label="收藏"
          onClick={() => { onFav(); showToast(fav ? "已取消收藏" : "★ 已加入收藏"); }}>{fav ? "★" : "☆"}</button>
      </div>
    </div>
  );
}

const CHECK_LABELS: [keyof Review["checks"], string][] = [
  ["homework", "作業"], ["report", "報告"], ["exam", "考試"], ["attendance", "點名"], ["group", "小組"],
];

export function ReviewCard({ r, liked, reported, onLike, onReport }: {
  r: Review; liked: boolean; reported: boolean; onLike: () => void; onReport: () => void;
}) {
  return (
    <article className="card">
      <div className="row between">
        <strong>{r.identity === "nickname" && r.nickname ? r.nickname : "匿名"}</strong>
        <span className="muted small">{new Date(r.createdAt).toLocaleDateString("zh-TW")}</span>
      </div>
      {r.isDemo && <div className="demo-tag">示範評價（非真實評價）</div>}
      <div className="row wrap gap">
        <span className="badge big" style={{ color: SCORE_META.push.color, borderColor: SCORE_META.push.color }}>
          推 {r.push.toFixed(1)}
        </span>
        {(["sweet", "easy", "content"] as const).map((k) =>
          r[k] != null ? (
            <span key={k} className="badge" style={{ color: SCORE_META[k].color, borderColor: SCORE_META[k].color }}>
              {SCORE_META[k].label} {r[k]!.toFixed(1)}
            </span>
          ) : null
        )}
        <span className="muted small">推分來源：{r.pushSource === "system" ? "系統平均" : "作者自填"}</span>
      </div>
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
      <div className="row gap">
        <button className={liked ? "text-btn liked" : "text-btn"} aria-pressed={liked}
          onClick={() => { onLike(); showToast(liked ? "已取消按讚" : "♥ 已按讚"); }}>{liked ? "♥" : "♡"} {r.likes}</button>
        <button className="text-btn muted" disabled={reported}
          onClick={onReport}>{reported ? "已檢舉" : "檢舉"}</button>
      </div>
    </article>
  );
}
