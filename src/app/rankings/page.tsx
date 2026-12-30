"use client";
import { useState } from "react";
import Link from "next/link";
import { useAppData } from "@/lib/store";
import { aggregate, countLabel, fmt } from "@/lib/aggregate";
import { RANKING_MIN_REVIEWS } from "@/lib/types";

export default function Rankings() {
  const data = useAppData();
  const [tab, setTab] = useState<"courses" | "teachers">("courses");

  // 免費版即時計算：排行榜由站內評價 + 外部參考合併計算（無快照），門檻用合併筆數
  const courseRows = data.courses
    .map((c) => ({ c, a: aggregate(
      data.reviews.filter((r) => r.courseId === c.id),
      data.externalByCourse.get(c.id) ?? [],
    ) }))
    .filter((x) => x.a.count >= RANKING_MIN_REVIEWS)
    .sort((x, y) => (y.a.push ?? 0) - (x.a.push ?? 0) || y.a.count - x.a.count || y.a.likes - x.a.likes);

  const teacherNames = [...new Set(data.courses.map((c) => c.teacher))];
  const teacherRows = teacherNames
    .map((t) => {
      const ids = new Set(data.courses.filter((c) => c.teacher === t).map((c) => c.id));
      return { t, a: aggregate(
        data.reviews.filter((r) => r.teacher === t),
        data.externalScores.filter((s) => s.courseId != null && ids.has(s.courseId)),
      ) };
    })
    .filter((x) => x.a.count >= RANKING_MIN_REVIEWS)
    .sort((x, y) => (y.a.push ?? 0) - (x.a.push ?? 0) || y.a.count - x.a.count || y.a.likes - x.a.likes);

  return (
    <div>
      <h1>排行榜</h1>
      <p className="muted small">至少 {RANKING_MIN_REVIEWS} 筆才進榜（站內評價與外部參考合併計算），依推分排序。</p>
      <div className="tabs">
        <button className={tab === "courses" ? "tab active" : "tab"} onClick={() => setTab("courses")}>課程推分榜</button>
        <button className={tab === "teachers" ? "tab active" : "tab"} onClick={() => setTab("teachers")}>老師推分榜</button>
      </div>
      <div className="rank-grid">
      {tab === "courses" && courseRows.map(({ c, a }, i) => (
        <a key={c.id} href={`/courses/${encodeURIComponent(c.id)}/`} className="rank-row">
          <span><b>{i + 1}.</b> {c.nameZh}<span className="muted small">・{c.teacher}・{countLabel(a)}</span></span>
          <span className="push-num" style={{ fontSize: 22 }}>{fmt(a.push)}</span>
        </a>
      ))}
      {tab === "teachers" && teacherRows.map(({ t, a }, i) => (
        <a key={t} href={`/teachers/${encodeURIComponent(t)}/`} className="rank-row">
          <span><b>{i + 1}.</b> {t}<span className="muted small">・{countLabel(a)}</span></span>
          <span className="push-num" style={{ fontSize: 22 }}>{fmt(a.push)}</span>
        </a>
      ))}
      </div>
      {((tab === "courses" && courseRows.length === 0) || (tab === "teachers" && teacherRows.length === 0)) && (
        <p className="muted">還沒有達到 {RANKING_MIN_REVIEWS} 筆的項目。</p>
      )}
    </div>
  );
}
