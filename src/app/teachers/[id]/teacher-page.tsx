"use client";
import Link from "next/link";
import { useAppData, toggleFav } from "@/lib/store";
import { aggregate, countLabel, fmt } from "@/lib/aggregate";
import { CourseCard, ScoreBadges } from "@/components/ui";
import { BackButton } from "@/components/back";
import { usePathParam } from "@/lib/routeParam";

export default function TeacherPage() {
  const teacher = usePathParam(1) ?? "";
  const data = useAppData();
  const courses = data.courses.filter((c) => c.teacher === teacher);
  const reviews = data.reviews.filter((r) => r.teacher === teacher);
  const courseIds = new Set(courses.map((c) => c.id));
  const external = data.externalScores.filter((s) => s.courseId != null && courseIds.has(s.courseId));
  const a = aggregate(reviews, external); // 老師綜合分：所有課程所有筆（站內+外部參考）推分直接平均

  if (data.loading) return <div><BackButton /><p className="muted">載入中…</p></div>;
  return (
    <div>
      <BackButton />
      <h1>{teacher}</h1>
      <div className="card row between">
        <div>
          <ScoreBadges a={a} />
          <div className="muted small" style={{ marginTop: 6 }}>{countLabel(a)}・{courses.length} 門課</div>
        </div>
        <div className="push-score">
          <div className="push-num">{fmt(a.push)}</div>
          <div className="muted small">老師綜合分（推）</div>
        </div>
      </div>
      <h2>開過的課程</h2>
      {courses.length === 0 && <p className="muted">目錄中找不到這位老師的課程。</p>}
      <div className="card-grid">
      {courses.map((c) => (
        <CourseCard key={c.id} course={c}
          a={aggregate(data.reviews.filter((r) => r.courseId === c.id), data.externalByCourse.get(c.id) ?? [])}
          fav={data.favs.has(c.id)} onFav={() => { toggleFav(c.id); data.refreshLocal(); }} />
      ))}
      </div>
      <p><Link href="/rankings">看老師排行榜 →</Link></p>
    </div>
  );
}
