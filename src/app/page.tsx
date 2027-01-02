"use client";
import { useMemo } from "react";
import { useSessionState } from "@/lib/navState";
import Link from "next/link";
import { useAppData, toggleFav, toggleLike, reportReview } from "@/lib/store";
import { aggregateByCourse, EMPTY_AGGREGATE, hotScore } from "@/lib/aggregate";
import { CourseCard, ReviewCard, showToast } from "@/components/ui";
import { useInviteNotes, noteAsReview, InviteRedeemInline } from "@/components/invite";

export default function Home() {
  const data = useAppData();
  const invite = useInviteNotes();
  const [q, setQ] = useSessionState("home-q", "");
  // 有邀請權限時課程卡顯示最新心得摘要（外部匯入/站內同樣式）；無權限不顯示
  const previewOf = (courseId: string) => {
    if (!invite.allowed) return undefined;
    const note = invite.notesByCourse.get(courseId)?.[0];
    if (note?.text) return note.text;
    const r = data.reviews.find((x) => x.courseId === courseId && x.status === "published" && x.hasText);
    return r ? invite.withText(r).text : undefined;
  };
  // 一次遍歷建索引，只聚合有評價的課程；不再 9,515 門逐門 filter
  const byCourse = useMemo(
    () => aggregateByCourse(data.reviews, data.externalByCourse),
    [data.reviews, data.externalByCourse],
  );
  const courseById = useMemo(() => new Map(data.courses.map((c) => [c.id, c])), [data.courses]);

  const results = useMemo(() => {
    const kw = q.trim();
    return kw ? data.courses.filter((c) => (c.nameZh + c.teacher + (c.depts ?? [c.dept]).join("")).includes(kw)).slice(0, 20) : [];
  }, [data.courses, q]);
  // 免費版即時計算：熱門課程由站內評價 + 外部參考合併筆數/分數算（無快照）
  const hot = useMemo(() => [...byCourse.entries()]
    .filter(([, a]) => a.count > 0)
    .flatMap(([id, a]) => {
      const c = courseById.get(id);
      return c ? [{ c, a }] : [];
    })
    .sort((x, y) => hotScore(y.a, data.favs.has(y.c.id) ? 1 : 0) - hotScore(x.a, data.favs.has(x.c.id) ? 1 : 0)
      || (y.a.push ?? -1) - (x.a.push ?? -1))
    .slice(0, 12), [byCourse, courseById, data.favs]);
  // 最新心得：有邀請權限時外部匯入心得同卡片混入；無權限只有站內評價
  const latest = useMemo(() => [
    ...data.reviews.filter((r) => r.status === "published")
      .map((r) => ({ kind: "site" as const, r: invite.withText(r), at: r.createdAt })),
    ...(invite.allowed ? invite.notes.filter((n) => n.courseId)
      .map((n) => ({ kind: "external" as const, n, r: noteAsReview(n), at: n.createdAt })) : []),
  ].sort((a, b) => Number(Boolean(b.r.text)) - Number(Boolean(a.r.text)) || b.at - a.at)
    .slice(0, 3), [data.reviews, invite.allowed, invite.notes, invite.reviewTextsById]);

  return (
    <div>
      <section className="hero">
      <h1>選課前，先看學長姐怎麼推</h1>
      <input placeholder="搜尋課名或老師…" value={q} onChange={(e) => setQ(e.target.value)} />
      <p className="small"><Link href="/courses" style={{ color: "#c2255c", fontWeight: 700 }}>進階搜尋 →</Link>
        <span className="muted"> 依系所、必選修、分數篩選排序</span></p>
      <p><Link className="btn" href="/schedule">排課系統：看推分排課表 →</Link></p>
      {data.catalogSource === "sample" && !data.loading && (
        <p className="demo-tag">目前為範例目錄與示範評價；執行 npm run sync:catalog 可載入真實課程目錄</p>
      )}
      </section>
      {q.trim() && (
        <>
          <h2>搜尋結果</h2>
          {results.length === 0 && <p className="muted">找不到符合的課程。</p>}
          <div className="card-grid">
          {results.map((c) => (
            <CourseCard key={c.id} course={c} a={byCourse.get(c.id) ?? EMPTY_AGGREGATE} fav={data.favs.has(c.id)}
              preview={previewOf(c.id)}
              onFav={() => { toggleFav(c.id); data.refreshLocal(); }} />
          ))}
          </div>
        </>
      )}
      <h2>熱門課程</h2>
      <p className="small muted">平均分合併站內評價與管理員匯入的外部參考分數（只存分數與來源連結），卡片會標示筆數組成。</p>
      {data.externalError && <p className="demo-tag">{data.externalError}</p>}
      {!data.loading && hot.length === 0 && <p className="muted">還沒有評價，來當第一個評分的人。</p>}
      <div className="card-grid">
      {hot.map(({ c, a }) => (
        <CourseCard key={c.id} course={c} a={a} fav={data.favs.has(c.id)}
          preview={previewOf(c.id)}
          onFav={() => { toggleFav(c.id); data.refreshLocal(); }} />
      ))}
      </div>
      <h2>最新心得</h2>
      <div className="review-grid">
      {latest.map((item) => (
        <div key={item.r.id}>
          <p className="small muted" style={{ marginBottom: 4 }}>
            <a href={`/courses/${encodeURIComponent(item.r.courseId)}/`}><b>{item.r.courseName}</b>・{item.r.teacher}</a>
          </p>
          {item.kind === "external" ? (
            <ReviewCard r={item.r} liked={false} reported={false} onLike={() => {}} onReport={() => {}}
              source={{ label: item.n.sourceLabel, url: item.n.sourceUrl, semester: item.n.semester,
            noScore: item.n.sweet == null && item.n.cool == null && (item.n.content ?? null) == null && item.n.push == null,
            adminOnly: item.n.adminOnly === true }} />
          ) : (
            <ReviewCard r={item.r} locked={!invite.allowed} liked={data.likes.has(item.r.id)} reported={data.reports.has(item.r.id)}
              onLike={async () => { await toggleLike(item.r, data.reviews, data.likes.has(item.r.id)); data.refresh(); }}
              onReport={async () => { await reportReview(item.r, data.reviews, "其他"); data.refresh(); showToast("已送出檢舉，謝謝你"); }} />
          )}
        </div>
      ))}
      </div>
      <InviteRedeemInline invite={invite} />
      <p><Link href="/rankings" style={{ color: "#c2255c", fontWeight: 700 }}>看課程與老師排行榜 →</Link></p>
    </div>
  );
}
