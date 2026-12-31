"use client";
import { useMemo } from "react";
import { useSessionState } from "@/lib/navState";
import { useAppData } from "@/lib/store";
import { aggregateByCourse, aggregateByTeacher, countLabel, fmt, EMPTY_AGGREGATE } from "@/lib/aggregate";
import { RANKING_MIN_REVIEWS, deptLabel, type Aggregate, type Course } from "@/lib/types";
import { BackButton } from "@/components/back";
import { OutlineLink } from "@/components/ui";

const TOP_N = 50;
/** 老師榜每列最多直接顯示幾門課程，其餘連到老師頁看全部。 */
const TEACHER_COURSES_SHOWN = 5;
/** 手機版只顯示前幾門有評價課程，避免每列太長。 */
const TEACHER_COURSES_SHOWN_MOBILE = 2;

type TeacherCourse = { c: Course; a: Aggregate };

function TeacherCourses({ teacher, courses }: { teacher: string; courses: TeacherCourse[] }) {
  const ratedCourses = courses.filter(({ a }) => a.count > 0);
  const mobileShown = Math.min(TEACHER_COURSES_SHOWN_MOBILE, ratedCourses.length);
  return (
    <span className="rank-teacher-courses">
      {courses.slice(0, TEACHER_COURSES_SHOWN).map(({ c, a: ca }) => {
        const ratedIdx = ratedCourses.findIndex((x) => x.c.id === c.id);
        const mobileVisible = ratedIdx >= 0 && ratedIdx < TEACHER_COURSES_SHOWN_MOBILE;
        return (
          <a
            key={c.id}
            className={`rank-course-chip${mobileVisible ? "" : " rank-course-chip-desktop-only"}`}
            href={`/courses/${encodeURIComponent(c.id)}/`}
          >
            {c.nameZh}
            {ca.count > 0 && <b className="rank-course-push">推 {fmt(ca.push)}</b>}
          </a>
        );
      })}
      {courses.length > TEACHER_COURSES_SHOWN && (
        <a className="rank-more rank-more-desktop" href={`/teachers/${encodeURIComponent(teacher)}/`}>
          更多 {courses.length - TEACHER_COURSES_SHOWN} 門 →
        </a>
      )}
      {courses.length > mobileShown && (
        <a className="rank-more rank-more-mobile" href={`/teachers/${encodeURIComponent(teacher)}/`}>
          更多 {courses.length - mobileShown} 門 →
        </a>
      )}
    </span>
  );
}

export default function Rankings() {
  const data = useAppData();
  const [tab, setTab] = useSessionState<"courses" | "teachers">("rankings-tab", "courses");

  // 課程/老師排行各算一次並 memoize：切換分頁只切顯示，不重算、不重新 fetch。
  // 聚合用一次遍歷建索引（aggregateByCourse/aggregateByTeacher），
  // 不再每門課/每位老師掃全目錄。
  const byCourse = useMemo(
    () => aggregateByCourse(data.reviews, data.externalByCourse),
    [data.reviews, data.externalByCourse],
  );

  const courseRows = useMemo(() => {
    const courseById = new Map(data.courses.map((c, i) => [c.id, { c, i }]));
    return [...byCourse.entries()]
      .filter(([, a]) => a.count >= RANKING_MIN_REVIEWS)
      .flatMap(([id, a]) => {
        const hit = courseById.get(id);
        return hit ? [{ c: hit.c, a, i: hit.i }] : [];
      })
      .sort((x, y) => (y.a.push ?? 0) - (x.a.push ?? 0) || y.a.count - x.a.count || y.a.likes - x.a.likes || x.i - y.i)
      .slice(0, TOP_N);
  }, [data.courses, byCourse]);

  const teacherRows = useMemo(() => {
    const byTeacher = aggregateByTeacher(data.courses, data.reviews, data.externalScores);
    // 每位老師開的課程（目錄老師字串完全相同者；合開組合視為同一組老師）。
    const coursesByTeacher = new Map<string, TeacherCourse[]>();
    for (const c of data.courses) {
      const entry = { c, a: byCourse.get(c.id) ?? EMPTY_AGGREGATE };
      const arr = coursesByTeacher.get(c.teacher);
      if (arr) arr.push(entry); else coursesByTeacher.set(c.teacher, [entry]);
    }
    for (const arr of coursesByTeacher.values()) {
      // 有評價的優先（推分高到低、筆數多到少），沒評價的依最近開課學期新到舊。
      arr.sort((x, y) =>
        (y.a.count > 0 ? 1 : 0) - (x.a.count > 0 ? 1 : 0) ||
        (y.a.push ?? 0) - (x.a.push ?? 0) ||
        y.a.count - x.a.count ||
        (y.c.semester ?? "").localeCompare(x.c.semester ?? "") ||
        x.c.nameZh.localeCompare(y.c.nameZh, "zh-TW"),
      );
    }
    const teacherOrder = new Map<string, number>();
    for (const c of data.courses) if (!teacherOrder.has(c.teacher)) teacherOrder.set(c.teacher, teacherOrder.size);
    return [...byTeacher.entries()]
      .filter(([, a]) => a.count >= RANKING_MIN_REVIEWS)
      .map(([t, a]) => ({ t, a, i: teacherOrder.get(t) ?? 0, courses: coursesByTeacher.get(t) ?? [] }))
      .sort((x, y) => (y.a.push ?? 0) - (x.a.push ?? 0) || y.a.count - x.a.count || y.a.likes - x.a.likes || x.i - y.i)
      .slice(0, TOP_N);
  }, [data.courses, data.reviews, data.externalScores, byCourse]);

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
          <div className="rank-list">
            {tab === "courses" && courseRows.map(({ c, a }, i) => (
              <div key={c.id} className="rank-item">
                <span className="rank-no">{i + 1}</span>
                <span className="rank-main">
                  <a className="rank-name" href={`/courses/${encodeURIComponent(c.id)}/`}>{c.nameZh}</a>
                  <span className="rank-meta muted small">
                    {c.teacher}・{deptLabel(c)}・{countLabel(a)}{" "}
                    <OutlineLink course={c} label="大綱 ↗" />
                  </span>
                </span>
                <span className="push-num rank-push">{fmt(a.push)}</span>
              </div>
            ))}
            {tab === "teachers" && teacherRows.map(({ t, a, courses }, i) => (
              <div key={t} className="rank-item">
                <span className="rank-no">{i + 1}</span>
                <span className="rank-main">
                  <span className="rank-teacher-line">
                    <a className="rank-name" href={`/teachers/${encodeURIComponent(t)}/`}>{t}</a>
                    <span className="rank-meta muted small">{countLabel(a)}</span>
                    {courses.length > 0 && <TeacherCourses teacher={t} courses={courses} />}
                  </span>
                </span>
                <span className="push-num rank-push">{fmt(a.push)}</span>
              </div>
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
