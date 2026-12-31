"use client";
import { useCallback, useEffect, useState } from "react";
import type { CourseSection } from "./types";
import { SAMPLE_COURSES } from "./seed";

/** 中山節次時間軸：A 早八前、1–4 上午、B 午休、5–9 下午、C–F 晚上。 */
export const PERIODS = [
  { code: "A", start: "7:00", end: "7:50" },
  { code: "1", start: "8:10", end: "9:00" },
  { code: "2", start: "9:10", end: "10:00" },
  { code: "3", start: "10:10", end: "11:00" },
  { code: "4", start: "11:10", end: "12:00" },
  { code: "B", start: "12:10", end: "13:00" },
  { code: "5", start: "13:10", end: "14:00" },
  { code: "6", start: "14:10", end: "15:00" },
  { code: "7", start: "15:10", end: "16:00" },
  { code: "8", start: "16:10", end: "17:00" },
  { code: "9", start: "17:10", end: "18:00" },
  { code: "C", start: "18:10", end: "19:00" },
  { code: "D", start: "19:10", end: "20:00" },
  { code: "E", start: "20:10", end: "21:00" },
  { code: "F", start: "21:10", end: "22:00" },
] as const;
export const PERIOD_INDEX = new Map<string, number>(PERIODS.map((p, i) => [p.code, i]));
export const DAYS = ["一", "二", "三", "四", "五", "六", "日"] as const;

export interface Slot { day: string; period: string }

/** 班別所有上課時段（星期×節次）；未知節次代號（如 X）保留但不進課表軸。 */
export function sectionSlots(s: CourseSection): Slot[] {
  const out: Slot[] = [];
  for (const day of DAYS) {
    const codes = s.schedule?.[day];
    if (!codes) continue;
    for (const period of codes) out.push({ day, period });
  }
  return out;
}

/** 教室顯示清理：API 部分教室字串混入時段註記（如「理SC 3004) 一7(理SC 4019)(實驗」），只留不重複的教室代碼。 */
export function shortRoom(room: string | null | undefined): string {
  if (!room) return "";
  const codes = room.match(/[^\s()、，,]+ ?[A-Za-z]{0,4} ?\d{3,4}[A-Za-z]?/g);
  if (codes?.length) return [...new Set(codes.map((c) => c.trim()))].join("、");
  return room.replace(/[()]/g, "").trim();
}

export function scheduleLabel(s: CourseSection): string {
  const parts = DAYS.filter((d) => s.schedule?.[d]).map((d) => `${d}${[...s.schedule[d]].join("、")}`);
  return parts.length ? parts.join("・") : "時間未定";
}

/** 與已選班別衝堂的清單（同星期同節次）；排除自己與同課程其他班別（換班別處理）。 */
export function conflictsWith(section: CourseSection, selected: CourseSection[]): CourseSection[] {
  const mine = new Set(sectionSlots(section).map((x) => `${x.day}${x.period}`));
  return selected.filter((o) => o.id !== section.id && o.courseId !== section.courseId
    && sectionSlots(o).some((x) => mine.has(`${x.day}${x.period}`)));
}

/** 學期代碼顯示：1151 -> 115 上、1152 -> 115 下、1153 -> 115 暑。 */
export function semesterLabel(sem: string | null | undefined): string {
  if (!sem) return "";
  const term = sem.endsWith("1") ? "上" : sem.endsWith("2") ? "下" : sem.endsWith("3") ? "暑" : "";
  return term ? `${sem.slice(0, -1)} ${term}` : sem;
}

const LS_KEY_V1 = "hkt-schedule-selected-v1";
const LS_KEY = "hkt-schedule-selected-v2"; // { [semester]: sectionIds[] }，各學期分開保存
const EVENT = "hkt-schedule-changed";

function readMap(): Record<string, string[]> {
  try {
    const v = JSON.parse(localStorage.getItem(LS_KEY) ?? "{}") as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, ids] of Object.entries(v as Record<string, unknown>)) {
      if (Array.isArray(ids)) out[k] = ids.filter((x): x is string => typeof x === "string");
    }
    return out;
  } catch { return {}; }
}

/** 某學期已選班別 id。舊版 v1（只有目前學期）首次讀目前學期時自動遷移。 */
export function readSelectedIds(semester: string | null, isCurrent = false): string[] {
  if (!semester) return [];
  const map = readMap();
  if (map[semester]) return map[semester];
  if (isCurrent) {
    try {
      const v = JSON.parse(localStorage.getItem(LS_KEY_V1) ?? "[]") as unknown;
      const ids = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
      if (ids.length) {
        map[semester] = ids;
        localStorage.setItem(LS_KEY, JSON.stringify(map));
        return ids;
      }
    } catch { /* ignore */ }
  }
  return [];
}

export function writeSelectedIds(semester: string | null, ids: string[]): void {
  if (!semester) return;
  try {
    const map = readMap();
    map[semester] = [...new Set(ids)];
    localStorage.setItem(LS_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent(EVENT));
}

/** 已選班別（依學期分開存裝置 localStorage，刷新保留；課程頁與排課頁同步）。 */
export function useSelectedSectionIds(
  semester: string | null,
  isCurrent = false,
): [string[], (ids: string[]) => void] {
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    const sync = () => setIds(readSelectedIds(semester, isCurrent));
    sync();
    window.addEventListener(EVENT, sync);
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener(EVENT, sync); window.removeEventListener("storage", sync); };
  }, [semester, isCurrent]);
  const update = useCallback((next: string[]) => {
    setIds([...new Set(next)]);
    writeSelectedIds(semester, next);
  }, [semester]);
  return [ids, update];
}

/**
 * 加入排課（含確認）：同課程已選其他班別時問是否換班別；
 * 衝堂時警告並可強制加入。回傳是否已加入。
 */
export function addSectionWithConfirm(
  section: CourseSection,
  allSections: CourseSection[],
  selectedIds: string[],
  setSelectedIds: (ids: string[]) => void,
): boolean {
  const byId = new Map(allSections.map((s) => [s.id, s]));
  const selected = selectedIds.map((id) => byId.get(id)).filter((s): s is CourseSection => !!s);
  if (selectedIds.includes(section.id)) return true;
  const sameCourse = selected.find((s) => s.courseId === section.courseId);
  let next = [...selectedIds];
  if (sameCourse) {
    if (!confirm(`「${section.nameZh}」已選了另一個班別（${sameCourse.courseNo}・${scheduleLabel(sameCourse)}）。\n要換成這個班別（${section.courseNo}・${scheduleLabel(section)}）嗎？`)) return false;
    next = next.filter((id) => id !== sameCourse.id);
  }
  const conflicts = conflictsWith(section, selected.filter((s) => s.id !== sameCourse?.id));
  if (conflicts.length) {
    const names = conflicts.map((c) => `「${c.nameZh}」（${scheduleLabel(c)}）`).join("、");
    if (!confirm(`⚠ 衝堂：「${section.nameZh}」（${scheduleLabel(section)}）與已選的 ${names} 時間重疊。\n仍要強制加入嗎？`)) return false;
  }
  setSelectedIds([...next, section.id]);
  return true;
}

export interface SectionsData {
  sections: CourseSection[];
  /** 這份班別資料的學期。 */
  semester: string | null;
  currentSemester: string | null;
  /** 可選學期清單（同步時依 API semesters.json 動態產生，不寫死）。 */
  semesters: string[];
  generatedAt: string | null;
  source: "api" | "sample";
}

const sectionsCache = new Map<string, SectionsData>();
const sectionsInflight = new Map<string, Promise<SectionsData>>();

function sampleSections(): SectionsData {
  const schedules: Record<string, string>[] = [
    { 三: "34" }, { 一: "234", 三: "34" }, { 二: "567" }, { 五: "34" }, { 四: "678" }, { 一: "89" },
  ];
  return {
    semester: "1151", currentSemester: "1151", semesters: ["1151"], generatedAt: null, source: "sample",
    sections: SAMPLE_COURSES.filter((c) => c.semester === "1151").map((c, i) => ({
      id: `sample-sec-${c.id}`, courseId: c.id, courseNo: c.courseNo, nameZh: c.nameZh,
      teacher: c.teacher, dept: c.dept, credit: c.credit, compulsory: c.compulsory,
      room: "範例教室", schedule: schedules[i % schedules.length],
      capacity: 50, registered: 40, enrolled: 20, remaining: 30, english: c.english, tags: c.tags,
    })),
  };
}

/**
 * 班別清單（靜態 sections-{學期}.json 分檔，選學期時按需載入、各自快取）。
 * 不帶學期 = 目前學期（sections.json，課程頁加入排課用）。
 * 學期清單來自同步產出的 semesters 欄位（API 動態產生，1152 加入 API 後自動出現）。
 */
export async function loadSections(semester?: string | null): Promise<SectionsData> {
  const key = semester ?? "__current__";
  const cached = sectionsCache.get(key);
  if (cached) return cached;
  const inflight = sectionsInflight.get(key);
  if (inflight) return inflight;
  const task = (async (): Promise<SectionsData> => {
    try {
      const url = semester ? `/data/sections-${encodeURIComponent(semester)}.json` : "/data/sections.json";
      const res = await fetch(url, { cache: "no-cache" });
      if (res.ok) {
        const data = (await res.json()) as {
          sections?: CourseSection[]; semester?: string; currentSemester?: string;
          semesters?: string[]; generatedAt?: string;
        };
        if (data.sections?.length) {
          const out: SectionsData = {
            sections: data.sections,
            semester: data.semester ?? data.currentSemester ?? semester ?? null,
            currentSemester: data.currentSemester ?? null,
            semesters: data.semesters?.length ? data.semesters : [data.semester ?? data.currentSemester ?? ""].filter(Boolean),
            generatedAt: data.generatedAt ?? null,
            source: "api",
          };
          sectionsCache.set(key, out);
          if (out.semester) sectionsCache.set(out.semester, out);
          return out;
        }
      }
    } catch { /* 落到範例班別 */ }
    const sample = sampleSections();
    sectionsCache.set(key, sample);
    return sample;
  })();
  sectionsInflight.set(key, task);
  try { return await task; } finally { sectionsInflight.delete(key); }
}

export function useSections(semester?: string | null): { data: SectionsData | null; loading: boolean } {
  const key = semester ?? "__current__";
  const [data, setData] = useState<SectionsData | null>(() => sectionsCache.get(key) ?? null);
  const [loading, setLoading] = useState(() => !sectionsCache.has(key));
  useEffect(() => {
    let cancelled = false;
    const cached = sectionsCache.get(key);
    if (cached) { setData(cached); setLoading(false); return; }
    setData(null);
    setLoading(true);
    loadSections(semester).then((d) => { if (!cancelled) { setData(d); setLoading(false); } })
      .catch(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { data, loading };
}

/** 課表色塊顏色：依課程 id 穩定配色。 */
const PALETTE = ["#ffe3ec", "#e3f2fd", "#e6f4ea", "#fff4e0", "#f3e8fd", "#e0f7f4", "#fde8e8", "#e8eaf6", "#f1f8e9", "#fff8e1"];
export function sectionColor(courseId: string): string {
  let h = 0;
  for (const ch of courseId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

/**
 * 估計選上率（%）：限修 ÷ 點選人數，上限 100。
 * 點選人數未公布（0 或缺）時以選上人數計；兩者都沒有時回 100（尚無人競爭）。
 * 無限修資料（歷史學期）回 null，不顯示。
 */
export function enrollmentChance(s: CourseSection): number | null {
  const cap = s.capacity;
  if (cap == null || cap <= 0) return null;
  const demand = Math.max(s.registered ?? 0, s.enrolled ?? 0);
  if (demand <= cap) return 100;
  return Math.round((cap / demand) * 100);
}

/** 自訂色盤（背景＋邊框）；存裝置 localStorage，依課程 id。 */
export const COLOR_CHOICES = [
  { name: "粉紅", bg: "#ffe3ec", border: "#c2255c" },
  { name: "藍", bg: "#dbeafe", border: "#2563eb" },
  { name: "綠", bg: "#dcfce7", border: "#16a34a" },
  { name: "黃", bg: "#fef9c3", border: "#ca8a04" },
  { name: "紫", bg: "#f3e8ff", border: "#9333ea" },
  { name: "橘", bg: "#ffedd5", border: "#ea580c" },
  { name: "青", bg: "#ccfbf1", border: "#0d9488" },
  { name: "灰", bg: "#e5e7eb", border: "#4b5563" },
] as const;
export type ColorChoice = (typeof COLOR_CHOICES)[number];

const COLOR_LS_KEY = "hkt-schedule-colors-v1";
const COLOR_EVENT = "hkt-schedule-colors-changed";

function readColors(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(COLOR_LS_KEY) ?? "{}") as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Record<string, string> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (typeof val === "string" && COLOR_CHOICES.some((c) => c.name === val)) out[k] = val;
    }
    return out;
  } catch { return {}; }
}

/** 課程自訂顏色（courseId -> 色名）；未設定回 undefined 用預設配色。 */
export function useCourseColors(): [Record<string, string>, (courseId: string, name: string | null) => void] {
  const [colors, setColors] = useState<Record<string, string>>({});
  useEffect(() => {
    const sync = () => setColors(readColors());
    sync();
    window.addEventListener(COLOR_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener(COLOR_EVENT, sync); window.removeEventListener("storage", sync); };
  }, []);
  const update = useCallback((courseId: string, name: string | null) => {
    const next = readColors();
    if (name) next[courseId] = name; else delete next[courseId];
    try { localStorage.setItem(COLOR_LS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    setColors(next);
    window.dispatchEvent(new CustomEvent(COLOR_EVENT));
  }, []);
  return [colors, update];
}

export function colorChoiceOf(colors: Record<string, string>, courseId: string): ColorChoice | null {
  return COLOR_CHOICES.find((c) => c.name === colors[courseId]) ?? null;
}
