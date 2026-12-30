"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useAppData, toggleFav, toggleLike, reportReview } from "@/lib/store";
import { aggregate, hotScore } from "@/lib/aggregate";
import { CourseCard, ReviewCard, showToast } from "@/components/ui";

export default function Home() {
  const data = useAppData();
  const [q, setQ] = useState("");
  const byCourse = useMemo(() => {
    const m = new Map<string, ReturnType<typeof aggregate>>();
    for (const c of data.courses) m.set(c.id, aggregate(data.reviews.filter((r) => r.courseId === c.id)));
    return m;
  }, [data.courses, data.reviews]);

  const results = q.trim()
    ? data.courses.filter((c) => (c.nameZh + c.teacher + c.dept).includes(q.trim())).slice(0, 20)
    : [];
  // 免費版即時計算：熱門課程與最新心得直接由 reviews 算（無快照）
  const hot = [...data.courses]
    .filter((c) => (byCourse.get(c.id)?.count ?? 0) > 0)
    .sort((a, b) => hotScore(byCourse.get(b.id)!, data.favs.has(b.id) ? 1 : 0) - hotScore(byCourse.get(a.id)!, data.favs.has(a.id) ? 1 : 0))
    .slice(0, 3);
  const hotAgg = (id: string) => byCourse.get(id)!;
  // 外部參考熱門：匯入分數的課程依筆數、推分排序，與站內熱門分開呈現、不混算平均。
  // 已在站內熱門出現的課程不重複列。
  const hotIds = new Set(hot.map((c) => c.id));
  const externalHot = data.courses
    .filter((c) => !hotIds.has(c.id) && (data.externalByCourse.get(c.id)?.count ?? 0) > 0)
    .sort((a, b) => {
      const ea = data.externalByCourse.get(a.id)!;
      const eb = data.externalByCourse.get(b.id)!;
      return eb.count - ea.count || (eb.push ?? -1) - (ea.push ?? -1);
    })
    .slice(0, 12);
  const latest = data.reviews
    .filter((r) => r.status === "published")
    .sort((a, b) => Number(Boolean(b.text)) - Number(Boolean(a.text)) || b.createdAt - a.createdAt)
    .slice(0, 3);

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
            <CourseCard key={c.id} course={c} a={byCourse.get(c.id)!} ext={data.externalByCourse.get(c.id)} fav={data.favs.has(c.id)}
              onFav={() => { toggleFav(c.id); data.refresh(); }} />
          ))}
          </div>
        </>
      )}
      <h2>熱門課程</h2>
      {!data.loading && hot.length === 0 && <p className="muted">站內還沒有評價，來當第一個評分的人。</p>}
      <div className="card-grid">
      {hot.map((c) => (
        <CourseCard key={c.id} course={c} a={hotAgg(c.id)} ext={data.externalByCourse.get(c.id)} fav={data.favs.has(c.id)}
          onFav={() => { toggleFav(c.id); data.refresh(); }} />
      ))}
      </div>
      <h2>外部參考熱門</h2>
      <p className="small muted">管理員匯入的外部參考分數（只存分數與來源連結），與站內評價分開計算，不計入平均與排行榜。</p>
      {data.externalError && <p className="demo-tag">{data.externalError}</p>}
      {!data.loading && !data.externalError && externalHot.length === 0 && (
        <p className="muted">目前還沒有外部參考分數。</p>
      )}
      <div className="card-grid">
      {externalHot.map((c) => (
        <CourseCard key={c.id} course={c} a={byCourse.get(c.id)!} ext={data.externalByCourse.get(c.id)} fav={data.favs.has(c.id)}
          onFav={() => { toggleFav(c.id); data.refresh(); }} />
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
