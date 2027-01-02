"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useAppData, toggleFav, toggleLike, reportReview } from "@/lib/store";
import { aggregate, countLabel, fmt } from "@/lib/aggregate";
import { ReviewCard, ScoreBadges, showToast } from "@/components/ui";
import { BackButton } from "@/components/back";
import { deptLabel, gradeDistribution, type ExternalScore } from "@/lib/types";
import { loadExternalScoresForCourse } from "@/lib/externalScores";
import { aggregateExternalScores } from "@/lib/manualImport";
import { usePathParam } from "@/lib/routeParam";
import { useInviteNotes, noteAsReview, InviteRedeemInline } from "@/components/invite";
import { ScheduleAddCard } from "@/components/schedule-add";
import { courseOutlineLinks } from "@/lib/outline";

const PAGE = 10;

export default function CoursePage() {
  const rawCourseId = usePathParam(1) ?? "";
  const data = useAppData();
  // 舊連結（合併前班別 id）解析到合併後的課程
  const courseId = data.resolveCourseId(rawCourseId) ?? rawCourseId;
  const [shown, setShown] = useState(PAGE);
  const course = data.courses.find((c) => c.id === courseId);
  const invite = useInviteNotes();
  // 有邀請權限時外部匯入心得混入同一串評價、同卡片顯示；無權限只有站內評價
  const externalNotes = invite.allowed ? (invite.notesByCourse.get(courseId) ?? []) : [];
  const reviews = data.reviews
    .filter((r) => r.courseId === courseId && r.status === "published")
    .sort((a, b) => b.createdAt - a.createdAt);
  const feed = [
    ...reviews.map((r) => ({ kind: "site" as const, r: invite.withText(r), at: r.createdAt })),
    ...externalNotes.map((n) => ({ kind: "external" as const, n, r: noteAsReview(n), at: n.createdAt })),
  ].sort((a, b) => b.at - a.at);
  const [external, setExternal] = useState<ExternalScore[]>([]);
  useEffect(() => {
    loadExternalScoresForCourse(courseId).then(setExternal).catch(() => setExternal([]));
  }, [courseId]);
  const ext = aggregateExternalScores(external);
  // 主分數為合併平均：站內評價 + 外部參考（明細與來源在下方區塊）
  const a = aggregate(reviews, external);
  // 修課成績分布：站內評價 + 外部參考，只統計有填成績的筆數，不計入平均
  const grades = gradeDistribution(
    reviews.map((r) => r.grade),
    external.filter((x) => x.status === "active").map((x) => x.grade)
  );

  if (data.loading) return <div><BackButton /><p className="muted">載入中…</p></div>;
  if (!course) return <div><BackButton /><p>找不到這門課。<Link href="/courses">回進階搜尋</Link></p></div>;

  return (
    <div>
      <BackButton />
      <h1>{course.nameZh}</h1>
      <p className="muted">
        <a href={`/teachers/${encodeURIComponent(course.teacher)}/`} style={{ color: "#c2255c", fontWeight: 700 }}>{course.teacher}</a>
        ・{deptLabel(course)}
      </p>
      <div className="detail-layout">
      <div className="detail-side">
      <div className="card row between">
        <div>
          <ScoreBadges a={a} />
          <div className="muted small" style={{ marginTop: 6 }}>{countLabel(a)}</div>
          {a.siteCount === 0 && ext.count > 0 && (
            <div className="small" style={{ marginTop: 6 }}>目前分數來自外部參考，站內尚無評價，來當第一個評分的人。</div>
          )}
        </div>
        <div className="push-score">
          <div className="push-num">{fmt(a.push)}</div>
          <div className="muted small">推</div>
          <button className="icon-btn" onClick={() => { toggleFav(course.id); data.refreshLocal(); showToast(data.favs.has(course.id) ? "已取消收藏" : "★ 已加入收藏"); }} aria-label="收藏">
            {data.favs.has(course.id) ? "★" : "☆"}
          </button>
        </div>
      </div>
      {courseOutlineLinks(course).length > 0 && (
        <div className="card">
          <a className="btn secondary" href={courseOutlineLinks(course)[0].url}
            target="_blank" rel="noreferrer">學校課程大綱 ↗</a>
          <span className="muted small" style={{ marginLeft: 8 }}>
            最近開課學期 {courseOutlineLinks(course)[0].semester}・課號 {courseOutlineLinks(course)[0].courseNo}
          </span>
          {courseOutlineLinks(course).length > 1 && (
            <p className="small" style={{ margin: "10px 0 0" }}>
              其他班別課號大綱：
              {courseOutlineLinks(course).slice(1).map((l) => (
                <a key={l.courseNo} href={l.url} target="_blank" rel="noreferrer"
                  className="outline-link" style={{ marginRight: 10 }}>{l.courseNo} ↗</a>
              ))}
            </p>
          )}
        </div>
      )}
      {grades.total > 0 && (
        <div className="card">
          <b>修課成績分布</b>
          <span className="muted small">
            （{grades.total} 筆有填成績
            {grades.externalCount > 0 ? `：站內 ${grades.siteCount}・外部參考 ${grades.externalCount}` : ""}）
          </span>
          <p style={{ margin: "8px 0 0" }}>
            <span className="badges">
              {grades.rows.map((r) => (
                <span key={r.grade} className="badge">{r.grade} × {r.count}</span>
              ))}
            </span>
          </p>
        </div>
      )}
      <details>
        <summary>課程資訊</summary>
        <p className="small">
          課號 {course.courseNos?.join("、") ?? course.courseNo}・{course.credit ?? "—"} 學分・{course.compulsoryMixed ? "部分單位必修" : course.compulsory ? "必修" : "選修"}
          {course.semesters?.length ? <>・開課學期 {course.semesters.join("、")}</> : course.semester && <>・學期 {course.semester}</>}
          {course.room && <>・教室 {course.room}</>}
          {course.english && <>・英語授課</>}
          {course.tags?.length ? <>・{course.tags.join("、")}</> : null}
          {course.remarks && <><br />備註：{course.remarks}</>}
        </p>
      </details>
      {ext.count > 0 && !invite.allowed && (
        <div className="card">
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
      <ScheduleAddCard courseId={course.id} />
      <p><Link className="btn" href={`/post?course=${encodeURIComponent(course.id)}`}>我也要評分</Link></p>
      </div>
      <div className="detail-main">
      <h2>評價與心得</h2>
      {feed.length === 0 && <p className="muted">還沒有評價，來當第一個推的人。</p>}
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
      {shown < feed.length && <button className="btn secondary" onClick={() => setShown(shown + PAGE)}>載入更多評價</button>}
      <InviteRedeemInline invite={invite} />
      </div>
      </div>
    </div>
  );
}
