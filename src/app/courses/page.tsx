"use client";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useAppData, toggleFav } from "@/lib/store";
import { aggregateByCourse, EMPTY_AGGREGATE, hotScore } from "@/lib/aggregate";
import { CourseCard } from "@/components/ui";
import { BackButton } from "@/components/back";
import { useInviteNotes } from "@/components/invite";
import { DeptCombobox } from "@/components/dept-combobox";
import { useSessionState } from "@/lib/navState";
import type { ScoreKey } from "@/lib/types";
import { SCORE_META } from "@/lib/types";

type SortKey = ScoreKey | "count" | "latest" | "hot";
const PAGE = 30;

function AdvancedSearch() {
  const params = useSearchParams();
  const data = useAppData();
  const invite = useInviteNotes();
  // 返回列表時還原關鍵字與篩選（網址帶 q 時以網址為準）
  const [saved, setSaved] = useSessionState("courses-filters", {
    q: "", dept: "", compulsory: "", semester: "",
    min: { sweet: "", easy: "", content: "", push: "" } as Record<ScoreKey, string>,
    sort: "push" as SortKey, shown: PAGE,
  });
  const [paramQ, setParamQ] = useState<string | null>(params.get("q"));
  const q = paramQ ?? saved.q;
  const { dept, compulsory, semester, min, sort, shown } = saved;
  const setQ = (v: string) => { setParamQ(null); setSaved({ ...saved, q: v }); };
  const setDept = (v: string) => setSaved({ ...saved, dept: v });
  const setCompulsory = (v: string) => setSaved({ ...saved, compulsory: v });
  const setSemester = (v: string) => setSaved({ ...saved, semester: v });
  const setMin = (v: Record<ScoreKey, string>) => setSaved({ ...saved, min: v });
  const setSort = (v: SortKey) => setSaved({ ...saved, sort: v });
  const setShown = (v: number) => setSaved({ ...saved, shown: v });
  const [filtersOpen, setFiltersOpen] = useState(false);
  // 桌機寬度預設展開篩選（左側欄）；手機維持收合
  useEffect(() => { if (window.innerWidth >= 1024) setFiltersOpen(true); }, []);

  const depts = useMemo(() => [...new Set(data.courses.flatMap((c) => c.depts ?? [c.dept]))].sort(), [data.courses]);
  const semesters = useMemo(() => [...new Set(data.courses.flatMap((c) => c.semesters ?? (c.semester ? [c.semester] : [])))].sort().reverse(), [data.courses]);
  // 一次遍歷建索引，只聚合有評價的課程；不再 9,515 門逐門 filter
  const byCourse = useMemo(
    () => aggregateByCourse(data.reviews, data.externalByCourse),
    [data.reviews, data.externalByCourse],
  );

  const list = useMemo(() => data.courses
    .filter((c) => !q.trim() || (c.nameZh + (c.nameEn ?? "") + c.teacher + (c.depts ?? [c.dept]).join("")).includes(q.trim()))
    .filter((c) => !dept || (c.depts ?? [c.dept]).includes(dept))
    .filter((c) => compulsory === "" || c.compulsoryMixed || c.compulsory === (compulsory === "true"))
    .filter((c) => !semester || (c.semesters ?? [c.semester]).includes(semester))
    .filter((c) => (Object.keys(min) as ScoreKey[]).every((k) => {
      if (!min[k]) return true;
      const v = byCourse.get(c.id)?.[k];
      return v != null && v >= Number(min[k]);
    }))
    .sort((a, b) => {
      const A = byCourse.get(a.id) ?? EMPTY_AGGREGATE, B = byCourse.get(b.id) ?? EMPTY_AGGREGATE;
      if (sort === "count") return B.count - A.count;
      if (sort === "latest") return B.latestAt - A.latestAt;
      if (sort === "hot") return hotScore(B, 0) - hotScore(A, 0);
      return (B[sort] ?? -1) - (A[sort] ?? -1) || B.count - A.count;
    }),
  [data.courses, byCourse, q, dept, compulsory, semester, min, sort]);

  return (
    <div>
      <BackButton />
      <h1>{q.trim() ? "搜尋結果" : "進階搜尋"}</h1>
      <input placeholder="關鍵字：課名或老師" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="search-layout">
      <details className="filter-panel" open={filtersOpen}
        onToggle={(e) => setFiltersOpen((e.target as HTMLDetailsElement).open)}>
        <summary>篩選與排序</summary>
        <label>系所／開課單位（輸入篩選，例如打「化」）</label>
        <DeptCombobox options={depts} value={dept} placeholder="全部系所（輸入篩選）"
          ariaLabel="系所／開課單位" onChange={setDept} />
        <div className="grid2">
          <div><label>必修／選修</label>
            <select value={compulsory} onChange={(e) => setCompulsory(e.target.value)}>
              <option value="">全部</option><option value="true">必修</option><option value="false">選修</option>
            </select></div>
          <div><label>開課學期</label>
            <select value={semester} onChange={(e) => setSemester(e.target.value)}>
              <option value="">全部</option>{semesters.map((s) => <option key={s} value={s}>{s}</option>)}
            </select></div>
        </div>
        <div className="grid2">
          {(Object.keys(min) as ScoreKey[]).map((k) => (
            <div key={k}><label>{SCORE_META[k].label}分至少</label>
              <select value={min[k]} onChange={(e) => setMin({ ...min, [k]: e.target.value })}>
                <option value="">不限</option>{[3, 3.5, 4, 4.5].map((v) => <option key={v} value={v}>{v} 分以上</option>)}
              </select></div>
          ))}
        </div>
        <label>排序</label>
        <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
          <option value="push">推分高到低</option><option value="sweet">甜分</option>
          <option value="easy">涼分</option><option value="content">料分</option>
          <option value="count">評價篇數</option><option value="latest">最新評價</option><option value="hot">熱門</option>
        </select>
      </details>
      <div className="search-results">
      <p className="muted small">共 {list.length} 門課</p>
      <div className="card-grid">
      {list.slice(0, shown).map((c) => (
        <CourseCard key={c.id} course={c} a={byCourse.get(c.id) ?? EMPTY_AGGREGATE} fav={data.favs.has(c.id)}
          preview={invite.allowed ? (invite.notesByCourse.get(c.id)?.[0]?.text
            ?? (() => { const r = data.reviews.find((x) => x.courseId === c.id && x.status === "published" && x.hasText);
              return r ? invite.withText(r).text : undefined; })()) : undefined}
          onFav={() => { toggleFav(c.id); data.refreshLocal(); }} />
      ))}
      </div>
      {shown < list.length && <button className="btn secondary" onClick={() => setShown(shown + PAGE)}>載入更多</button>}
      </div>
      </div>
    </div>
  );
}

export default function CoursesPage() {
  return <Suspense><AdvancedSearch /></Suspense>;
}
