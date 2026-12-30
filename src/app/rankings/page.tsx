"use client";
import { useState } from "react";
import Link from "next/link";
import { useAppData } from "@/lib/store";
import { aggregate, fmt } from "@/lib/aggregate";
import { RANKING_MIN_REVIEWS } from "@/lib/types";

export default function Rankings() {
  const data = useAppData();
  const [tab, setTab] = useState<"courses" | "teachers">("courses");

  // 免費版即時計算：排行榜直接由 reviews 算（無快照）
  const courseRows = data.courses
    .map((c) => ({ c, a: aggregate(data.reviews.filter((r) => r.courseId === c.id)) }))
    .filter((x) => x.a.count >= RANKING_MIN_REVIEWS)
    .sort((x, y) => (y.a.push ?? 0) - (x.a.push ?? 0) || y.a.count - x.a.count || y.a.likes - x.a.likes);

  const teacherNames = [...new Set(data.courses.map((c) => c.teacher))];
  const teacherRows = teacherNames
    .map((t) => ({ t, a: aggregate(data.reviews.filter((r) => r.teacher === t)) }))
    .filter((x) => x.a.count >= RANKING_MIN_REVIEWS)
    .sort((x, y) => (y.a.push ?? 0) - (x.a.push ?? 0) || y.a.count - x.a.count || y.a.likes - x.a.likes);

  return (
    <div>
      <h1>排行榜</h1>
      <p className="muted small">至少 {RANKING_MIN_REVIEWS} 則評價才進榜，依推分排序。</p>
      <div className="tabs">
        <button className={tab === "courses" ? "tab active" : "tab"} onClick={() => setTab("courses")}>課程推分榜</button>
        <button className={tab === "teachers" ? "tab active" : "tab"} onClick={() => setTab("teachers")}>老師推分榜</button>
      </div>
      <div className="rank-grid">
      {tab === "courses" && courseRows.map(({ c, a }, i) => (
        <a key={c.id} href={`/courses/${encodeURIComponent(c.id)}/`} className="rank-row">
          <span><b>{i + 1}.</b> {c.nameZh}<span className="muted small">・{c.teacher}・{a.count} 則</span></span>
          <span className="push-num" style={{ fontSize: 22 }}>{fmt(a.push)}</span>
        </a>
      ))}
      {tab === "teachers" && teacherRows.map(({ t, a }, i) => (
        <a key={t} href={`/teachers/${encodeURIComponent(t)}/`} className="rank-row">
          <span><b>{i + 1}.</b> {t}<span className="muted small">・{a.count} 則評價</span></span>
          <span className="push-num" style={{ fontSize: 22 }}>{fmt(a.push)}</span>
        </a>
      ))}
      </div>
      {((tab === "courses" && courseRows.length === 0) || (tab === "teachers" && teacherRows.length === 0)) && (
        <p className="muted">還沒有達到 {RANKING_MIN_REVIEWS} 則評價的項目。</p>
      )}
    </div>
  );
}
