"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useAppData } from "@/lib/store";
import { aggregateByCourse, EMPTY_AGGREGATE, fmt } from "@/lib/aggregate";
import { OutlineLink, ScoreBadges, showToast } from "@/components/ui";
import { outlineUrl } from "@/lib/outline";
import { BackButton } from "@/components/back";
import { CourseReviewsDrawer } from "@/components/course-reviews-drawer";
import { DeptCombobox } from "@/components/dept-combobox";
import { useInviteNotes } from "@/components/invite";
import type { CourseSection } from "@/lib/types";
import {
  COLOR_CHOICES, DAYS, PERIODS, PERIOD_INDEX, addSectionWithConfirm, colorChoiceOf,
  conflictsWith, enrollmentChance, scheduleLabel, sectionColor, sectionSlots, shortRoom,
  semesterLabel, useCourseColors, useSections, useSelectedSectionIds,
} from "@/lib/schedule";

const PAGE = 50;

interface Block {
  section: CourseSection; day: string; start: number; end: number; lane: number; lanes: number;
}

/** 同一天連續節次合成一塊；重疊（強制加入的衝堂）並排分欄。 */
function buildBlocks(selected: CourseSection[], days: readonly string[]): Block[] {
  const raw: Omit<Block, "lane" | "lanes">[] = [];
  for (const s of selected) {
    for (const day of days) {
      const idx = [...(s.schedule?.[day] ?? "")]
        .map((c) => PERIOD_INDEX.get(c)).filter((v): v is number => v != null).sort((a, b) => a - b);
      let runStart: number | null = null, prev: number | null = null;
      for (const i of idx) {
        if (runStart == null) { runStart = i; prev = i; }
        else if (i === prev! + 1) prev = i;
        else { raw.push({ section: s, day, start: runStart, end: prev!, }); runStart = i; prev = i; }
      }
      if (runStart != null) raw.push({ section: s, day, start: runStart, end: prev! });
    }
  }
  const out: Block[] = [];
  for (const day of days) {
    const dayBlocks = raw.filter((b) => b.day === day).sort((a, b) => a.start - b.start || a.end - b.end);
    const laneEnds: number[] = [];
    const placed: Block[] = [];
    for (const b of dayBlocks) {
      let lane = laneEnds.findIndex((end) => end < b.start);
      if (lane < 0) { lane = laneEnds.length; laneEnds.push(b.end); } else laneEnds[lane] = b.end;
      placed.push({ ...b, lane, lanes: 1 });
    }
    for (const b of placed) {
      b.lanes = Math.max(1, ...placed.filter((o) => o.start <= b.end && b.start <= o.end).map((o) => o.lane + 1));
      out.push(b);
    }
  }
  return out;
}

const SEM_LS_KEY = "hkt-schedule-semester";
const IMPORT_LS_KEY = "hkt-schedule-import-profile"; // { dept, grade }，匯入必修記住系所年級

/** 年級標籤：API grade "0"–"4"（0=不分年級）；碩/博靠系所名區分（化學碩 grade 1=碩一）。 */
function gradeLabel(grade: string, dept: string): string {
  if (grade === "0") return "不分年級";
  const zh = ["", "一", "二", "三", "四"][Number(grade)] ?? grade;
  if (dept.includes("博")) return `博${zh}`;
  if (dept.includes("碩")) return `碩${zh}`;
  return `${zh}年級`;
}

export default function SchedulePage() {
  const data = useAppData();
  // 先載目前學期拿到學期清單（API 動態產生），再依選擇載該學期班別分檔。
  const { data: currentData } = useSections();
  const [semester, setSemester] = useState<string | null>(null);
  useEffect(() => {
    if (semester || !currentData?.currentSemester) return;
    let stored: string | null = null;
    try { stored = localStorage.getItem(SEM_LS_KEY); } catch { /* ignore */ }
    setSemester(stored && currentData.semesters.includes(stored) ? stored : currentData.currentSemester);
  }, [semester, currentData]);
  const { data: secData, loading: secLoading } = useSections(semester);
  const isCurrent = !!semester && semester === (secData?.currentSemester ?? currentData?.currentSemester);
  const [selectedIds, setSelectedIds] = useSelectedSectionIds(semester, isCurrent);
  const semesters = useMemo(
    () => [...(secData?.semesters ?? currentData?.semesters ?? [])].sort().reverse(),
    [secData, currentData],
  );
  const changeSemester = (sem: string) => {
    setSemester(sem);
    setFocusedId(null);
    setDrawerId(null);
    setSlotFilter(new Set());
    setShown(PAGE);
    try { localStorage.setItem(SEM_LS_KEY, sem); } catch { /* ignore */ }
  };
  const [weekend, setWeekend] = useState(false);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [drawerId, setDrawerId] = useState<string | null>(null);
  const invite = useInviteNotes();
  const [q, setQ] = useState("");
  const [dept, setDept] = useState("");
  const [compulsory, setCompulsory] = useState("");
  const [credit, setCredit] = useState("");
  const [day, setDay] = useState("");
  const [period, setPeriod] = useState("");
  const [minPush, setMinPush] = useState("");
  const [sort, setSort] = useState("push");
  const [noConflictOnly, setNoConflictOnly] = useState(false);
  // 點課表空格篩選：選取的時段集合（"三3"），清單只顯示任一時段落在其中的課程。
  const [slotFilter, setSlotFilter] = useState<Set<string>>(new Set());
  const dragMode = useRef<"add" | "remove" | null>(null);
  const lastPointerType = useRef<string>("");
  useEffect(() => {
    const end = () => { dragMode.current = null; };
    window.addEventListener("pointerup", end);
    return () => window.removeEventListener("pointerup", end);
  }, []);
  // 精確篩選（包含/不包含）
  const [excludeDept, setExcludeDept] = useState("");
  const [englishFilter, setEnglishFilter] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [excludeKw, setExcludeKw] = useState("");
  const [colors, setCourseColor] = useCourseColors();
  const [seatsOnly, setSeatsOnly] = useState(false);
  const [shown, setShown] = useState(PAGE);
  // 匯入必修：選系所（輸入篩選）＋年級，預覽確認後一鍵加入
  const [importDept, setImportDept] = useState("");
  const [importGrade, setImportGrade] = useState("1");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [importChoices, setImportChoices] = useState<Record<string, string>>({});
  const [importInclude, setImportInclude] = useState<Record<string, boolean>>({});
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(IMPORT_LS_KEY) ?? "null") as { dept?: string; grade?: string } | null;
      if (v?.dept) setImportDept(v.dept);
      if (v?.grade) setImportGrade(v.grade);
    } catch { /* ignore */ }
  }, []);
  const saveImportProfile = (dept: string, grade: string) => {
    try { localStorage.setItem(IMPORT_LS_KEY, JSON.stringify({ dept, grade })); } catch { /* ignore */ }
  };

  const sections = useMemo(() => secData?.sections ?? [], [secData]);
  const byCourse = useMemo(
    () => aggregateByCourse(data.reviews, data.externalByCourse),
    [data.reviews, data.externalByCourse],
  );
  const aggOf = (s: CourseSection) => byCourse.get(s.courseId) ?? EMPTY_AGGREGATE;
  const selected = useMemo(() => {
    const byId = new Map(sections.map((s) => [s.id, s]));
    return selectedIds.map((id) => byId.get(id)).filter((s): s is CourseSection => !!s);
  }, [sections, selectedIds]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const days = weekend ? DAYS : DAYS.slice(0, 5);
  const blocks = useMemo(() => buildBlocks(selected, days), [selected, days]);
  const focused = selected.find((s) => s.id === focusedId) ?? null;
  const drawerSection = sections.find((s) => s.id === drawerId) ?? null;
  const weekendSelected = selected.filter((s) => s.schedule?.六 || s.schedule?.日).length;

  const stats = useMemo(() => {
    const credits = selected.reduce((a, s) => a + (s.credit ?? 0), 0);
    const hours = selected.reduce((a, s) => a + sectionSlots(s).length, 0);
    const pushes = selected.map((s) => aggOf(s).push).filter((v): v is number => v != null);
    return {
      count: selected.length, credits, hours,
      avgPush: pushes.length ? pushes.reduce((a, b) => a + b, 0) / pushes.length : null,
      rated: pushes.length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, byCourse]);

  const deptOptions = useMemo(
    () => [...new Set(sections.flatMap((s) => s.depts ?? [s.dept]))].filter(Boolean).sort((a, b) => a.localeCompare(b, "zh-Hant")),
    [sections],
  );
  const tagOptions = useMemo(
    () => [...new Set(sections.flatMap((s) => s.tags ?? []))].filter(Boolean).sort((a, b) => a.localeCompare(b, "zh-Hant")),
    [sections],
  );
  const creditOptions = useMemo(
    () => [...new Set(sections.map((s) => s.credit).filter((v): v is number => v != null))].sort((a, b) => a - b),
    [sections],
  );

  // 匯入必修候選：compulsoryFor 精確對應系所＋年級（跨系併班不會誤匯別系必修）；
  // 舊資料沒有 compulsoryFor 時退回系所＋必修判定。
  const hasCompulsoryFor = useMemo(() => sections.some((s) => s.compulsoryFor?.length), [sections]);
  const importGradeOptions = useMemo(() => {
    if (!importDept) return ["1", "2", "3", "4", "0"];
    const grades = [...new Set(sections.flatMap((s) =>
      (s.compulsoryFor ?? []).filter((c) => c.dept === importDept).map((c) => c.grade)))].sort();
    return grades.length ? grades : ["1", "2", "3", "4", "0"];
  }, [sections, importDept]);
  useEffect(() => {
    if (importDept && !importGradeOptions.includes(importGrade)) setImportGrade(importGradeOptions[0]);
  }, [importDept, importGrade, importGradeOptions]);
  // 同一門必修多班別（同課名不同老師/時間）分一組，預覽時選一個班別
  const importGroups = useMemo(() => {
    if (!importDept) return [] as { key: string; nameZh: string; options: CourseSection[] }[];
    const matched = sections.filter((s) => hasCompulsoryFor
      ? s.compulsoryFor?.some((c) => c.dept === importDept && c.grade === importGrade)
      : s.compulsory === true && (s.depts ?? [s.dept]).includes(importDept));
    const byName = new Map<string, CourseSection[]>();
    for (const s of matched) {
      const key = s.nameZh.replace(/\s+/g, "");
      byName.set(key, [...(byName.get(key) ?? []), s]);
    }
    return [...byName.entries()]
      .map(([key, options]) => ({
        key, nameZh: options[0].nameZh,
        options: options.sort((a, b) => scheduleLabel(a).localeCompare(scheduleLabel(b), "zh-Hant") || a.courseNo.localeCompare(b.courseNo)),
      }))
      .sort((a, b) => a.nameZh.localeCompare(b.nameZh, "zh-Hant"));
  }, [sections, importDept, importGrade, hasCompulsoryFor]);

  const openImportPreview = () => {
    // 預設班別：已選的優先；否則挑與已選＋其他必修最不衝堂的（平手推分高者）
    const choices: Record<string, string> = {};
    const include: Record<string, boolean> = {};
    const chosen: CourseSection[] = [];
    for (const g of importGroups) {
      const already = g.options.find((s) => selectedSet.has(s.id));
      const pick = already ?? [...g.options].sort((a, b) =>
        conflictsWith(a, [...selected, ...chosen]).length - conflictsWith(b, [...selected, ...chosen]).length
        || (aggOf(b).push ?? -1) - (aggOf(a).push ?? -1))[0];
      choices[g.key] = pick.id;
      include[g.key] = true;
      chosen.push(pick);
    }
    setImportChoices(choices);
    setImportInclude(include);
    setPreviewOpen(true);
  };
  const importChosenSections = importGroups
    .filter((g) => importInclude[g.key])
    .map((g) => g.options.find((s) => s.id === importChoices[g.key]))
    .filter((s): s is CourseSection => !!s);
  const confirmImport = () => {
    const toAdd = importChosenSections.filter((s) => !selectedSet.has(s.id));
    const alreadyCount = importChosenSections.length - toAdd.length;
    if (!toAdd.length) { showToast("這些必修都已在課表裡了"); setPreviewOpen(false); return; }
    // 衝堂警告（含與已選、必修彼此之間），確認後仍可強制加入
    const groupOptionIds = new Set(importGroups.filter((g) => importInclude[g.key])
      .flatMap((g) => g.options.map((s) => s.id)));
    const kept = selected.filter((s) => !groupOptionIds.has(s.id));
    const conflictNames = toAdd.flatMap((s) =>
      conflictsWith(s, [...kept, ...importChosenSections]).map((c) => `「${s.nameZh}」與「${c.nameZh}」`));
    if (conflictNames.length && !confirm(`⚠ 衝堂：${[...new Set(conflictNames)].join("、")}時間重疊。\n仍要加入嗎？（之後可在課表移除或換班別）`)) return;
    // 同一門已選其他班別時以預覽選的班別取代，不重複加入
    const next = [...selectedIds.filter((id) => !groupOptionIds.has(id)), ...importChosenSections.map((s) => s.id)];
    setSelectedIds(next);
    setPreviewOpen(false);
    showToast(`已匯入 ${toAdd.length} 門必修${alreadyCount ? `（${alreadyCount} 門原本就在課表）` : ""}`);
  };

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const exKw = excludeKw.trim().toLowerCase();
    const min = minPush ? Number(minPush) : null;
    const list = sections.filter((s) => {
      if (kw && !(s.nameZh + s.teacher + s.courseNo + (s.depts ?? [s.dept]).join("") + (s.tags ?? []).join("")).toLowerCase().includes(kw)) return false;
      if (dept && !(s.depts ?? [s.dept]).includes(dept)) return false;
      if (compulsory === "必修" && s.compulsory !== true) return false;
      if (compulsory === "選修" && s.compulsory === true && !s.compulsoryMixed) return false;
      if (credit && s.credit !== Number(credit)) return false;
      if (day && !s.schedule?.[day]) return false;
      if (period && !Object.values(s.schedule ?? {}).some((v) => v.includes(period))) return false;
      if (day && period && !(s.schedule?.[day] ?? "").includes(period)) return false;
      if (min != null && (aggOf(s).push == null || aggOf(s).push! < min)) return false;
      if (isCurrent && seatsOnly && (s.remaining ?? 0) <= 0) return false;
      if (noConflictOnly && !selectedSet.has(s.id) && conflictsWith(s, selected).length) return false;
      if (slotFilter.size && !sectionSlots(s).some((x) => slotFilter.has(`${x.day}${x.period}`))) return false;
      if (excludeDept && (s.depts ?? [s.dept]).includes(excludeDept)) return false;
      if (englishFilter === "english" && !s.english) return false;
      if (englishFilter === "nonEnglish" && s.english) return false;
      if (tagFilter && !(s.tags ?? []).includes(tagFilter)) return false;
      if (exKw && (s.nameZh + s.teacher + s.courseNo + (s.room ?? "") + (s.depts ?? [s.dept]).join("")).toLowerCase().includes(exKw)) return false;
      return true;
    });
    const byName = (a: CourseSection, b: CourseSection) => a.nameZh.localeCompare(b.nameZh, "zh-Hant");
    if (sort === "push") list.sort((a, b) => (aggOf(b).push ?? -1) - (aggOf(a).push ?? -1) || aggOf(b).count - aggOf(a).count || byName(a, b));
    else if (sort === "chance") list.sort((a, b) => (enrollmentChance(b) ?? -1) - (enrollmentChance(a) ?? -1) || byName(a, b));
    else if (sort === "remaining") list.sort((a, b) => (b.remaining ?? -1) - (a.remaining ?? -1) || byName(a, b));
    else if (sort === "credit") list.sort((a, b) => (b.credit ?? 0) - (a.credit ?? 0) || byName(a, b));
    else list.sort(byName);
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sections, q, dept, compulsory, credit, day, period, minPush, sort, noConflictOnly, seatsOnly, isCurrent, selected, selectedSet, byCourse, slotFilter, excludeDept, englishFilter, tagFilter, excludeKw]);

  const resetShown = () => setShown(PAGE);
  const applySlot = (key: string, mode: "add" | "remove") => {
    setSlotFilter((prev) => {
      if (mode === "add" ? prev.has(key) : !prev.has(key)) return prev;
      const next = new Set(prev);
      if (mode === "add") next.add(key); else next.delete(key);
      return next;
    });
    resetShown();
  };
  const slotLabel = [...slotFilter]
    .sort((a, b) => DAYS.indexOf(a[0] as typeof DAYS[number]) - DAYS.indexOf(b[0] as typeof DAYS[number])
      || (PERIOD_INDEX.get(a.slice(1)) ?? 0) - (PERIOD_INDEX.get(b.slice(1)) ?? 0))
    .map((k) => `週${k[0]}第${k.slice(1)}節`).join("、");
  const preciseCount = [excludeDept, englishFilter, tagFilter, excludeKw.trim()].filter(Boolean).length;
  const clearPrecise = () => { setExcludeDept(""); setEnglishFilter(""); setTagFilter(""); setExcludeKw(""); resetShown(); };
  const chanceBadge = (s: CourseSection) => {
    if (!isCurrent) return null;
    const chance = enrollmentChance(s);
    if (chance == null) return null;
    const color = chance >= 80 ? "#2b8a3e" : chance >= 50 ? "#e8590c" : "#c92a2a";
    return (
      <span className="chance-badge" style={{ color, borderColor: color }}
        title="估計選上率＝限修÷點選人數（上限 100%）；點選人數未公布時以選上人數計">
        選上率 {chance}%
      </span>
    );
  };
  const colorSwatches = (s: CourseSection) => (
    <span className="row gap wrap" style={{ alignItems: "center" }}>
      <span className="muted small">顏色</span>
      {COLOR_CHOICES.map((c) => (
        <button key={c.name} type="button" className={`color-swatch${colors[s.courseId] === c.name ? " active" : ""}`}
          style={{ background: c.bg, borderColor: c.border }} title={c.name} aria-label={`把 ${s.nameZh} 改成${c.name}色`}
          onClick={() => setCourseColor(s.courseId, colors[s.courseId] === c.name ? null : c.name)} />
      ))}
      {colors[s.courseId] && (
        <button type="button" className="text-btn" onClick={() => setCourseColor(s.courseId, null)}>恢復預設</button>
      )}
    </span>
  );
  const toggle = (s: CourseSection) => {
    if (selectedSet.has(s.id)) {
      setSelectedIds(selectedIds.filter((id) => id !== s.id));
      showToast(`已移除「${s.nameZh}」`);
    } else if (addSectionWithConfirm(s, sections, selectedIds, setSelectedIds)) {
      showToast(`已加入「${s.nameZh}」`);
    }
  };

  const copyCourseNos = async () => {
    if (!selected.length) return;
    const text = selected.map((s) => `${s.courseNo} ${s.nameZh} ${s.teacher} ${scheduleLabel(s)}`).join("\n");
    try { await navigator.clipboard.writeText(text); showToast("課號清單已複製"); }
    catch { prompt("複製課號清單：", text); }
  };

  const exportImage = () => {
    const W = 1600, H = 1180, left = 110, top = 120;
    const colW = (W - left - 30) / days.length;
    const rowH = (H - top - 70) / PERIODS.length;
    const canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#212529"; ctx.font = "bold 34px sans-serif";
    ctx.fillText(`好課推推排課表${semester ? `（${semesterLabel(semester)}）` : ""}`, 30, 52);
    ctx.font = "22px sans-serif"; ctx.fillStyle = "#868e96";
    ctx.fillText(`已選 ${stats.count} 門・${stats.credits} 學分・每週 ${stats.hours} 節${stats.avgPush != null ? `・平均推分 ${stats.avgPush.toFixed(1)}` : ""}`, 30, 88);
    ctx.textAlign = "center";
    days.forEach((d, i) => {
      ctx.fillStyle = "#212529"; ctx.font = "bold 24px sans-serif";
      ctx.fillText(`週${d}`, left + colW * i + colW / 2, top - 12);
    });
    PERIODS.forEach((p, i) => {
      const y = top + rowH * i;
      ctx.strokeStyle = "#e9ecef"; ctx.strokeRect(left, y, colW * days.length, rowH);
      ctx.fillStyle = "#868e96"; ctx.font = "18px sans-serif";
      ctx.fillText(p.code, 55, y + rowH / 2 - 4);
      ctx.font = "15px sans-serif"; ctx.fillText(p.start, 55, y + rowH / 2 + 18);
    });
    ctx.textAlign = "left";
    for (const b of blocks) {
      const di = days.indexOf(b.day as typeof days[number]);
      const x = left + colW * di + (colW / b.lanes) * b.lane + 3;
      const w = colW / b.lanes - 6;
      const y = top + rowH * b.start + 3;
      const h = rowH * (b.end - b.start + 1) - 6;
      const custom = colorChoiceOf(colors, b.section.courseId);
      ctx.fillStyle = custom?.bg ?? sectionColor(b.section.courseId);
      ctx.beginPath(); ctx.roundRect(x, y, w, h, 10); ctx.fill();
      ctx.strokeStyle = custom?.border ?? "#c2255c"; ctx.stroke();
      ctx.fillStyle = "#212529"; ctx.font = "bold 20px sans-serif";
      const name = b.section.nameZh.length > 12 ? `${b.section.nameZh.slice(0, 12)}…` : b.section.nameZh;
      ctx.fillText(name, x + 10, y + 28, w - 16);
      ctx.font = "17px sans-serif"; ctx.fillStyle = "#495057";
      const push = aggOf(b.section).push;
      const chance = isCurrent ? enrollmentChance(b.section) : null;
      ctx.fillText(`${shortRoom(b.section.room)}${push != null ? `・推 ${push.toFixed(1)}` : ""}${chance != null ? `・選上率 ${chance}%` : ""}`, x + 10, y + 54, w - 16);
    }
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = `好課推推排課表${semester ? `-${semester}` : ""}.png`;
    a.click();
    showToast("課表圖片已匯出");
  };

  return (
    <div className="schedule-page">
      <div className="schedule-head">
        <BackButton />
        <h1>排課</h1>
        <select className="schedule-semester" value={semester ?? ""} aria-label="排課學期"
          onChange={(e) => changeSemester(e.target.value)}>
          {!semester && <option value="">載入學期中…</option>}
          {semesters.map((sem) => (
            <option key={sem} value={sem}>
              {semesterLabel(sem)}{sem === (secData?.currentSemester ?? currentData?.currentSemester) ? "（目前學期）" : ""}
            </option>
          ))}
        </select>
        <p className="muted small schedule-note">
          勾選加入左邊課表；點課表空格（可拖曳多選）篩選該時段課程；點推分可直接看課程評論，不用離開排課頁。選上率＝限修÷點選人數（上限 100%，點選未公布時以選上人數計），僅目前學期顯示。推分與甜涼料是該課程（同課不同班別合併）的合併平均。
          已選依學期分開存在這台裝置，刷新保留。實際選課以學校系統為準。
          {!isCurrent && semester && "歷史學期沒有即時選課人數，顯示「—」。"}
          {secData?.source === "sample" && !secLoading && <span className="demo-tag">範例班別（尚未同步真實目錄）</span>}
        </p>
      </div>

      <div className="card schedule-stats">
        <span>已選 <b>{stats.count}</b> 門</span>
        <span>總學分 <b>{stats.credits}</b></span>
        <span>每週 <b>{stats.hours}</b> 節</span>
        <span>平均推分 <b>{stats.avgPush != null ? stats.avgPush.toFixed(1) : "—"}</b>
          {stats.count > 0 && <span className="muted small">（{stats.rated}/{stats.count} 門有評價）</span>}</span>
        <span className="row gap wrap" style={{ marginLeft: "auto" }}>
          <button className="btn secondary" onClick={exportImage} disabled={!selected.length}>匯出課表圖片</button>
          <button className="btn secondary" onClick={copyCourseNos} disabled={!selected.length}>複製課號清單</button>
          <button className="btn secondary" disabled={!selected.length}
            onClick={() => { if (confirm("確定清空已選課程？")) { setSelectedIds([]); setFocusedId(null); } }}>清空</button>
        </span>
      </div>

      <div className="card import-required">
        <div className="row between wrap gap">
          <b>🎓 匯入必修</b>
          <span className="muted small">選你的系所與年級，一鍵把{semesterLabel(semester)}必修加入課表（先預覽、可選班別）</span>
        </div>
        <div className="import-required-controls">
          <DeptCombobox options={deptOptions} value={importDept} placeholder="輸入系所，例如：化"
            ariaLabel="你的系所"
            onChange={(v) => { setImportDept(v); setPreviewOpen(false); saveImportProfile(v, importGrade); }} />
          <select value={importGrade} aria-label="年級"
            onChange={(e) => { setImportGrade(e.target.value); setPreviewOpen(false); saveImportProfile(importDept, e.target.value); }}>
            {importGradeOptions.map((g) => (
              <option key={g} value={g}>{gradeLabel(g, importDept)}</option>
            ))}
          </select>
          <button className="btn" disabled={!importDept || secLoading} onClick={openImportPreview}>
            預覽必修{importDept ? `（${importGroups.length} 門）` : ""}
          </button>
        </div>
        {previewOpen && (
          <div className="import-preview">
            {importGroups.length === 0 ? (
              <p className="muted">找不到 {importDept} {gradeLabel(importGrade, importDept)} 在{semesterLabel(semester)}的必修。
                {importGrade !== "0" && "有些系所必修標為不分年級，可換「不分年級」試試；"}也可以確認學期是否選對。</p>
            ) : (
              <>
                <p className="small" style={{ marginTop: 0 }}>
                  <b>{importDept}・{gradeLabel(importGrade, importDept)}</b>共 {importGroups.length} 門必修，
                  勾選要加入的；同一門多班別請選一個班別（預設已挑最不衝堂的）。
                  合計 <b>{importChosenSections.reduce((a, s) => a + (s.credit ?? 0), 0)}</b> 學分。
                </p>
                {importGroups.map((g) => {
                  const choice = g.options.find((s) => s.id === importChoices[g.key]) ?? g.options[0];
                  const others = [...selected.filter((s) => !g.options.some((o) => o.id === s.id)),
                    ...importChosenSections.filter((s) => s.id !== choice.id)];
                  const conflicts = importInclude[g.key] ? conflictsWith(choice, others) : [];
                  const already = selectedSet.has(choice.id);
                  return (
                    <div key={g.key} className={`import-group${conflicts.length ? " conflict" : ""}`}>
                      <label className="row gap" style={{ margin: 0, fontWeight: 800 }}>
                        <input type="checkbox" style={{ width: "auto" }} checked={!!importInclude[g.key]}
                          onChange={(e) => setImportInclude({ ...importInclude, [g.key]: e.target.checked })} />
                        {g.nameZh}
                        <span className="muted small" style={{ fontWeight: 400 }}>
                          {choice.credit ?? "—"} 學分
                          {aggOf(choice).push != null ? `・推 ${aggOf(choice).push!.toFixed(1)}` : "・尚無評價"}
                          {already ? "・已在課表" : ""}
                          {g.options.length > 1 ? `・${g.options.length} 個班別` : ""}
                        </span>
                      </label>
                      {g.options.map((s) => {
                        const optConflicts = conflictsWith(s, others);
                        return (
                          <label key={s.id} className="import-option">
                            <input type="radio" name={`import-${g.key}`} checked={choice.id === s.id}
                              disabled={!importInclude[g.key]}
                              onChange={() => setImportChoices({ ...importChoices, [g.key]: s.id })} />
                            <span className="small">
                              <b>{scheduleLabel(s)}</b>・{s.teacher}・{s.courseNo}
                              {s.classType ? `・${s.classType}` : ""}{shortRoom(s.room) ? `・${shortRoom(s.room)}` : ""}
                              {aggOf(s).push != null ? `・推 ${aggOf(s).push!.toFixed(1)}` : ""}
                              {selectedSet.has(s.id) ? "（已在課表）" : ""}
                              {optConflicts.length > 0 && (
                                <span style={{ color: "#c92a2a", fontWeight: 700 }}>
                                  {" "}⚠ 與「{optConflicts.map((c) => c.nameZh).join("、")}」衝堂
                                </span>
                              )}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  );
                })}
                <div className="row gap wrap">
                  <button className="btn" onClick={confirmImport} disabled={!importChosenSections.length}>
                    確認加入課表（{importChosenSections.filter((s) => !selectedSet.has(s.id)).length} 門新加入）
                  </button>
                  <button className="btn secondary" onClick={() => setPreviewOpen(false)}>取消</button>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <div className="schedule-layout">
        <section className="schedule-left">
          <div className="row between wrap gap">
            <h2 style={{ margin: 0 }}>課程時間表</h2>
            <label className="row gap" style={{ margin: 0, fontWeight: 600 }}>
              <input type="checkbox" style={{ width: "auto" }} checked={weekend}
                onChange={(e) => setWeekend(e.target.checked)} /> 顯示週末
            </label>
          </div>
          {!weekend && weekendSelected > 0 && (
            <p className="small" style={{ color: "#e8590c" }}>有 {weekendSelected} 門已選課程在週末，勾選「顯示週末」查看。</p>
          )}
          {slotFilter.size > 0 ? (
            <p className="small slot-filter-note">
              🔎 時段篩選：{slotLabel}（清單只顯示這些時段有課的班別）
              <button type="button" className="text-btn" style={{ marginLeft: 8 }}
                onClick={() => { setSlotFilter(new Set()); resetShown(); }}>清除時段篩選</button>
            </p>
          ) : (
            <p className="muted small">提示：點課表空格篩選該時段課程，拖曳可多選，再點一次取消。</p>
          )}
          <div className="timetable-scroll">
            <div className="timetable" style={{ gridTemplateColumns: `52px repeat(${days.length}, minmax(104px, 1fr))` }}>
              <div className="tt-head" />
              {days.map((d) => <div key={d} className="tt-head">週{d}</div>)}
              {PERIODS.map((p, pi) => (
                <div key={p.code} className="tt-period" style={{ gridRow: pi + 2 }}>
                  <b>{p.code}</b><span>{p.start}</span><span>{p.end}</span>
                </div>
              ))}
              {days.map((d, di) => PERIODS.map((p, pi) => {
                const key = `${d}${p.code}`;
                const active = slotFilter.has(key);
                return (
                  <div key={key} role="button" tabIndex={0} aria-pressed={active}
                    aria-label={`篩選週${d}第${p.code}節課程`}
                    title={`點選篩選週${d}第${p.code}節（${p.start}）課程`}
                    className={`tt-cell tt-cell-click${active ? " slot-active" : ""}`}
                    style={{ gridColumn: di + 2, gridRow: pi + 2 }}
                    onPointerDown={(e) => {
                      lastPointerType.current = e.pointerType;
                      if (e.pointerType === "touch") return; // 手機用點選切換，不拖曳以免擋捲動
                      e.preventDefault();
                      dragMode.current = active ? "remove" : "add";
                      applySlot(key, dragMode.current);
                    }}
                    onPointerEnter={(e) => {
                      if (dragMode.current && e.buttons > 0) applySlot(key, dragMode.current);
                    }}
                    onPointerUp={() => { dragMode.current = null; }}
                    onClick={() => {
                      // 滑鼠/觸控筆已在 pointerdown 處理（支援拖曳）；觸控點選在此切換
                      if (lastPointerType.current !== "touch") return;
                      applySlot(key, active ? "remove" : "add");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); applySlot(key, active ? "remove" : "add"); }
                    }} />
                );
              }))}
              {blocks.map((b, i) => {
                const a = aggOf(b.section);
                const custom = colorChoiceOf(colors, b.section.courseId);
                const chance = isCurrent ? enrollmentChance(b.section) : null;
                return (
                  <button key={`${b.section.id}-${b.day}-${b.start}-${i}`} type="button"
                    className={`tt-block${focusedId === b.section.id ? " focused" : ""}`}
                    style={{
                      gridColumn: days.indexOf(b.day as typeof days[number]) + 2,
                      gridRow: `${b.start + 2} / ${b.end + 3}`,
                      background: custom?.bg ?? sectionColor(b.section.courseId),
                      borderColor: custom?.border ?? "#c2255c",
                      marginLeft: `calc(${(100 / b.lanes) * b.lane}% + 2px)`,
                      width: `calc(${100 / b.lanes}% - 4px)`,
                    }}
                    onClick={() => { setFocusedId(b.section.id); setDrawerId(b.section.id); }}
                    title={`${b.section.nameZh}・${scheduleLabel(b.section)}（點看評論）`}>
                    <span className="tt-block-name">{b.section.nameZh}</span>
                    {shortRoom(b.section.room) && <span className="tt-block-meta">{shortRoom(b.section.room)}</span>}
                    <span className="tt-block-meta">{a.push != null ? `推 ${a.push.toFixed(1)} 💬` : "看評論 💬"}{chance != null ? `・選上率 ${chance}%` : ""}</span>
                  </button>
                );
              })}
            </div>
          </div>
          {selected.length === 0 && <p className="muted small">還沒選課，從右邊清單勾選加入。</p>}
          {focused && (
            <div className="card" style={{ marginTop: 12 }}>
              <b>{focused.nameZh}</b>
              <span className="muted">・{focused.teacher}・{focused.courseNo}・{scheduleLabel(focused)}
                {shortRoom(focused.room) ? `・${shortRoom(focused.room)}` : ""}・{focused.credit ?? "—"} 學分</span>
              <div style={{ marginTop: 8 }}>{colorSwatches(focused)}</div>
              <div className="row gap wrap" style={{ marginTop: 8 }}>
                <a className="btn secondary" href={`/courses/${encodeURIComponent(focused.courseId)}/`}>看課程頁</a>
                <OutlineLink semester={semester} courseNo={focused.courseNo} />
                <button className="btn secondary" onClick={() => { toggle(focused); setFocusedId(null); }}>移除這門</button>
              </div>
            </div>
          )}
          {selected.length > 0 && (
            <details style={{ marginTop: 12 }}>
              <summary>已選清單（{selected.length} 門）</summary>
              {selected.map((s) => (
                <p key={s.id} className="small row between gap">
                  <span><b>{s.courseNo}</b> {outlineUrl(semester, s.courseNo) ? (
                      <a href={outlineUrl(semester, s.courseNo)!} target="_blank" rel="noreferrer" className="outline-name"
                        title="點課名看學校課程大綱（新分頁）">{s.nameZh} ↗</a>
                    ) : s.nameZh}・{s.teacher}・{scheduleLabel(s)}
                    <button type="button" className="push-link" onClick={() => setDrawerId(s.id)}
                      aria-label={`看 ${s.nameZh} 評論`}>
                      {aggOf(s).push != null ? `推 ${aggOf(s).push!.toFixed(1)}` : "看評論"} 💬
                    </button></span>
                  <button className="text-btn" style={{ color: "#c92a2a" }} onClick={() => toggle(s)}>移除</button>
                  <span style={{ flexBasis: "100%" }}>{colorSwatches(s)}</span>
                </p>
              ))}
            </details>
          )}
        </section>

        <section className="schedule-right">
          <h2 style={{ marginTop: 0 }}>{semesterLabel(semester)}課程（{sections.length} 個班別）</h2>
          <input placeholder="搜尋課名、老師、課號、系所…" value={q}
            onChange={(e) => { setQ(e.target.value); resetShown(); }} />
          <div className="schedule-filters">
            <DeptCombobox options={deptOptions} value={dept} placeholder="全部系所（輸入篩選）"
              ariaLabel="系所"
              onChange={(v) => { setDept(v); resetShown(); }} />
            <select value={compulsory} onChange={(e) => { setCompulsory(e.target.value); resetShown(); }} aria-label="必選修">
              <option value="">必修＋選修</option><option value="必修">必修</option><option value="選修">選修</option>
            </select>
            <select value={credit} onChange={(e) => { setCredit(e.target.value); resetShown(); }} aria-label="學分">
              <option value="">全部學分</option>
              {creditOptions.map((c) => <option key={c} value={c}>{c} 學分</option>)}
            </select>
            <select value={day} onChange={(e) => { setDay(e.target.value); resetShown(); }} aria-label="星期">
              <option value="">全部星期</option>
              {DAYS.map((d) => <option key={d} value={d}>週{d}</option>)}
            </select>
            <select value={period} onChange={(e) => { setPeriod(e.target.value); resetShown(); }} aria-label="節次">
              <option value="">全部節次</option>
              {PERIODS.map((p) => <option key={p.code} value={p.code}>第 {p.code} 節（{p.start}）</option>)}
            </select>
            <select value={minPush} onChange={(e) => { setMinPush(e.target.value); resetShown(); }} aria-label="推分門檻">
              <option value="">不限推分</option>
              {[3, 3.5, 4, 4.5].map((v) => <option key={v} value={v}>推 ≥ {v}</option>)}
            </select>
            <select value={sort} onChange={(e) => { setSort(e.target.value); resetShown(); }} aria-label="排序">
              <option value="push">依推分排序</option>
              <option value="name">依課名排序</option>
              <option value="remaining">依餘額排序</option>
              {isCurrent && <option value="chance">依選上率排序</option>}
              <option value="credit">依學分排序</option>
            </select>
          </div>
          <details className="precise-filters">
            <summary>精確篩選（包含／不包含）{preciseCount > 0 ? `・已啟用 ${preciseCount} 項` : ""}</summary>
            <div className="schedule-filters">
              <DeptCombobox options={deptOptions} value={excludeDept} placeholder="不排除系所（輸入篩選）"
                ariaLabel="排除系所"
                onChange={(v) => { setExcludeDept(v); resetShown(); }} />
              <select value={englishFilter} onChange={(e) => { setEnglishFilter(e.target.value); resetShown(); }} aria-label="英語授課">
                <option value="">英語授課不限</option>
                <option value="english">只看英語授課</option>
                <option value="nonEnglish">排除英語授課</option>
              </select>
              <select value={tagFilter} onChange={(e) => { setTagFilter(e.target.value); resetShown(); }} aria-label="學程標籤">
                <option value="">全部學程標籤</option>
                {tagOptions.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <input placeholder="排除關鍵字（課名、老師、教室…）" value={excludeKw}
                onChange={(e) => { setExcludeKw(e.target.value); resetShown(); }} aria-label="排除關鍵字" />
            </div>
            {preciseCount > 0 && (
              <button type="button" className="text-btn" style={{ marginTop: 6 }} onClick={clearPrecise}>清除精確篩選</button>
            )}
          </details>
          <div className="row gap wrap" style={{ margin: "8px 0" }}>
            <label className="row gap" style={{ margin: 0, fontWeight: 600 }}>
              <input type="checkbox" style={{ width: "auto" }} checked={noConflictOnly}
                onChange={(e) => { setNoConflictOnly(e.target.checked); resetShown(); }} /> 只看不衝堂
            </label>
            {isCurrent && (
              <label className="row gap" style={{ margin: 0, fontWeight: 600 }}>
                <input type="checkbox" style={{ width: "auto" }} checked={seatsOnly}
                  onChange={(e) => { setSeatsOnly(e.target.checked); resetShown(); }} /> 只看有餘額
              </label>
            )}
            <span className="muted small">符合 {filtered.length} 個班別</span>
          </div>

          {(secLoading || data.loading) && <p className="muted">載入課程中…</p>}
          {!secLoading && filtered.length === 0 && <p className="muted">沒有符合條件的班別，換個篩選試試。</p>}
          <p className="muted small" style={{ margin: "4px 0" }}>點課程名稱看學校課程大綱（新分頁）；點推分在側邊看本站評論。</p>
          <div className="schedule-table-wrap">
            <table className="schedule-table">
              <thead><tr>
                <th>選</th><th>課程</th><th>老師</th><th>時間</th><th>教室</th><th>系所</th>
                <th>必選修</th><th>學分</th><th>推分</th><th>選上率</th><th>餘額</th>
              </tr></thead>
              <tbody>
            {filtered.slice(0, shown).map((s) => {
              const a = aggOf(s);
              const isSel = selectedSet.has(s.id);
              const conflicts = isSel ? [] : conflictsWith(s, selected);
              return (
                <tr key={s.id} className={`${conflicts.length ? "conflict" : ""}${isSel ? " selected" : ""}`}>
                  <td className="col-check" data-label="選">
                    <input type="checkbox" checked={isSel} onChange={() => toggle(s)}
                      aria-label={`加入排課：${s.nameZh}`} style={{ width: 22, height: 22 }} />
                  </td>
                  <td className="col-name" data-label="課程">
                    {outlineUrl(semester, s.courseNo) ? (
                      <a href={outlineUrl(semester, s.courseNo)!} target="_blank" rel="noreferrer"
                        className="course-name outline-name" style={{ fontSize: 15 }}
                        title="點課名看學校課程大綱（新分頁）">{s.nameZh} ↗</a>
                    ) : (
                      <a href={`/courses/${encodeURIComponent(s.courseId)}/`} className="course-name" style={{ fontSize: 15 }}>{s.nameZh}</a>
                    )}
                    <div className="muted small">{s.courseNo}{s.classType ? `・${s.classType}` : ""}{s.english ? "・英語授課" : ""}</div>
                    <div className="row wrap gap" style={{ marginTop: 2 }}>
                      <ScoreBadges a={a} />
                      <span className="muted small">{a.count ? `${a.count} 筆` : "尚無評價"}</span>
                    </div>
                    {(s.tags?.length ?? 0) > 0 && <div className="muted small">{s.tags!.join("、")}</div>}
                    {conflicts.length > 0 && (
                      <div className="small" style={{ color: "#c92a2a", fontWeight: 700 }}>
                        ⚠ 與「{conflicts.map((c) => c.nameZh).join("、")}」衝堂（勾選可強制加入）
                      </div>
                    )}
                  </td>
                  <td className="col-teacher" data-label="老師">{s.teacher}</td>
                  <td className="col-time" data-label="時間"><b>{scheduleLabel(s)}</b></td>
                  <td className="col-room" data-label="教室">{shortRoom(s.room) || "—"}</td>
                  <td className="col-dept" data-label="系所">{(s.depts ?? [s.dept]).join("、")}</td>
                  <td className="col-type" data-label="必選修">{s.compulsoryMixed ? "部分必修" : s.compulsory ? "必修" : "選修"}</td>
                  <td className="col-credit" data-label="學分">{s.credit ?? "—"}</td>
                  <td className="col-push" data-label="推分">
                    <button type="button" className="push-score push-click" onClick={() => setDrawerId(s.id)}
                      aria-label={`看 ${s.nameZh} 評論`} title="點看課程評論">
                      <span className="push-num">{fmt(a.push)}</span>
                      <span className="push-click-label">看評論 💬</span>
                    </button>
                  </td>
                  <td className="col-chance" data-label="選上率">{chanceBadge(s) ?? "—"}</td>
                  <td className="col-seats" data-label="餘額">{s.remaining ?? "—"}<div className="muted small">選上 {s.enrolled ?? "—"}/{s.capacity ?? "—"}</div></td>
                </tr>
              );
            })}
              </tbody>
            </table>
          </div>
          {shown < filtered.length && (
            <button className="btn secondary" style={{ width: "100%" }} onClick={() => setShown(shown + PAGE)}>
              載入更多（還有 {filtered.length - shown} 個）
            </button>
          )}
          <p className="muted small" style={{ marginTop: 16 }}>
            找不到想排的課？<Link href="/courses" style={{ color: "#c2255c", fontWeight: 700 }}>進階搜尋</Link>可看歷年課程與評價。
          </p>
        </section>
      </div>
      {drawerSection && (
        <CourseReviewsDrawer key={drawerSection.courseId} section={drawerSection} semester={semester} a={aggOf(drawerSection)}
          data={data} invite={invite} isSelected={selectedSet.has(drawerSection.id)}
          onToggle={() => toggle(drawerSection)} onClose={() => setDrawerId(null)} />
      )}
    </div>
  );
}
