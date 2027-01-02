"use client";
import { useEffect, useMemo, useState } from "react";
import { useSessionState } from "@/lib/navState";
import { useAppData } from "@/lib/store";
import { aggregateByCourse, aggregateByTeacher, countLabel, fmt, EMPTY_AGGREGATE } from "@/lib/aggregate";
import { RANKING_MIN_REVIEWS, deptLabel, type Aggregate, type Course } from "@/lib/types";
import { BackButton } from "@/components/back";
import { OutlineLink } from "@/components/ui";
import { DeptCombobox } from "@/components/dept-combobox";

/** 分頁載入每批筆數：只是渲染分批，不是上限，全部符合者都能載入顯示。 */
const PAGE_SIZE = 50;
/** 老師榜每列最多直接顯示幾門課程，其餘連到老師頁看全部。 */
const TEACHER_COURSES_SHOWN = 5;
/** 手機版只顯示前幾門有評價課程，避免每列太長。 */
const TEACHER_COURSES_SHOWN_MOBILE = 2;

type TeacherCourse = { c: Course; a: Aggregate };
type SortKey = "push" | "count" | "sweet" | "easy" | "content";

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "push", label: "推分高到低" },
  { value: "count", label: "評價筆數多到少" },
  { value: "sweet", label: "甜分高到低" },
  { value: "easy", label: "涼分高到低" },
  { value: "content", label: "料分高到低" },
];

/** 依選定排序比較聚合分數；同分以筆數、按讚、原順序穩定排序。 */
function compareAgg(sort: SortKey, x: Aggregate, y: Aggregate, xi: number, yi: number) {
  const primary = sort === "count" ? y.count - x.count : (y[sort] ?? -1) - (x[sort] ?? -1);
  return primary || (y.push ?? 0) - (x.push ?? 0) || y.count - x.count || y.likes - x.likes || xi - yi;
}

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
  const [tab, setTabState] = useSessionState<"courses" | "teachers">("rankings-tab", "courses");
  // 篩選狀態保存於 session，返回排行榜時還原；shown 是已載入顯示筆數（分頁，非上限）
  const [filters, setFilters] = useSessionState("rankings-filters", {
    q: "", dept: "", compulsory: "", minPush: "", minCount: String(RANKING_MIN_REVIEWS),
    sort: "push" as SortKey, shown: PAGE_SIZE,
  });
  const { q, dept, compulsory, minPush, minCount, sort, shown } = filters;
  const [filtersOpen, setFiltersOpen] = useState(false);
  // 桌機預設展開篩選，手機維持收合（搜尋框常駐）
  useEffect(() => { if (window.innerWidth >= 1024) setFiltersOpen(true); }, []);

  const patch = (p: Partial<typeof filters>) => setFilters({ ...filters, ...p, shown: PAGE_SIZE });
  const setTab = (t: "courses" | "teachers") => { setTabState(t); setFilters({ ...filters, shown: PAGE_SIZE }); };
  const clearFilters = () => setFilters({
    q: "", dept: "", compulsory: "", minPush: "", minCount: String(RANKING_MIN_REVIEWS),
    sort: "push", shown: PAGE_SIZE,
  });
  const hasActiveFilter = !!(q.trim() || dept || compulsory || minPush ||
    minCount !== String(RANKING_MIN_REVIEWS) || sort !== "push");

  const depts = useMemo(
    () => [...new Set(data.courses.flatMap((c) => c.depts ?? [c.dept]))].sort(),
    [data.courses],
  );

  // 課程/老師聚合各算一次並 memoize：切換分頁與篩選只重新過濾排序，不重算、不重新 fetch。
  const byCourse = useMemo(
    () => aggregateByCourse(data.reviews, data.externalByCourse),
    [data.reviews, data.externalByCourse],
  );

  const minCountNum = Math.max(1, Number(minCount) || RANKING_MIN_REVIEWS);
  const minPushNum = minPush ? Number(minPush) : null;
  const kw = q.trim().toLowerCase();
  const passAgg = (a: Aggregate) =>
    a.count >= minCountNum && (minPushNum == null || (a.push != null && a.push >= minPushNum));

  const courseRows = useMemo(() => {
    const courseById = new Map(data.courses.map((c, i) => [c.id, { c, i }]));
    return [...byCourse.entries()]
      .filter(([, a]) => passAgg(a))
      .flatMap(([id, a]) => {
        const hit = courseById.get(id);
        return hit ? [{ c: hit.c, a, i: hit.i }] : [];
      })
      .filter(({ c }) => !dept || (c.depts ?? [c.dept]).includes(dept))
      .filter(({ c }) => compulsory === "" || c.compulsoryMixed || c.compulsory === (compulsory === "true"))
      .filter(({ c }) => !kw ||
        (c.nameZh + (c.nameEn ?? "") + c.teacher + (c.depts ?? [c.dept]).join("")).toLowerCase().includes(kw))
      .sort((x, y) => compareAgg(sort, x.a, y.a, x.i, y.i));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.courses, byCourse, dept, compulsory, kw, sort, minCountNum, minPushNum]);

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
      .filter(([, a]) => passAgg(a))
      .map(([t, a]) => {
        const courses = coursesByTeacher.get(t) ?? [];
        const teacherDepts = [...new Set(courses.flatMap(({ c }) => c.depts ?? [c.dept]))];
        return { t, a, i: teacherOrder.get(t) ?? 0, courses, teacherDepts };
      })
      .filter(({ teacherDepts }) => !dept || teacherDepts.includes(dept))
      .filter(({ t, courses, teacherDepts }) => !kw ||
        (t + teacherDepts.join("") + courses.map(({ c }) => c.nameZh).join("")).toLowerCase().includes(kw))
      .sort((x, y) => compareAgg(sort, x.a, y.a, x.i, y.i));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.courses, data.reviews, data.externalScores, byCourse, dept, kw, sort, minCountNum, minPushNum]);

  const total = tab === "courses" ? courseRows.length : teacherRows.length;
  const shownCount = Math.min(shown, total);

  return (
    <div>
      <BackButton />
      <h1>排行榜</h1>
      <p className="muted small">
        預設至少 {RANKING_MIN_REVIEWS} 筆才進榜（站內評價與外部參考合併計算），門檻可在篩選調整；
        符合條件的全部都會顯示，不限名次。
      </p>
      <div className="tabs">
        <button className={tab === "courses" ? "tab active" : "tab"} onClick={() => setTab("courses")}>課程推分榜</button>
        <button className={tab === "teachers" ? "tab active" : "tab"} onClick={() => setTab("teachers")}>老師推分榜</button>
      </div>
      <input
        placeholder={tab === "courses" ? "搜尋課名或老師" : "搜尋老師或課程"}
        aria-label="搜尋排行榜"
        value={q}
        onChange={(e) => patch({ q: e.target.value })}
      />
      <details className="rank-filters" open={filtersOpen}
        onToggle={(e) => setFiltersOpen((e.target as HTMLDetailsElement).open)}>
        <summary>篩選與排序{hasActiveFilter ? "（已套用）" : ""}</summary>
        <label>系所／開課單位（輸入篩選，例如打「化」）</label>
        <DeptCombobox options={depts} value={dept} placeholder="全部系所（輸入篩選）"
          ariaLabel="系所／開課單位" onChange={(v) => patch({ dept: v })} />
        <div className="grid2">
          {tab === "courses" && (
            <div><label>必修／選修</label>
              <select value={compulsory} onChange={(e) => patch({ compulsory: e.target.value })}>
                <option value="">全部</option><option value="true">必修</option><option value="false">選修</option>
              </select></div>
          )}
          <div><label>推分至少</label>
            <select value={minPush} onChange={(e) => patch({ minPush: e.target.value })}>
              <option value="">不限</option>
              {[3, 3.5, 4, 4.5].map((v) => <option key={v} value={v}>{v} 分以上</option>)}
            </select></div>
          <div><label>最低評價筆數</label>
            <select value={minCount} onChange={(e) => patch({ minCount: e.target.value })}>
              {[1, 2, 3, 5, 10].map((v) => (
                <option key={v} value={v}>至少 {v} 筆{v === RANKING_MIN_REVIEWS ? "（預設）" : ""}</option>
              ))}
            </select></div>
          <div><label>排序</label>
            <select value={sort} onChange={(e) => patch({ sort: e.target.value as SortKey })}>
              {SORT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select></div>
        </div>
        {hasActiveFilter && (
          <button type="button" className="btn secondary rank-clear" onClick={clearFilters}>清除篩選</button>
        )}
      </details>
      {data.loading ? (
        <p className="muted">排行榜載入中…</p>
      ) : (
        <>
          <p className="muted small rank-count">
            篩選後共 {total} {tab === "courses" ? "門課" : "位老師"}
            {shownCount < total ? `，已顯示 ${shownCount}` : "，已全部顯示"}
          </p>
          <div className="rank-list">
            {tab === "courses" && courseRows.slice(0, shown).map(({ c, a }, i) => (
              <div key={c.id} className="rank-item">
                <span className="rank-no">{i + 1}</span>
                <span className="rank-main">
                  <a className="rank-name" href={`/courses/${encodeURIComponent(c.id)}/`}>{c.nameZh}</a>
                  <span className="rank-meta muted small">
                    {c.teacher}・{deptLabel(c)}・{c.compulsoryMixed ? "部分單位必修" : c.compulsory ? "必修" : "選修"}・{countLabel(a)}
                    {" "}・甜 {fmt(a.sweet)}・涼 {fmt(a.easy)}・料 {fmt(a.content)}{" "}
                    <OutlineLink course={c} label="大綱 ↗" />
                  </span>
                </span>
                <span className="push-num rank-push">{fmt(a.push)}</span>
              </div>
            ))}
            {tab === "teachers" && teacherRows.slice(0, shown).map(({ t, a, courses, teacherDepts }, i) => (
              <div key={t} className="rank-item">
                <span className="rank-no">{i + 1}</span>
                <span className="rank-main">
                  <span className="rank-teacher-line">
                    <a className="rank-name" href={`/teachers/${encodeURIComponent(t)}/`}>{t}</a>
                    <span className="rank-meta muted small">
                      {teacherDepts.slice(0, 2).join("、")}{teacherDepts.length > 2 ? ` 等 ${teacherDepts.length} 個單位` : ""}
                      {" "}・{countLabel(a)}・甜 {fmt(a.sweet)}・涼 {fmt(a.easy)}・料 {fmt(a.content)}
                    </span>
                    {courses.length > 0 && <TeacherCourses teacher={t} courses={courses} />}
                  </span>
                </span>
                <span className="push-num rank-push">{fmt(a.push)}</span>
              </div>
            ))}
          </div>
          {total === 0 && (
            <p className="muted">沒有符合目前篩選的項目，試著放寬推分或筆數門檻。</p>
          )}
          {shownCount < total && (
            <div className="rank-load-more">
              <button className="btn secondary"
                onClick={() => setFilters({ ...filters, shown: shown + PAGE_SIZE })}>
                載入更多（再 {Math.min(PAGE_SIZE, total - shownCount)} 筆）
              </button>
              <button className="btn secondary"
                onClick={() => setFilters({ ...filters, shown: total })}>
                顯示全部 {total} 筆
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
