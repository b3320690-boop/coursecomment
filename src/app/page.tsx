"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useAppData, toggleFav, toggleLike, reportReview } from "@/lib/store";
import { aggregateByCourse, EMPTY_AGGREGATE, hotScore } from "@/lib/aggregate";
import { CourseCard, ReviewCard, showToast } from "@/components/ui";

export default function Home() {
  const data = useAppData();
  const [q, setQ] = useState("");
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
  const latest = useMemo(() => data.reviews
    .filter((r) => r.status === "published")
    .sort((a, b) => Number(Boolean(b.text)) - Number(Boolean(a.text)) || b.createdAt - a.createdAt)
    .slice(0, 3), [data.reviews]);

  return (
    <div>
      <section className="hero">
      <h1>選課前，先看學長姐怎麼推</h1>
      <input placeholder="搜尋課名或老師…" value={q} onChange={(e) => setQ(e.target.value)} />
      <p className="small"><Link href="/courses" style={{ color: "#c2255c", fontWeight: 700 }}>進階搜尋 →</Link>
        <span className="muted"> 依系所、必選修、分數篩選排序</span></p>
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
          onFav={() => { toggleFav(c.id); data.refreshLocal(); }} />
      ))}
      </div>
      <h2>最新心得</h2>
      <div className="review-grid">
      {latest.map((r) => (
        <div key={r.id}>
          <p className="small muted" style={{ marginBottom: 4 }}>
            <a href={`/courses/${encodeURIComponent(r.courseId)}/`}><b>{r.courseName}</b>・{r.teacher}</a>
          </p>
          <ReviewCard r={r} liked={data.likes.has(r.id)} reported={data.reports.has(r.id)}
            onLike={async () => { await toggleLike(r, data.reviews, data.likes.has(r.id)); data.refresh(); }}
            onReport={async () => { await reportReview(r, data.reviews, "其他"); data.refresh(); showToast("已送出檢舉，謝謝你"); }} />
        </div>
      ))}
      </div>
      <p><Link href="/rankings" style={{ color: "#c2255c", fontWeight: 700 }}>看課程與老師排行榜 →</Link></p>
    </div>
  );
}
