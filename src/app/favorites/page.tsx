"use client";
import { useAppData, toggleFav } from "@/lib/store";
import { aggregate } from "@/lib/aggregate";
import { CourseCard } from "@/components/ui";
import { BackButton } from "@/components/back";

export default function Favorites() {
  const data = useAppData();
  const list = data.courses.filter((c) => data.favs.has(c.id));
  return (
    <div>
      <BackButton />
      <h1>我的收藏</h1>
      <p className="muted small">收藏存在這台裝置，不用登入。</p>
      {list.length === 0 && <p className="muted">還沒有收藏的課程，在課程卡片按 ☆ 即可收藏。</p>}
      <div className="card-grid">
      {list.map((c) => (
        <CourseCard key={c.id} course={c} a={aggregate(data.reviews.filter((r) => r.courseId === c.id), data.externalByCourse.get(c.id) ?? [])}
          fav onFav={() => { toggleFav(c.id); data.refreshLocal(); }} />
      ))}
      </div>
    </div>
  );
}
