"use client";
import { useMemo } from "react";
import { useSessionState } from "@/lib/navState";
import { useAppData } from "@/lib/store";
import { aggregateByCourse, aggregateByTeacher, countLabel, fmt } from "@/lib/aggregate";
import { RANKING_MIN_REVIEWS } from "@/lib/types";
import { BackButton } from "@/components/back";
import { OutlineLink } from "@/components/ui";

const TOP_N = 50;

export default function Rankings() {
  const data = useAppData();
  const [tab, setTab] = useSessionState<"courses" | "teachers">("rankings-tab", "courses");

  // 課程/老師排行各算一次並 memoize：切換分頁只切顯示，不重算、不重新 fetch。
  // 聚合用一次遍歷建索引（aggregateByCourse/aggregateByTeacher），
  // 不再每門課/每位老師掃全目錄（9,515 門 × 2,092 位老師）。
  const courseRows = useMemo(() => {
    const byCourse = aggregateByCourse(data.reviews, data.externalByCourse);
    const courseById = new Map(data.courses.map((c, i) => [c.id, { c, i }]));
    return [...byCourse.entries()]
      .filter(([, a]) => a.count >= RANKING_MIN_REVIEWS)
      .flatMap(([id, a]) => {
        const hit = courseById.get(id);
        return hit ? [{ c: hit.c, a, i: hit.i }] : [];
      })
      .sort((x, y) => (y.a.push ?? 0) - (x.a.push ?? 0) || y.a.count - x.a.count || y.a.likes - x.a.likes || x.i - y.i)
      .slice(0, TOP_N);
  }, [data.courses, data.reviews, data.externalByCourse]);

  const teacherRows = useMemo(() => {
    const byTeacher = aggregateByTeacher(data.courses, data.reviews, data.externalScores);
    const teacherOrder = new Map<string, number>();
    for (const c of data.courses) if (!teacherOrder.has(c.teacher)) teacherOrder.set(c.teacher, teacherOrder.size);
    return [...byTeacher.entries()]
      .filter(([, a]) => a.count >= RANKING_MIN_REVIEWS)
      .map(([t, a]) => ({ t, a, i: teacherOrder.get(t) ?? 0 }))
      .sort((x, y) => (y.a.push ?? 0) - (x.a.push ?? 0) || y.a.count - x.a.count || y.a.likes - x.a.likes || x.i - y.i)
      .slice(0, TOP_N);
  }, [data.courses, data.reviews, data.externalScores]);

  const rows = tab === "courses" ? courseRows : teacherRows;

  return (
    <div>
      <BackButton />
      <h1>排行榜</h1>
      <p className="muted small">至少 {RANKING_MIN_REVIEWS} 筆才進榜（站內評價與外部參考合併計算），依推分排序。</p>
      <div className="tabs">
        <button className={tab === "courses" ? "tab active" : "tab"} onClick={() => setTab("courses")}>課程推分榜</button>
        <button className={tab === "teachers" ? "tab active" : "tab"} onClick={() => setTab("teachers")}>老師推分榜</button>
      </div>
      {data.loading ? (
        <p className="muted">排行榜載入中…</p>
      ) : (
        <>
          <div className="rank-grid">
            {tab === "courses" && courseRows.map(({ c, a }, i) => (
              <div key={c.id} className="rank-row">
                <span style={{ minWidth: 0 }}>
                  <a href={`/courses/${encodeURIComponent(c.id)}/`}>
                    <b>{i + 1}.</b> {c.nameZh}<span className="muted small">・{c.teacher}・{countLabel(a)}</span>
                  </a>{" "}
                  <OutlineLink course={c} label="大綱 ↗" />
                </span>
                <span className="push-num" style={{ fontSize: 22 }}>{fmt(a.push)}</span>
              </div>
            ))}
            {tab === "teachers" && teacherRows.map(({ t, a }, i) => (
              <a key={t} href={`/teachers/${encodeURIComponent(t)}/`} className="rank-row">
                <span><b>{i + 1}.</b> {t}<span className="muted small">・{countLabel(a)}</span></span>
                <span className="push-num" style={{ fontSize: 22 }}>{fmt(a.push)}</span>
              </a>
            ))}
          </div>
          {rows.length === 0 && (
            <p className="muted">還沒有達到 {RANKING_MIN_REVIEWS} 筆的項目。</p>
          )}
        </>
      )}
    </div>
  );
}
