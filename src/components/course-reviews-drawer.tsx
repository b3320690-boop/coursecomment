"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import type { Aggregate, CourseSection } from "@/lib/types";
import { countLabel, fmt } from "@/lib/aggregate";
import { aggregateExternalScores } from "@/lib/manualImport";
import { toggleLike, reportReview, type AppData } from "@/lib/store";
import { OutlineLink, ReviewCard, ScoreBadges, showToast } from "@/components/ui";
import { noteAsReview, InviteRedeemInline, type InviteNotes } from "@/components/invite";
import { scheduleLabel } from "@/lib/schedule";

const PAGE = 10;

/**
 * 排課頁評論抽屜：點推分開啟，不離開排課頁（已選與捲動不遺失）。
 * 內容比照課程頁：合併平均、站內評價卡片、外部參考明細與來源連結；
 * 有邀請權限時外部心得同卡片混入評價串，無權限完全不讀內文。
 */
export function CourseReviewsDrawer({ section, semester, a, data, invite, isSelected, onToggle, onClose }: {
  section: CourseSection;
  /** 排課學期（組學校課程大綱連結用） */
  semester?: string | null;
  a: Aggregate;
  data: AppData;
  invite: InviteNotes;
  isSelected: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  const [shown, setShown] = useState(PAGE);
  const courseId = section.courseId;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const reviews = data.reviews
    .filter((r) => r.courseId === courseId && r.status === "published")
    .sort((x, y) => y.createdAt - x.createdAt);
  const external = data.externalByCourse.get(courseId) ?? [];
  const ext = aggregateExternalScores(external);
  const externalNotes = invite.allowed ? (invite.notesByCourse.get(courseId) ?? []) : [];
  const feed = [
    ...reviews.map((r) => ({ kind: "site" as const, r: invite.withText(r), at: r.createdAt })),
    ...externalNotes.map((n) => ({ kind: "external" as const, n, r: noteAsReview(n), at: n.createdAt })),
  ].sort((x, y) => y.at - x.at);

  return (
    <div className="drawer-backdrop" onClick={onClose} role="presentation">
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={`${section.nameZh} 評論`}
        onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div style={{ minWidth: 0 }}>
            <div className="course-name" style={{ fontSize: 20 }}>{section.nameZh}</div>
            <div className="muted small">
              {section.teacher}・{section.courseNo}・{scheduleLabel(section)}
              {section.room ? `・${section.room}` : ""}
            </div>
          </div>
          <button type="button" className="drawer-close" onClick={onClose} aria-label="關閉評論">✕</button>
        </div>

        <div className="card row between" style={{ marginTop: 12 }}>
          <div>
            <ScoreBadges a={a} />
            <div className="muted small" style={{ marginTop: 6 }}>{countLabel(a)}</div>
            {a.siteCount === 0 && ext.count > 0 && (
              <div className="small" style={{ marginTop: 6 }}>目前分數來自外部參考，站內尚無評價。</div>
            )}
          </div>
          <div className="push-score">
            <div className="push-num">{fmt(a.push)}</div>
            <div className="muted small">推</div>
          </div>
        </div>

        <div className="row gap wrap" style={{ marginBottom: 12 }}>
          <button type="button" className={isSelected ? "btn secondary" : "btn"} onClick={onToggle}>
            {isSelected ? "移除排課" : "加入排課"}
          </button>
          <a className="btn secondary" href={`/courses/${encodeURIComponent(courseId)}/`}>看完整課程頁</a>
          <OutlineLink semester={semester} courseNo={section.courseNo} />
        </div>

        <h2 style={{ marginTop: 8 }}>評價與心得</h2>
        {feed.length === 0 && (
          <div className="card">
            <p style={{ marginTop: 0 }}>{ext.count > 0 ? "站內尚無評價心得。" : "尚無評價，來當第一個推的人。"}</p>
            <Link className="btn" href={`/post?course=${encodeURIComponent(courseId)}`}>去評分</Link>
          </div>
        )}
        {feed.slice(0, shown).map((item) => item.kind === "external" ? (
          <ReviewCard key={item.r.id} r={item.r} liked={false} reported={false}
            onLike={() => {}} onReport={() => {}}
            source={{ label: item.n.sourceLabel, url: item.n.sourceUrl, semester: item.n.semester,
              noScore: item.n.sweet == null && item.n.cool == null && (item.n.content ?? null) == null && item.n.push == null,
              adminOnly: item.n.adminOnly === true }} />
        ) : (
          <ReviewCard key={item.r.id} r={item.r} locked={!invite.allowed} liked={data.likes.has(item.r.id)} reported={data.reports.has(item.r.id)}
            onLike={async () => { await toggleLike(item.r, data.reviews, data.likes.has(item.r.id)); data.refresh(); }}
            onReport={async () => {
              const reason = prompt("檢舉原因（人身攻擊／公布個資／不實或灌水／廣告／其他）", "其他");
              if (reason != null) { await reportReview(item.r, data.reviews, reason); data.refresh(); showToast("已送出檢舉，謝謝你"); }
            }} />
        ))}
        {shown < feed.length && (
          <button type="button" className="btn secondary" onClick={() => setShown(shown + PAGE)}>載入更多評價</button>
        )}

        {ext.count > 0 && !invite.allowed && (
          <div className="card" style={{ marginTop: 12 }}>
            <b>外部參考分數</b>
            <span className="muted small">（管理員手動匯入，{ext.count} 筆；已計入上方合併平均）</span>
            <p style={{ margin: "8px 0" }}>
              <span className="badges">
                <span className="badge">甜 {fmt(ext.sweet)}</span>
                <span className="badge">涼 {fmt(ext.cool)}</span>
                <span className="badge">料 {fmt(ext.content)}</span>
                <span className="badge">推 {fmt(ext.push)}</span>
              </span>
            </p>
            {external.filter((x) => x.status === "active").map((x) => (
              <p key={x.id} className="small muted" style={{ margin: 0 }}>
                甜 {fmt(x.sweet)}・涼 {fmt(x.cool)}・料 {fmt(x.content ?? null)}・推 {fmt(x.push)}
                {x.grade ? `・修課成績 ${x.grade}` : ""}
                {x.semester ? `・${x.semester}` : ""}
                ・來源：{x.sourceLabel}
                {x.sourceUrl && <>・<a href={x.sourceUrl} target="_blank" rel="noreferrer" style={{ color: "#c2255c" }}>原文連結</a></>}
              </p>
            ))}
          </div>
        )}
        <InviteRedeemInline invite={invite} />
      </aside>
    </div>
  );
}
