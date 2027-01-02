"use client";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MANUAL_IMPORT_DRAFT_KEY, saveDraft, loadDraft, clearDraft, formatDraftTime,
} from "@/lib/drafts";
import { deptLabel, GRADE_OPTIONS, type Course, ExternalScore, ExternalScoreStatus } from "@/lib/types";
import {
  parseManualImport, matchCourses, autoMatch, externalScoreKey, computeAutoPush,
  refineCandidateWithCatalog, diagnoseManualImport,
  buildCourseIndex, searchCourses, extractSourceUrl, splitBatchArticles, candidateNeedsReview, contentFingerprint,
  type CourseIndex, type ImportCandidate,
} from "@/lib/manualImport";
import {
  loadExternalScores, saveExternalScores, setExternalScoreStatus, deleteExternalScore,
  updateExternalScore,
} from "@/lib/externalScores";
import { loadPrivateNotes, savePrivateNotes, updatePrivateNote, deletePrivateNote, addPrivateNote } from "@/lib/privateNotes";
import { findMatchingNotes, syncPatch, resolveEditedStatus } from "@/lib/importSync";
import {
  loadGeminiKey, saveGeminiKey, clearGeminiKey, maskGeminiKey, parseWithGemini, testGeminiKey,
  GEMINI_MODELS, loadGeminiModel, saveGeminiModel, type GeminiModel, parseUrlWithGemini,
} from "@/lib/geminiParse";
import { extractDcardUrls, fetchArticleText } from "@/lib/linkImport";
import type { PrivateNote } from "@/lib/types";

interface Draft extends ImportCandidate {
  courseId: string | null;
  /** 額外對應課程（上下學期等同一筆心得對應多門）；null 為尚未選的空欄。 */
  extraCourseIds?: (string | null)[];
}

/** 一筆候選實際要存的對應課程 id 清單（主對應＋額外，去重、去空）。 */
const draftCourseIds = (d: Draft): (string | null)[] => {
  const ids: (string | null)[] = [d.courseId];
  for (const id of d.extraCourseIds ?? []) {
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
};
const draftSaveCount = (d: Draft) => draftCourseIds(d).length;

/** 手動匯入草稿（只存這台裝置的 localStorage，刷新不遺失；儲存成功後清除）。 */
interface ManualImportDraft {
  text: string;
  sourceUrl: string;
  sourceLabel: string;
  semester: string;
  drafts: Draft[];
  mode?: "single" | "batch";
  batchText?: string;
  batchSourceUrl?: string;
  queue?: BatchArticle[];
  batchDrafts?: BatchDraft[];
}

interface BatchArticle {
  text: string;
  sourceUrl: string;
  sourceLabel: string;
  semester: string;
}

interface BatchDraft extends Draft {
  articleIndex: number;
  sourceUrl: string;
  sourceLabel: string;
  semesterFallback: string;
  include: boolean;
  duplicate: boolean;
}

/** 來源連結正規化（判重複連結用）：去空白、去尾斜線、轉小寫。 */
export const normalizeSourceUrl = (u: string | undefined | null) =>
  (u ?? "").trim().replace(/\/+$/, "").toLowerCase();

const EDIT_DRAFT_KEY = "hktt:draft:edit-imported:v1";

/** 一鍵編輯模式的一筆紀錄：externalScores 與 privateNotes 配對合併成候選卡。 */
interface EditRecord extends Draft {
  key: string;
  scoreId: string | null;
  noteId: string | null;
  sourceUrl: string;
  sourceLabel: string;
  status: ExternalScoreStatus;
  createdAt: number;
  deleted?: boolean;
  orig: string; // 初始快照 JSON，判斷有沒有改過（只寫有改的）
}

function editSnapshot(r: Omit<EditRecord, "orig"> & { orig?: string }): string {
  // orig 本身必須排除，否則快照永遠含 orig 字串、每筆都被誤判已修改
  const { key, scoreId, noteId, createdAt, confidence, warnings, headerHint, orig, ...rest } = r;
  void key; void scoreId; void noteId; void createdAt; void confidence; void warnings; void headerHint; void orig;
  return JSON.stringify(rest);
}

function buildEditRecords(scores: ExternalScore[], notes: PrivateNote[]): EditRecord[] {
  const usedNotes = new Set<string>();
  const records: EditRecord[] = [];
  const mk = (score: ExternalScore | null, note: PrivateNote | null): EditRecord => {
    const base = score ?? note!;
    const r: Omit<EditRecord, "orig"> = {
      key: score ? `s:${score.id}` : `n:${note!.id}`,
      scoreId: score?.id ?? null,
      noteId: note?.id ?? null,
      courseId: base.courseId,
      courseName: base.courseName,
      teacher: base.teacher,
      sweet: base.sweet, cool: base.cool, content: base.content ?? null, push: base.push,
      pushAuto: isAutoPush(base) && base.push != null ? true : undefined,
      grade: base.grade,
      semester: base.semester,
      text: note?.text ?? "",
      adminOnly: note?.adminOnly === true ? true : undefined,
      confidence: 1, warnings: [], headerHint: "",
      sourceUrl: base.sourceUrl ?? "",
      sourceLabel: base.sourceLabel || "外部來源",
      status: score?.status ?? "pending",
      createdAt: base.createdAt,
    };
    return { ...r, orig: editSnapshot(r) };
  };
  for (const score of scores) {
    const note = findMatchingNotes(score, notes).find((n) => !usedNotes.has(n.id)) ?? null;
    if (note) usedNotes.add(note.id);
    records.push(mk(score, note));
  }
  for (const note of notes) {
    if (!usedNotes.has(note.id)) records.push(mk(null, note));
  }
  return records.sort((a, b) => b.createdAt - a.createdAt);
}

/** 僅心得筆記（無對應公開分數紀錄）筆數：編輯模式總數 = 分數紀錄 + 僅心得筆記。 */
function countNotesOnly(scores: ExternalScore[], notes: PrivateNote[]): number {
  const used = new Set<string>();
  for (const score of scores) {
    const note = findMatchingNotes(score, notes).find((n) => !used.has(n.id));
    if (note) used.add(note.id);
  }
  return notes.filter((n) => !used.has(n.id)).length;
}

function normalizeDraft(x: Partial<Draft> | null | undefined): Draft {
  return {
    courseName: typeof x?.courseName === "string" ? x.courseName : "",
    teacher: typeof x?.teacher === "string" ? x.teacher : "",
    sweet: typeof x?.sweet === "number" ? x.sweet : null,
    cool: typeof x?.cool === "number" ? x.cool : null,
    push: typeof x?.push === "number" ? x.push : null,
    content: typeof x?.content === "number" ? x.content : null,
    semester: typeof x?.semester === "string" ? x.semester : undefined,
    confidence: typeof x?.confidence === "number" ? x.confidence : 0,
    warnings: Array.isArray(x?.warnings) ? x.warnings.filter((w) => typeof w === "string") : [],
    scoreConversions: Array.isArray(x?.scoreConversions)
      ? x.scoreConversions.filter((c) => typeof c === "string") : undefined,
    unresolvedScores: Array.isArray(x?.unresolvedScores)
      ? x.unresolvedScores.filter((u) =>
          u && ["sweet", "cool", "content", "push"].includes(u.field) &&
          typeof u.value === "number")
      : undefined,
    headerHint: typeof x?.headerHint === "string" ? x.headerHint : "",
    text: typeof x?.text === "string" ? x.text : "",
    courseId: typeof x?.courseId === "string" ? x.courseId : null,
    extraCourseIds: Array.isArray(x?.extraCourseIds)
      ? x.extraCourseIds.filter((id) => id === null || typeof id === "string") : undefined,
    pushAuto: isAutoPush({ sweet: typeof x?.sweet === "number" ? x.sweet : null, cool: typeof x?.cool === "number" ? x.cool : null, content: typeof x?.content === "number" ? x.content : null, push: typeof x?.push === "number" ? x.push : null, pushAuto: x?.pushAuto }) && typeof x?.push === "number" ? true : undefined,
    grade: typeof x?.grade === "string" && x.grade ? x.grade : undefined,
    adminOnly: x?.adminOnly === true ? true : undefined,
    sourceLabel: typeof x?.sourceLabel === "string" && x.sourceLabel ? x.sourceLabel : undefined,
    sourceUrl: typeof x?.sourceUrl === "string" && x.sourceUrl ? x.sourceUrl : undefined,
  };
}

const fmtScore = (v: number | null) => (v == null ? "—" : v.toFixed(1));
const parseScoreInput = (v: string): number | null => {
  const n = parseFloat(v);
  // 外部文章分數可能低於 1（如 0.5/5），匯入允許 0–5；10/100 分制換算保留兩位小數
  return Number.isFinite(n) && n >= 0 && n <= 5 ? Math.round(n * 100) / 100 : null;
};

/** 推分是否為系統平均：旗標遺失的舊紀錄/舊草稿，若推分恰等於分項平均也視為自動。 */
function isAutoPush(d: { sweet: number | null; cool: number | null; content?: number | null; push: number | null; pushAuto?: boolean }): boolean {
  if (d.pushAuto === true) return true;
  if (d.push == null) return true;
  const avg = computeAutoPush(d.sweet, d.cool, d.content ?? null);
  return avg != null && Math.abs(avg - d.push) < 0.005;
}

/** 分數輸入框：本地文字狀態，允許打小數點（如 2.5）不被受控數字值吃掉。 */
function ScoreInput({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  const [text, setText] = useState(value == null ? "" : String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(value == null ? "" : String(value));
  }, [value, focused]);
  return (
    <input inputMode="decimal" value={text}
      onFocus={() => setFocused(true)}
      onBlur={() => { setFocused(false); setText(value == null ? "" : String(value)); }}
      onChange={(e) => { setText(e.target.value); onChange(parseScoreInput(e.target.value)); }} />
  );
}

/** 修課成績下拉：等級選項 + 文章百分制原文（如 90分）保留為自訂選項。 */
function GradeSelect({ value, onChange }: {
  value: string | undefined; onChange: (v: string | undefined) => void;
}) {
  const custom = value && !(GRADE_OPTIONS as readonly string[]).includes(value) ? value : null;
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">未填</option>
      {custom && <option value={custom}>{custom}（原文）</option>}
      {GRADE_OPTIONS.map((g) => <option key={g} value={g}>{g}</option>)}
    </select>
  );
}

/** 額外對應課程選擇器：候選下拉＋手動搜尋，可移除。 */
function ExtraCoursePicker({ value, matches, courseIndex, label, onChange, onRemove }: {
  value: string | null;
  matches: ReturnType<typeof matchCourses>;
  courseIndex: CourseIndex;
  label: string;
  onChange: (id: string | null) => void;
  onRemove: () => void;
}) {
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search);
  const results = useMemo(
    () => searchCourses(courseIndex, debouncedSearch, 8), [courseIndex, debouncedSearch]);
  const selected = value ? courseIndex.byId.get(value) : undefined;
  return (
    <div style={{ border: "1px dashed #ced4da", borderRadius: 10, padding: "8px 12px", margin: "8px 0" }}>
      <div className="row between wrap gap">
        <b className="small">{label}{selected ? `：${selected.nameZh}・${selected.teacher}` : "（尚未選）"}</b>
        <button className="text-btn" onClick={onRemove}>移除這個對應</button>
      </div>
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">選擇對應課程…</option>
        {matches.map((m) => (
          <option key={m.course.id} value={m.course.id}>
            {m.course.nameZh}・{m.course.teacher}・{deptLabel(m.course)}・開課 {m.course.semesters?.join("/") ?? m.course.semester ?? "—"}（{m.reason}）
          </option>
        ))}
        {selected && !matches.some((m) => m.course.id === selected.id) && (
          <option value={selected.id}>{selected.nameZh}・{selected.teacher}・{deptLabel(selected)}（手動選擇）</option>
        )}
      </select>
      <input value={search} onChange={(e) => setSearch(e.target.value)}
        placeholder="手動搜尋選課：輸入課名或老師…" />
      {results.map((c) => (
        <p key={c.id} className="small">
          <button className="text-btn" onClick={() => { onChange(c.id); setSearch(""); }}>
            選 {c.nameZh}・{c.teacher}・{deptLabel(c)}・最近開課 {c.semester ?? "—"}
          </button>
        </p>
      ))}
    </div>
  );
}

/** 輸入停頓約 180ms 後才更新，避免每打一字就掃全目錄搜尋。 */
function useDebounced<T>(value: T, ms = 180): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

/**
 * 單筆候選卡片（memo）：只有這筆被編輯時才重 render；
 * 對應課程計算只在課名/老師/學期改變時重跑，打評價內文或分數不會觸發。
 * （舊版所有卡片在父元件 render 迴圈裡逐筆對 10,149 門目錄算相似度，
 *   每打一字整頁重算約 2.3 秒，是填寫對應課程卡頓主因。）
 */
const DraftCard = memo(function DraftCard({
  draft: d, index, duplicate, courseIndex, onUpdate, onRemove, removeLabel = "移除此候選",
  anchorId, flash = false,
}: {
  draft: Draft;
  index: number;
  duplicate: boolean;
  courseIndex: CourseIndex;
  onUpdate: (i: number, patch: Partial<Draft>) => void;
  onRemove: (i: number) => void;
  removeLabel?: string;
  anchorId?: string;
  flash?: boolean;
}) {
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search);
  const matches = useMemo(
    () => matchCourses(
      { courseName: d.courseName, teacher: d.teacher, semester: d.semester }, courseIndex),
    [d.courseName, d.teacher, d.semester, courseIndex]
  );
  const searchResults = useMemo(
    () => searchCourses(courseIndex, debouncedSearch, 8),
    [courseIndex, debouncedSearch]
  );
  const selected = d.courseId ? courseIndex.byId.get(d.courseId) : undefined;
  const unmatched = !d.courseId;
  return (
    <div id={anchorId} className={flash ? "card card-flash" : "card"}
      style={unmatched ? { border: "2px solid #e67700", background: "#fff8e6" } : undefined}>
      <div className="row between wrap gap">
        <b>候選 {index + 1}
          {unmatched && (
            <span style={{ marginLeft: 8, background: "#e67700", color: "#fff", borderRadius: 999,
              padding: "2px 10px", fontSize: 13, fontWeight: 700 }}>⚠ 未對應課程</span>
          )}
        </b>
        <span className="small muted">信心 {Math.round(d.confidence * 100)}%{d.headerHint ? `・${d.headerHint}` : ""}</span>
      </div>
      {d.sourceLabel && <p className="small muted">來源：{d.sourceLabel}{d.sourceUrl ? <>・<a href={d.sourceUrl} target="_blank" rel="noreferrer" style={{ color: "#c2255c" }}>原文連結</a></> : "（無原文連結）"}</p>}
      {d.warnings.map((w) => <p key={w} className="small" style={{ color: "#e67700" }}>⚠ {w}</p>)}
      {(d.scoreConversions ?? []).map((c) => (
        <p key={c} className="small muted">↔ {c}（網站統一 5 分制，可手動改下方分數）</p>
      ))}
      {(d.unresolvedScores ?? []).map((u) => {
        const label = { sweet: "甜", cool: "涼", content: "料", push: "推" }[u.field];
        const denominator = u.value <= 10 ? 10 : 100;
        const converted = Math.round((u.value / denominator) * 5 * 100) / 100;
        return (
          <p key={u.field} className="small" style={{ color: "#c92a2a", fontWeight: 600 }}>
            ⚠ {label}分數 {u.value} 未寫分母，可能是 {denominator} 分制，確認前不能儲存。
            <button className="text-btn" onClick={() => onUpdate(index, {
              [u.field]: converted,
              unresolvedScores: (d.unresolvedScores ?? []).filter((x) => x.field !== u.field),
              warnings: d.warnings.filter((w) => !w.startsWith(`${label}分數 ${u.value} 未寫分母`)),
              scoreConversions: [...(d.scoreConversions ?? []),
                `${label} 原文 ${u.value}（確認為 ${denominator} 分制）→ 換算 ${converted}`],
            })}>
              以 {denominator} 分制換算為 {converted}
            </button>
          </p>
        );
      })}
      {duplicate && <p className="small" style={{ color: "#c2255c" }}>⚠ 與既有匯入重複（同一來源連結＋課程，或無連結但內容相同），儲存時會跳過。不同文章評同一門課不會被跳過。</p>}
      {d.sweet == null && d.cool == null && d.content == null && d.push == null && (
        <p className="small" style={{ color: "#1971c2", fontWeight: 600 }}>
          私人心得（無分數）：不公開顯示、不計入平均；有邀請碼的朋友看得到，未兌換者看不到。
        </p>
      )}
      <p className="small">
        <label style={{ display: "inline-flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
          <input type="checkbox" style={{ width: "auto" }}
            checked={d.adminOnly === true}
            onChange={(e) => onUpdate(index, { adminOnly: e.target.checked ? true : undefined })} />
          僅自己看（不公開分數與心得，邀請碼成員也看不到）
        </label>
      </p>
      <div className="grid2">
        <div>
          <label>課名</label>
          <input value={d.courseName} onChange={(e) => onUpdate(index, { courseName: e.target.value })} />
        </div>
        <div>
          <label>老師</label>
          <input value={d.teacher} onChange={(e) => onUpdate(index, { teacher: e.target.value })} />
        </div>
      </div>
      <div className="grid2">
        {(["sweet", "cool", "content", "push"] as const).map((f) => (
          <div key={f}>
            <label>{{ sweet: "甜", cool: "涼", content: "料（內容）", push: "推" }[f]}</label>
            <ScoreInput value={d[f]} onChange={(value) => {
                const next = { ...d, [f]: value };
                onUpdate(index, {
                  [f]: value,
                  unresolvedScores: (d.unresolvedScores ?? []).filter((x) => x.field !== f),
                  ...(f === "push"
                    ? { pushAuto: value == null ? true : undefined }
                    : isAutoPush(d)
                      ? { push: computeAutoPush(next.sweet, next.cool, next.content), pushAuto: true }
                      : {}),
                });
              }} />
            {f === "push" && (isAutoPush(d)
              ? <span className="small muted">系統以甜涼料平均計算，改甜涼料會即時重算；可手動改推分</span>
              : computeAutoPush(d.sweet, d.cool, d.content) != null && (
                <button className="text-btn" onClick={() => onUpdate(index, {
                  push: computeAutoPush(d.sweet, d.cool, d.content), pushAuto: true })}>恢復自動計算</button>
              ))}
          </div>
        ))}
        <div>
          <label>修課學期（如 1112）</label>
          <input value={d.semester ?? ""} placeholder="文章沒寫可留空"
            onChange={(e) => onUpdate(index, { semester: e.target.value.trim() || undefined })} />
        </div>
        <div>
          <label>修課成績（選填）</label>
          <GradeSelect value={d.grade} onChange={(v) => onUpdate(index, { grade: v })} />
        </div>
      </div>
      <label>評價內文（只存後台私人整理，前台不顯示，可編輯）</label>
      <textarea rows={4} value={d.text}
        onChange={(e) => onUpdate(index, { text: e.target.value })}
        placeholder="這門課的評價內容；留空就不存私人筆記" />
      <label>對應課程</label>
      <select value={d.courseId ?? ""} onChange={(e) => onUpdate(index, { courseId: e.target.value || null })}>
        <option value="">待對應（不顯示在課程頁）</option>
        {matches.map((m) => (
          <option key={m.course.id} value={m.course.id}>
            {m.course.nameZh}・{m.course.teacher}・{deptLabel(m.course)}・開課 {m.course.semesters?.join("/") ?? m.course.semester ?? "—"}（{m.reason}）
          </option>
        ))}
        {selected && !matches.some((m) => m.course.id === selected.id) && (
          <option value={selected.id}>{selected.nameZh}・{selected.teacher}・{deptLabel(selected)}（手動選擇）</option>
        )}
      </select>
      <label>手動搜尋選課</label>
      <input value={search} onChange={(e) => setSearch(e.target.value)}
        placeholder="輸入課名或老師搜尋…" />
      {searchResults.map((c) => (
        <p key={c.id} className="small">
          <button className="text-btn" onClick={() => { onUpdate(index, { courseId: c.id }); setSearch(""); }}>
            選 {c.nameZh}・{c.teacher}・{deptLabel(c)}・最近開課 {c.semester ?? "—"}
          </button>
        </p>
      ))}
      {(d.extraCourseIds ?? []).map((extraId, ei) => (
        <ExtraCoursePicker key={ei} value={extraId} matches={matches} courseIndex={courseIndex}
          label={`額外對應 ${ei + 1}（同一筆心得也存到這門）`}
          onChange={(id) => onUpdate(index, {
            extraCourseIds: (d.extraCourseIds ?? []).map((x, j) => (j === ei ? id : x)) })}
          onRemove={() => onUpdate(index, {
            extraCourseIds: (d.extraCourseIds ?? []).filter((_, j) => j !== ei) })} />
      ))}
      <p className="row gap wrap" style={{ alignItems: "center" }}>
        <button className="btn secondary"
          onClick={() => onUpdate(index, { extraCourseIds: [...(d.extraCourseIds ?? []), null] })}>
          ＋再對應一門課程（上下學期）
        </button>
        {draftSaveCount(d) > 1 && (
          <span className="small" style={{ color: "#1971c2", fontWeight: 700 }}>
            這筆將存 {draftSaveCount(d)} 門（每門各一筆分數與心得）
          </span>
        )}
        {(d.extraCourseIds ?? []).some((id) => !id) && (
          <span className="small" style={{ color: "#e67700", fontWeight: 700 }}>
            ⚠ 有額外對應還沒選課程，儲存時會略過空欄
          </span>
        )}
      </p>
      <p>
        <button className="btn secondary" onClick={() => onRemove(index)}>
          {removeLabel}
        </button>
      </p>
    </div>
  );
});

interface EditForm {
  courseId: string | null;
  courseName: string;
  teacher: string;
  sweet: number | null;
  cool: number | null;
  content: number | null;
  push: number | null;
  semester: string;
  sourceUrl: string;
  sourceLabel: string;
  status: ExternalScoreStatus;
  pushAuto: boolean;
  grade: string | undefined;
}

/**
 * 已匯入清單：可篩選（待對應置頂標示）、每筆可完整編輯
 * （補/改對應課程、分數、學期、來源、狀態），儲存同步私人筆記，
 * 前台平均/排行榜快取失效即時反映。所有操作都有回饋訊息，不會沒反應。
 */
const ExistingList = memo(function ExistingList({
  existing, existingNotes, courseIndex, canEdit, onChanged,
}: {
  existing: ExternalScore[];
  existingNotes: PrivateNote[];
  courseIndex: CourseIndex;
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  const [filter, setFilter] = useState<"all" | ExternalScoreStatus>("all");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<EditForm | null>(null);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const debouncedSearch = useDebounced(search);
  const searchResults = useMemo(
    () => searchCourses(courseIndex, debouncedSearch, 8),
    [courseIndex, debouncedSearch]
  );
  // 待對應定義與編輯模式統一：沒對應到課程（courseId 空）才算；
  // status=pending 但已有 courseId 的是「已對應、待公開」，另外標示不混入。
  const pendingCount = existing.filter((s) => !s.courseId).length;
  const pendingPublishCount = existing.filter((s) => s.status === "pending" && s.courseId).length;
  const notesOnlyCount = useMemo(() => countNotesOnly(existing, existingNotes), [existing, existingNotes]);
  const visible = useMemo(() => {
    const list = existing.filter((s) =>
      filter === "all" ? true
        : filter === "pending" ? !s.courseId
        : s.status === filter);
    // 待對應置頂，方便先補齊
    return [...list].sort((a, b) => Number(!b.courseId) - Number(!a.courseId));
  }, [existing, filter]);
  const editing = existing.find((s) => s.id === editingId) ?? null;
  const matches = useMemo(
    () => editing && form
      ? matchCourses({ courseName: form.courseName, teacher: form.teacher, semester: form.semester || undefined }, courseIndex)
      : [],
    [editing, form?.courseName, form?.teacher, form?.semester, courseIndex] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const selectedCourse = form?.courseId ? courseIndex.byId.get(form.courseId) : undefined;

  function startEdit(s: ExternalScore) {
    setEditingId(s.id);
    setSearch("");
    setFeedback(null);
    setForm({
      courseId: s.courseId, courseName: s.courseName, teacher: s.teacher,
      sweet: s.sweet, cool: s.cool, content: s.content ?? null, push: s.push,
      semester: s.semester ?? "", sourceUrl: s.sourceUrl ?? "",
      sourceLabel: s.sourceLabel, status: s.status, pushAuto: isAutoPush(s) && s.push != null,
      grade: s.grade,
    });
  }

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setFeedback({ ok: true, text: "處理中…" });
    try {
      const text = await action();
      setFeedback({ ok: true, text });
      await onChanged();
    } catch (e) {
      const code = (e as { code?: string })?.code ?? (e instanceof Error ? e.message : String(e));
      console.error("existing list action failed", e);
      setFeedback({ ok: false, text: `操作失敗（${code}），請確認管理員登入狀態與網路後再試。` });
    } finally { setBusy(false); }
  }

  async function saveEdit() {
    if (!editing || !form) return;
    if (!form.courseName.trim()) {
      setFeedback({ ok: false, text: "課名不能留空。" });
      return;
    }
    // 推分空白但有分項：自動以甜涼料平均補算，推分不能空白
    const effectivePush = form.push ?? computeAutoPush(form.sweet, form.cool, form.content);
    if (form.sweet == null && form.cool == null && form.content == null && effectivePush == null) {
      setFeedback({ ok: false, text: "至少要填一項分數（甜／涼／料／推）。" });
      return;
    }
    const status = resolveEditedStatus(editing.status, form.status, form.courseId);
    const fields = {
      courseId: form.courseId,
      courseName: form.courseName.trim(),
      teacher: form.teacher.trim(),
      sweet: form.sweet, cool: form.cool, content: form.content, push: effectivePush,
      pushAuto: form.push == null || form.pushAuto,
      grade: form.grade,
      semester: form.semester.trim() || undefined,
      sourceUrl: form.sourceUrl.trim() || undefined,
      sourceLabel: form.sourceLabel.trim() || "外部來源",
    };
    // 配對要用編輯前的值（補對應後 key 會變）
    const matchedNotes = findMatchingNotes(editing, existingNotes);
    await run(async () => {
      await updateExternalScore(editing.id, { ...fields, status }, existing);
      let syncText = "";
      if (matchedNotes.length === 1) {
        await updatePrivateNote(matchedNotes[0].id, syncPatch(fields), existingNotes);
        syncText = "私人整理筆記已同步。";
      } else if (matchedNotes.length > 1) {
        syncText = `注意：配到 ${matchedNotes.length} 筆私人筆記，未自動同步，請到評價整理頁確認。`;
      }
      setEditingId(null);
      setForm(null);
      return `已儲存「${fields.courseName}」` +
        (status === "active" ? "，已公開並計入平均與排行榜。" :
          status === "pending" ? "，仍為待對應（不公開）。" : "，目前為隱藏。") + syncText;
    });
  }

  return (
    <>
      <h3>已匯入的外部參考分數（{existing.length}）</h3>
      <p className="small muted">
        這裡只列公開分數紀錄 {existing.length} 筆；另有僅心得筆記（無分數／僅自己看）{notesOnlyCount} 筆，
        合計 {existing.length + notesOnlyCount} 筆，與編輯模式「全部」相同。
      </p>
      {pendingCount > 0 && (
        <p className="small" style={{ color: "#e67700", fontWeight: 600 }}>
          ⚠ 有 {pendingCount} 筆待對應課程（尚未對應到課程），點該筆「編輯」補上對應課程後就會公開並計入平均。
          {pendingPublishCount > 0 && `另有 ${pendingPublishCount} 筆已對應課程但狀態為待公開（不算待對應）。`}
        </p>
      )}
      <div className="tabs" style={{ marginBottom: 10 }}>
        {([["all", `全部 ${existing.length}`], ["pending", `待對應 ${pendingCount}`],
          ["active", `顯示中 ${existing.filter((x) => x.status === "active").length}`],
          ["hidden", `已隱藏 ${existing.filter((x) => x.status === "hidden").length}`]] as const).map(([v, label]) => (
          <button key={v} className={filter === v ? "tab active" : "tab"}
            onClick={() => setFilter(v)}>{label}</button>
        ))}
      </div>
      {feedback && (
        <p className="small" role="alert"
          style={{ color: feedback.ok ? "#2b8a3e" : "#c92a2a", fontWeight: 600 }}>
          {feedback.text}
        </p>
      )}
      {visible.length === 0 && <p className="muted">這個篩選下沒有紀錄。</p>}
      {visible.map((s) => (
        <div key={s.id} className="card">
          <b>{s.courseName}</b>
          <span className="muted">・{s.teacher}・甜 {fmtScore(s.sweet)} 涼 {fmtScore(s.cool)} 料 {fmtScore(s.content ?? null)} 推 {fmtScore(s.push)}
            {s.grade ? `・修課成績 ${s.grade}` : ""}・{!s.courseId ? "待對應" : s.status === "active" ? "顯示中" : s.status === "hidden" ? "已隱藏" : "已對應・待公開"}
            {s.semester ? `・${s.semester}` : ""}</span>
          <p className="small muted">
            來源：{s.sourceLabel}
            {s.sourceUrl && <>・<a href={s.sourceUrl} target="_blank" rel="noreferrer" style={{ color: "#c2255c" }}>原文連結</a></>}
          </p>
          {editingId === s.id && form ? (
            <div>
              <label>對應課程</label>
              <select value={form.courseId ?? ""}
                onChange={(e) => {
                  const id = e.target.value || null;
                  const c = id ? courseIndex.byId.get(id) : undefined;
                  setForm({ ...form, courseId: id,
                    ...(c ? { courseName: c.nameZh, teacher: c.teacher } : {}) });
                }}>
                <option value="">待對應（不公開、不計入平均）</option>
                {matches.map((m) => (
                  <option key={m.course.id} value={m.course.id}>
                    {m.course.nameZh}・{m.course.teacher}・{deptLabel(m.course)}・開課 {m.course.semesters?.join("/") ?? m.course.semester ?? "—"}（{m.reason}）
                  </option>
                ))}
                {selectedCourse && !matches.some((m) => m.course.id === selectedCourse.id) && (
                  <option value={selectedCourse.id}>
                    {selectedCourse.nameZh}・{selectedCourse.teacher}・{deptLabel(selectedCourse)}（目前對應）
                  </option>
                )}
              </select>
              <label>手動搜尋選課</label>
              <input value={search} onChange={(e) => setSearch(e.target.value)}
                placeholder="輸入課名或老師搜尋…" />
              {searchResults.map((c) => (
                <p key={c.id} className="small">
                  <button className="text-btn"
                    onClick={() => { setForm({ ...form, courseId: c.id, courseName: c.nameZh, teacher: c.teacher }); setSearch(""); }}>
                    選 {c.nameZh}・{c.teacher}・{deptLabel(c)}・最近開課 {c.semester ?? "—"}
                  </button>
                </p>
              ))}
              <div className="grid2">
                <div>
                  <label>課名</label>
                  <input value={form.courseName}
                    onChange={(e) => setForm({ ...form, courseName: e.target.value })} />
                </div>
                <div>
                  <label>老師</label>
                  <input value={form.teacher}
                    onChange={(e) => setForm({ ...form, teacher: e.target.value })} />
                </div>
              </div>
              <div className="grid2">
                {(["sweet", "cool", "content", "push"] as const).map((f) => (
                  <div key={f}>
                    <label>{{ sweet: "甜", cool: "涼", content: "料（內容）", push: "推" }[f]}</label>
                    <ScoreInput value={form[f]} onChange={(value) => {
                        const next = { ...form, [f]: value };
                        setForm({
                          ...next,
                          ...(f === "push"
                            ? { pushAuto: value == null }
                            : isAutoPush(form)
                              ? { push: computeAutoPush(next.sweet, next.cool, next.content), pushAuto: true }
                              : {}),
                        });
                      }} />
                    {f === "push" && (isAutoPush(form)
                      ? <span className="small muted">系統以甜涼料平均計算，改甜涼料會即時重算；可手動改推分</span>
                      : computeAutoPush(form.sweet, form.cool, form.content) != null && (
                        <button className="text-btn" onClick={() => setForm({
                          ...form, push: computeAutoPush(form.sweet, form.cool, form.content), pushAuto: true })}>恢復自動計算</button>
                      ))}
                  </div>
                ))}
                <div>
                  <label>學期（如 1112）</label>
                  <input value={form.semester}
                    onChange={(e) => setForm({ ...form, semester: e.target.value })} />
                </div>
                <div>
                  <label>修課成績（選填）</label>
                  <GradeSelect value={form.grade}
                    onChange={(v) => setForm({ ...form, grade: v })} />
                </div>
                <div>
                  <label>狀態</label>
                  <select value={form.status}
                    onChange={(e) => setForm({ ...form, status: e.target.value as ExternalScoreStatus })}>
                    <option value="active">公開（計入平均與排行榜）</option>
                    <option value="hidden">隱藏</option>
                    <option value="pending">待對應（不公開）</option>
                  </select>
                </div>
              </div>
              <div className="grid2">
                <div>
                  <label>來源連結</label>
                  <input value={form.sourceUrl}
                    onChange={(e) => setForm({ ...form, sourceUrl: e.target.value })} placeholder="https://…" />
                </div>
                <div>
                  <label>來源標籤</label>
                  <input value={form.sourceLabel}
                    onChange={(e) => setForm({ ...form, sourceLabel: e.target.value })} />
                </div>
              </div>
              {!form.courseId && (
                <p className="small muted">尚未對應課程：儲存後維持待對應，不公開。選好對應課程再儲存就會自動公開。</p>
              )}
              <div className="row gap wrap">
                <button className="btn" disabled={!canEdit || busy} onClick={saveEdit}>
                  {busy ? "儲存中…" : "儲存修改"}
                </button>
                <button className="btn secondary" disabled={busy}
                  onClick={() => { setEditingId(null); setForm(null); }}>
                  取消
                </button>
              </div>
            </div>
          ) : (
            <div className="row gap wrap">
              <button className="btn" disabled={!canEdit || busy} onClick={() => startEdit(s)}>
                編輯
              </button>
              {s.status !== "hidden" && (
                <button className="btn secondary" disabled={!canEdit || busy}
                  onClick={() => run(async () => {
                    await setExternalScoreStatus(s.id, "hidden", existing);
                    return `已隱藏「${s.courseName}」，不再計入平均。`;
                  })}>
                  隱藏
                </button>
              )}
              {s.status === "hidden" && s.courseId && (
                <button className="btn secondary" disabled={!canEdit || busy}
                  onClick={() => run(async () => {
                    await setExternalScoreStatus(s.id, "active", existing);
                    return `已恢復顯示「${s.courseName}」。`;
                  })}>
                  恢復顯示
                </button>
              )}
              <button className="btn secondary" disabled={!canEdit || busy}
                onClick={() => {
                  if (confirm(`刪除「${s.courseName}」這筆外部參考分數？`)) {
                    void run(async () => {
                      await deleteExternalScore(s.id, existing);
                      return `已刪除「${s.courseName}」。`;
                    });
                  }
                }}>
                刪除
              </button>
            </div>
          )}
        </div>
      ))}
    </>
  );
});


/**
 * 管理後台手動匯入：
 * 管理員貼上文章文字 → 系統截取課程、甜/涼/料/推與每門課評價內文 → 預覽修正 → 儲存。
 * 分數存 externalScores，與站內評價合併計算平均與排行榜（標示來源組成）；
 * 評價內文只存 privateNotes 私人整理，前台不顯示。
 */
export default function ManualImport({
  courses, canEdit, createdBy,
}: {
  courses: Course[];
  canEdit: boolean;
  createdBy: string;
}) {
  const [text, setText] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [sourceLabel, setSourceLabel] = useState("Dcard");
  const [semester, setSemester] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [existing, setExisting] = useState<ExternalScore[]>([]);
  const [existingNotes, setExistingNotes] = useState<PrivateNote[]>([]);
  const [message, setMessage] = useState("");
  // 儲存結果訊息顯示在「確認儲存」按鈕旁（頁面很長，只顯示在最上方會被誤認沒反應）
  const [saveMessage, setSaveMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [mode, setMode] = useState<"single" | "batch" | "edit">("single");
  const [unmatchedConfirm, setUnmatchedConfirm] = useState<{ kind: "single" | "batch"; names: string[] } | null>(null);
  const [editRecords, setEditRecords] = useState<EditRecord[]>([]);
  const [editFilter, setEditFilter] = useState<"all" | "pending" | "noscore" | "group">("all");
  const [editSearch, setEditSearch] = useState("");
  const [editPage, setEditPage] = useState(0);
  const [expandedEdit, setExpandedEdit] = useState<string[]>([]);
  const [editMessage, setEditMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [existingLoaded, setExistingLoaded] = useState(false);
  const editInit = useRef(false);
  const [batchText, setBatchText] = useState("");
  const [batchSourceUrl, setBatchSourceUrl] = useState("");
  const [queue, setQueue] = useState<BatchArticle[]>([]);
  const [batchDrafts, setBatchDrafts] = useState<BatchDraft[]>([]);
  const [batchMessage, setBatchMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // 貼連結匯入（新增入口，既有貼全文/批次/Gemini/手動新增都保留）
  const [linkText, setLinkText] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkStatuses, setLinkStatuses] = useState<{ url: string; status: string; ok?: boolean }[]>([]);
  const [expandedBatch, setExpandedBatch] = useState<number[]>([]);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const batchTextRef = useRef<HTMLTextAreaElement>(null);
  const lastParsedText = useRef("");
  // Gemini 金鑰只存這台裝置 localStorage，不進匯入草稿、不上傳
  const [geminiKey, setGeminiKey] = useState("");
  const [geminiKeyInput, setGeminiKeyInput] = useState("");
  const [geminiBusy, setGeminiBusy] = useState(false);
  const [geminiMessage, setGeminiMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [geminiModel, setGeminiModel] = useState<GeminiModel>(GEMINI_MODELS[0]);
  const [geminiElapsed, setGeminiElapsed] = useState(0);
  useEffect(() => { setGeminiKey(loadGeminiKey()); setGeminiModel(loadGeminiModel()); }, []);
  // Gemini 忙碌時每秒更新已等待秒數，讓使用者知道還在跑
  useEffect(() => {
    if (!geminiBusy) { setGeminiElapsed(0); return; }
    const started = Date.now();
    const t = setInterval(() => setGeminiElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(t);
  }, [geminiBusy]);
  // 盤點引導：不自動跳轉；按「開始盤點未對應」才啟動，選好一門依序跳下一門
  const [guiding, setGuiding] = useState<Record<"single" | "batch" | "edit", boolean>>(
    { single: false, batch: false, edit: false });
  const [flashId, setFlashId] = useState<string | null>(null);
  const jumpCursor = useRef<Record<string, number>>({});
  const scrollToCard = useCallback((id: string) => {
    setTimeout(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "center" });
      setFlashId(id);
      setTimeout(() => setFlashId((f) => (f === id ? null : f)), 1800);
    }, 120);
  }, []);
  /** 跳到清單中下一門未對應（from 之後找，找不到繞回開頭）；回傳是否跳了。 */
  const jumpToUnmatched = useCallback(
    (kind: "single" | "batch", list: { courseId: string | null }[], from = -1) => {
      const idxs = list.map((d, i) => (d.courseId ? -1 : i)).filter((i) => i >= 0);
      if (!idxs.length) return false;
      const next = idxs.find((i) => i > from) ?? idxs[0];
      jumpCursor.current[kind] = next;
      scrollToCard(`import-${kind}-${next}`);
      return true;
    }, [scrollToCard]);
  const [restoredAt, setRestoredAt] = useState<number | null>(null);
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(null);
  const draftHydrated = useRef(false);

  // 還原草稿（只在進頁面時讀一次；還原完成前不自動暫存，避免空表單覆蓋草稿）
  useEffect(() => {
    const stored = loadDraft<ManualImportDraft>(MANUAL_IMPORT_DRAFT_KEY);
    if (stored) {
      const d = stored.data;
      setText(typeof d.text === "string" ? d.text : "");
      setSourceUrl(typeof d.sourceUrl === "string" ? d.sourceUrl : "");
      setSourceLabel(typeof d.sourceLabel === "string" && d.sourceLabel ? d.sourceLabel : "Dcard");
      setSemester(typeof d.semester === "string" ? d.semester : "");
      // 草稿候選欄位正規化：缺欄位補預設，避免舊/損壞草稿讓儲存流程 throw 沒反應
      setDrafts(Array.isArray(d.drafts) ? d.drafts.map(normalizeDraft) : []);
      lastParsedText.current = typeof d.text === "string" ? d.text : "";
      setMode(d.mode === "batch" ? "batch" : "single"); // 編輯模式不從草稿還原，避免舊紀錄快照
      setBatchText(typeof d.batchText === "string" ? d.batchText : "");
      setBatchSourceUrl(typeof d.batchSourceUrl === "string" ? d.batchSourceUrl : "");
      setQueue(Array.isArray(d.queue) ? d.queue.filter((a) => a && typeof a.text === "string")
        .map((a) => ({ text: a.text, sourceUrl: a.sourceUrl ?? "", sourceLabel: a.sourceLabel || "Dcard", semester: a.semester ?? "" })) : []);
      setBatchDrafts(Array.isArray(d.batchDrafts) ? d.batchDrafts.map((x) => ({
        ...normalizeDraft(x),
        articleIndex: typeof x?.articleIndex === "number" ? x.articleIndex : 0,
        sourceUrl: typeof x?.sourceUrl === "string" ? x.sourceUrl : "",
        sourceLabel: typeof x?.sourceLabel === "string" && x.sourceLabel ? x.sourceLabel : "Dcard",
        semesterFallback: typeof x?.semesterFallback === "string" ? x.semesterFallback : "",
        include: x?.include !== false,
        duplicate: x?.duplicate === true,
      })) : []);
      setRestoredAt(stored.savedAt);
      setDraftSavedAt(stored.savedAt);
    }
    draftHydrated.current = true;
  }, []);

  // 自動暫存（debounce 500ms）：文章、來源、學期與候選清單（含對應選擇）都存
  useEffect(() => {
    if (!draftHydrated.current) return;
    const empty = !text.trim() && drafts.length === 0 && !sourceUrl.trim() &&
      !semester.trim() && (sourceLabel.trim() === "" || sourceLabel.trim() === "Dcard") &&
      !batchText.trim() && queue.length === 0 && batchDrafts.length === 0;
    const t = setTimeout(() => {
      if (empty) {
        clearDraft(MANUAL_IMPORT_DRAFT_KEY);
        setDraftSavedAt(null);
      } else {
        const savedAt = saveDraft<ManualImportDraft>(MANUAL_IMPORT_DRAFT_KEY, {
          text, sourceUrl, sourceLabel, semester, drafts,
          mode: mode === "edit" ? "single" : mode, batchText, batchSourceUrl, queue, batchDrafts,
        });
        if (savedAt) setDraftSavedAt(savedAt);
      }
    }, 500);
    return () => clearTimeout(t);
  }, [text, sourceUrl, sourceLabel, semester, drafts, mode, batchText, batchSourceUrl, queue, batchDrafts]);

  const clearImportDraft = useCallback(() => {
    clearDraft(MANUAL_IMPORT_DRAFT_KEY);
    setText(""); setSourceUrl(""); setSourceLabel("Dcard"); setSemester("");
    setDrafts([]); setQueue([]); setBatchDrafts([]); setBatchText(""); setBatchSourceUrl("");
    lastParsedText.current = "";
    setRestoredAt(null); setDraftSavedAt(null);
    setMessage("已清除暫存草稿。");
  }, []);

  // 目錄索引只建一次（目錄陣列換新才重建），對應與搜尋都重用
  const courseIndex = useMemo(() => buildCourseIndex(courses), [courses]);

  const reload = useCallback(async () => {
    try { setExisting(await loadExternalScores()); } catch { /* 後台清單讀取失敗時保持空 */ }
    try { setExistingNotes(await loadPrivateNotes()); } catch { /* 私人筆記讀取失敗時保持空 */ }
    setExistingLoaded(true);
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const existingKeys = useMemo(() => new Set([
    ...existing.map(externalScoreKey),
    ...existingNotes.map((n) => externalScoreKey({
      ...n, fingerprint: n.fingerprint ?? contentFingerprint(n) })),
  ]), [existing, existingNotes]);

  /** 已匯入來源連結索引：正規化連結 → 筆數（同課去重）與最近匯入日期。 */
  const sourceIndex = useMemo(() => {
    const map = new Map<string, { courses: Set<string>; latest: number }>();
    for (const r of [...existing, ...existingNotes]) {
      const url = normalizeSourceUrl(r.sourceUrl);
      if (!url) continue;
      const entry = map.get(url) ?? { courses: new Set<string>(), latest: 0 };
      entry.courses.add(r.courseId ?? `${r.courseName}|${r.teacher}`);
      entry.latest = Math.max(entry.latest, r.createdAt);
      map.set(url, entry);
    }
    return map;
  }, [existing, existingNotes]);
  const duplicateLinkInfo = useCallback((url: string | undefined | null) => {
    const hit = sourceIndex.get(normalizeSourceUrl(url));
    return hit ? { count: hit.courses.size, date: formatDraftTime(hit.latest) } : null;
  }, [sourceIndex]);
  const singleDupLink = duplicateLinkInfo(sourceUrl.trim() || extractSourceUrl(text));
  const batchDupLink = duplicateLinkInfo(batchSourceUrl.trim() || extractSourceUrl(batchText));
  const queueDupUrls = useMemo(() => {
    const seen = new Map<string, number>();
    for (const a of queue) {
      const u = normalizeSourceUrl(a.sourceUrl);
      if (u) seen.set(u, (seen.get(u) ?? 0) + 1);
    }
    return seen;
  }, [queue]);

  // 重複旗標一次算好傳給卡片，不在每張卡 render 時重掃
  const duplicateFlags = useMemo(() => {
    const seen = new Set<string>();
    return drafts.map((d) => {
      const key = externalScoreKey({
        courseId: d.courseId, courseName: d.courseName, teacher: d.teacher,
        sourceUrl: d.sourceUrl || sourceUrl.trim() || undefined,
        fingerprint: contentFingerprint(d),
      });
      const dup = existingKeys.has(key) || seen.has(key);
      seen.add(key);
      return dup;
    });
  }, [drafts, existingKeys, sourceUrl]);

  const candidatesToDrafts = useCallback(async (candidates: ImportCandidate[]): Promise<Draft[]> => {
    const next: Draft[] = [];
    // 整理格式一次數百筆、同課同老師重複多：對應結果快取，避免逐筆掃全目錄
    const cache = new Map<string, { courseName: string; teacher: string; courseId: string | null }>();
    for (let i = 0; i < candidates.length; i++) {
      const orig = candidates[i];
      const key = `${orig.courseName}|${orig.teacher}|${orig.semester ?? ""}`;
      const hit = cache.get(key);
      if (hit) {
        next.push({ ...orig, courseName: hit.courseName, teacher: hit.teacher, courseId: hit.courseId });
      } else {
        // 目錄反查修正課名/老師拆分（如去掉「跨院」分類前綴）再對應
        const c = refineCandidateWithCatalog(orig, courseIndex);
        const courseId = autoMatch(matchCourses(c, courseIndex), c.teacher, c.semester)?.id ?? null;
        cache.set(key, { courseName: c.courseName, teacher: c.teacher, courseId });
        next.push({ ...c, courseId });
      }
      if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
    }
    return next;
  }, [courseIndex]);

  const parseToDrafts = useCallback(
    (raw: string) => candidatesToDrafts(parseManualImport(raw)), [candidatesToDrafts]);

  const handleParse = useCallback(async () => {
    lastParsedText.current = text;
    const found = extractSourceUrl(text);
    if (found && !sourceUrl.trim()) setSourceUrl(found);
    setParsing(true);
    const next = await parseToDrafts(text);
    setDrafts(next);
    setParsing(false);
    if (!next.length) {
      const diag = diagnoseManualImport(text);
      setMessage(`沒有解析出課程。診斷：找到 ${diag.headerCount} 個標題、${diag.scoreCount} 個分數、通用切分 ${diag.genericCount} 門。` +
        "可以按「用 Gemini 解析」試試，或按下方「手動新增一門」自己填課名/老師/分數，評價內文會帶入文章內容。");
      return;
    }
    const review = next.filter((d) => candidateNeedsReview(d, d.courseId, false)).length;
    const priv = next.filter((d) => d.sweet == null && d.cool == null && d.content == null && d.push == null).length;
    setMessage(`解析出 ${next.length} 門課（自動對應 ${next.length - review} 門、需確認 ${review} 門${priv ? `、無分數私人心得 ${priv} 門（朋友看得到）` : ""}），確認後按「確認儲存」或 Ctrl+Enter。` +
      (review >= 3 ? "需確認較多，也可以按「用 Gemini 解析」重新解析這篇。" : ""));
    setGuiding((g) => ({ ...g, single: false }));
  }, [text, sourceUrl, parseToDrafts]);

  /** 用 Gemini 解析單篇：結果進同一預覽，文章與草稿不遺失。 */
  const handleGeminiParse = useCallback(async () => {
    lastParsedText.current = text;
    const found = extractSourceUrl(text);
    if (found && !sourceUrl.trim()) setSourceUrl(found);
    setGeminiBusy(true);
    setGeminiMessage({ ok: true, text: `Gemini 解析中（模型 ${geminiModel}）…` });
    try {
      const candidates = await parseWithGemini(text, geminiKey, {
        model: geminiModel,
        onProgress: (t) => setGeminiMessage({ ok: true, text: t }),
      });
      const next = await candidatesToDrafts(candidates);
      setDrafts(next);
      const review = next.filter((d) => !d.courseId).length;
      setGeminiMessage({ ok: true,
        text: `Gemini 解析出 ${next.length} 門課（自動對應 ${next.length - review} 門、需確認對應 ${review} 門），請逐筆核對後按「確認儲存」。` });
      setMessage("");
      setGuiding((g) => ({ ...g, single: false }));
    } catch (e) {
      setGeminiMessage({ ok: false, text: e instanceof Error ? e.message : "Gemini 解析失敗，文章與草稿都還在。" });
    } finally {
      setGeminiBusy(false);
    }
  }, [text, sourceUrl, geminiKey, geminiModel, candidatesToDrafts]);

  /** 測試金鑰：最小請求，成功/失敗都明確顯示，不會沒反應。 */
  const handleTestGeminiKey = useCallback(async () => {
    const keyToTest = geminiKeyInput.trim() || geminiKey;
    if (!keyToTest) {
      setGeminiMessage({ ok: false, text: "尚未貼上金鑰：請先把金鑰貼進上方輸入框，再按「測試金鑰」或「儲存金鑰」。" });
      return;
    }
    setGeminiBusy(true);
    setGeminiMessage({ ok: true, text: "測試金鑰中，正在連線 Gemini…" });
    try {
      const model = await testGeminiKey(keyToTest, { model: geminiModel });
      if (geminiKeyInput.trim()) { saveGeminiKey(geminiKeyInput); setGeminiKey(geminiKeyInput.trim()); setGeminiKeyInput(""); }
      setGeminiMessage({ ok: true, text: `✅ 金鑰可用（模型 ${model}），已存到這台裝置。貼文章後按「✨ 用 Gemini 解析」即可。` });
    } catch (e) {
      setGeminiMessage({ ok: false, text: `❌ 金鑰測試失敗：${e instanceof Error ? e.message : "未知錯誤"}` });
    } finally {
      setGeminiBusy(false);
    }
  }, [geminiKey, geminiKeyInput, geminiModel]);

  // 貼上不自動解析：等使用者按「開始解析」才解析（Chu 要求）。

  const updateDraft = useCallback((i: number, patch: Partial<Draft>) => {
    setDrafts((ds) => {
      const wasUnmatched = !ds[i]?.courseId;
      const next = ds.map((d, j) => (j === i ? { ...d, ...patch } : d));
      if (guiding.single && wasUnmatched && patch.courseId) {
        if (!jumpToUnmatched("single", next, i)) setGuiding((g) => ({ ...g, single: false }));
      }
      return next;
    });
  }, [guiding.single, jumpToUnmatched]);
  const removeDraft = useCallback((i: number) => {
    setDrafts((ds) => ds.filter((_, j) => j !== i));
  }, []);
  const updateBatchDraft = useCallback((i: number, patch: Partial<Draft>) => {
    setBatchDrafts((ds) => {
      const wasUnmatched = !ds[i]?.courseId;
      const next = ds.map((d, j) => (j === i ? { ...d, ...patch } : d));
      if (guiding.batch && wasUnmatched && patch.courseId) {
        if (!jumpToUnmatched("batch", next, i)) setGuiding((g) => ({ ...g, batch: false }));
      }
      return next;
    });
  }, [guiding.batch, jumpToUnmatched]);
  const removeBatchDraft = useCallback((i: number) => {
    setBatchDrafts((ds) => ds.filter((_, j) => j !== i));
  }, []);

  interface SaveEntry { draft: Draft; sourceUrl: string; sourceLabel: string; semester: string }
  /** 單篇與批次共用儲存：逐筆寫入、重複跳過、待對應存 pending，回傳彙總與失敗課名。 */
  const saveEntries = useCallback(async (rawEntries: SaveEntry[]) => {
    // 一筆候選可對應多門（上下學期）：逐門展開，各存一筆分數與私人心得；
    // 重複判定以來源＋課程為準，不同課程不互擋。
    const entries = rawEntries.flatMap((e) =>
      draftCourseIds(e.draft).map((courseId) => ({
        ...e, draft: { ...e.draft, courseId, extraCourseIds: undefined } })));
    const valid = entries.filter(({ draft: d }) => (d.courseName ?? "").trim() &&
      (d.sweet != null || d.cool != null || d.push != null || d.content != null || (d.text ?? "").trim()));
    const pushOf = (d: Draft) => d.push ?? computeAutoPush(d.sweet ?? null, d.cool ?? null, d.content ?? null);
    const base = ({ draft: d, sourceUrl: su, sourceLabel: sl, semester: sem }: SaveEntry) => {
      const course = d.courseId ? courseIndex.byId.get(d.courseId) : undefined;
      return {
        courseId: d.courseId,
        courseName: course?.nameZh ?? d.courseName.trim(),
        teacher: course?.teacher ?? (d.teacher ?? "").trim(),
        sweet: d.sweet ?? null, cool: d.cool ?? null, push: pushOf(d), content: d.content ?? null,
        pushAuto: d.push == null || d.pushAuto === true,
        grade: d.grade && d.grade !== "其他/不透露" ? d.grade : undefined,
        fingerprint: contentFingerprint({ ...d, push: pushOf(d) }),
        adminOnly: d.adminOnly === true,
        semester: d.semester || sem.trim() || undefined,
        sourceUrl: su.trim() || undefined,
        sourceLabel: sl.trim() || "外部來源",
        createdBy,
      };
    };
    let scoreText = "", noteText = "", anySaved = false, anyError = false;
    const failedNames = new Set<string>();
    try {
      const result = await saveExternalScores(
        valid.filter(({ draft: d }) => !d.adminOnly &&
          (d.sweet != null || d.cool != null || d.push != null || d.content != null))
          .map((e) => ({ ...base(e), status: e.draft.courseId ? ("active" as const) : ("pending" as const) })),
        existing);
      anySaved = anySaved || result.saved.length > 0;
      if (result.failed.length) anyError = true;
      result.failed.forEach((f) => failedNames.add(f.courseName));
      const privateCount = valid.filter(({ draft: d }) => d.adminOnly).length;
      scoreText = `外部參考分數：儲存 ${result.saved.length} 筆` +
        (privateCount ? `、私人心得（僅自己看）${privateCount} 筆不公開` : "") +
        (result.duplicates.length ? `、同來源重複跳過 ${result.duplicates.length} 筆（不同文章同課程會保留）` : "") +
        (result.failed.length ? `、失敗 ${result.failed.length} 筆（${result.failed.map((f) => `${f.courseName}：${f.error}`).join("；")}）` : "") +
        (result.saved.some((x) => x.status === "pending") ? "（含待對應）" : "");
    } catch (e) {
      anyError = true;
      const code = (e as { code?: string })?.code ?? (e instanceof Error ? e.message : String(e));
      console.error("saveExternalScores failed", e);
      scoreText = `外部參考分數儲存失敗（${code}）`;
      valid.forEach(({ draft: d }) => failedNames.add(d.courseName.trim()));
    }
    try {
      const noteResult = await savePrivateNotes(
        valid.map((e) => ({ ...base(e), text: (e.draft.text ?? "").trim() })), existingNotes);
      anySaved = anySaved || noteResult.saved.length > 0;
      if (noteResult.failed.length) anyError = true;
      noteResult.failed.forEach((f) => failedNames.add(f.courseName));
      noteText = `評價內文：儲存 ${noteResult.saved.length} 筆` +
        (noteResult.duplicates.length ? `、同來源重複跳過 ${noteResult.duplicates.length} 筆` : "") +
        (noteResult.failed.length ? `、失敗 ${noteResult.failed.length} 筆（${noteResult.failed.map((f) => `${f.courseName}：${f.error}`).join("；")}）` : "");
    } catch (e) {
      anyError = true;
      const code = (e as { code?: string })?.code ?? (e instanceof Error ? e.message : String(e));
      console.error("savePrivateNotes failed", e);
      noteText = `評價內文儲存失敗（${code}）`;
      valid.forEach(({ draft: d }) => failedNames.add(d.courseName.trim()));
    }
    return { summary: `${scoreText}；${noteText}。`, anySaved, anyError, failedNames, validCount: valid.length };
  }, [courseIndex, createdBy, existing, existingNotes]);

  async function handleSave(force = false) {
    const unmatched = drafts.filter((d) => !d.courseId);
    if (!force && unmatched.length) {
      setUnmatchedConfirm({ kind: "single", names: unmatched.map((d) => d.courseName || "未命名") });
      return;
    }
    setUnmatchedConfirm(null);
    const unresolved = drafts.flatMap((d, i) =>
      (d.unresolvedScores ?? []).map((u) =>
        `候選 ${i + 1}「${d.courseName || "未命名"}」${{ sweet: "甜", cool: "涼", content: "料", push: "推" }[u.field]} ${u.value}`));
    if (unresolved.length) {
      setSaveMessage({ ok: false, text: `有 ${unresolved.length} 筆分數未寫分母待確認（${unresolved.join("；")}），請在候選卡片點一鍵換算，或手動填入 5 分制分數後再儲存。` });
      return;
    }
    setSaveMessage({ ok: true, text: "儲存中…" });
    setBusy(true);
    const r = await saveEntries(drafts.map((draft) => ({
      draft,
      sourceUrl: draft.sourceUrl || sourceUrl,
      sourceLabel: draft.sourceLabel || sourceLabel,
      semester,
    })));
    setBusy(false);
    if (r.validCount === 0) {
      setSaveMessage({ ok: false, text: "沒有可儲存的候選（需課名與至少一項分數或評價內文）。" });
      return;
    }
    if (r.anyError) {
      setSaveMessage({ ok: false, text: `${r.summary}草稿已保留，修正失敗筆後再按一次儲存（已成功的會自動跳過）。` });
      await reload();
      return;
    }
    if (!r.anySaved) {
      setSaveMessage({ ok: false, text: `${r.summary}這批都是同來源重複，沒有新增（不同文章評同一門課會正常保留）。若要重新匯入，請先在下方已匯入清單刪除舊筆，或更換來源連結。` });
      await reload();
      return;
    }
    setSaveMessage({ ok: true, text: `${r.summary}可直接貼下一篇。` });
    setMessage(r.summary);
    setDrafts([]);
    setText(""); setSourceUrl(""); setSourceLabel("Dcard"); setSemester("");
    lastParsedText.current = "";
    setRestoredAt(null);
    await reload();
    textRef.current?.focus();
  }

  // ---- 批次匯入 ----
  function addToQueue(articles: { text: string; sourceUrl?: string }[]) {
    const items = articles.map((a) => ({
      text: a.text.trim(),
      sourceUrl: (a.sourceUrl ?? "").trim() || extractSourceUrl(a.text) || "",
      sourceLabel: "Dcard",
      semester: "",
    })).filter((a) => a.text);
    if (!items.length) return;
    setQueue((q) => [...q, ...items]);
    const dupWarnings = items.flatMap((a) => {
      const dup = duplicateLinkInfo(a.sourceUrl);
      const inQueue = queue.some((x) => normalizeSourceUrl(x.sourceUrl) &&
        normalizeSourceUrl(x.sourceUrl) === normalizeSourceUrl(a.sourceUrl));
      return [
        ...(dup ? [`⚠ 有一篇連結已匯入過（${dup.count} 筆，${dup.date}）`] : []),
        ...(inQueue ? ["⚠ 有一篇與佇列中另一篇連結重複"] : []),
      ];
    });
    setBatchMessage({ ok: dupWarnings.length === 0,
      text: `已加入 ${items.length} 篇到佇列，可繼續貼下一篇，或按「全部解析」。${dupWarnings.join("；")}` });
  }

  function handleAddBatchText() {
    const parts = splitBatchArticles(batchText);
    if (!parts.length) return;
    addToQueue(parts.map((text) => ({ text, sourceUrl: parts.length === 1 ? batchSourceUrl : undefined })));
    setBatchText(""); setBatchSourceUrl("");
    batchTextRef.current?.focus();
  }

  async function handleFiles(files: FileList | File[]) {
    const list = [...files].filter((f) => /\.txt$/i.test(f.name) || f.type.startsWith("text/"));
    const articles: { text: string }[] = [];
    for (const f of list) articles.push(...splitBatchArticles(await f.text()).map((text) => ({ text })));
    if (articles.length) addToQueue(articles);
    else setBatchMessage({ ok: false, text: "沒有讀到 .txt 檔內容。" });
  }

  async function handleParseBatch() {
    if (!queue.length) return;
    setParsing(true);
    setBatchMessage({ ok: true, text: `正在解析 ${queue.length} 篇…` });
    const seen = new Set(existingKeys);
    const all: BatchDraft[] = [];
    for (let ai = 0; ai < queue.length; ai++) {
      const article = queue[ai];
      const draftsOfArticle = await parseToDrafts(article.text);
      for (const d of draftsOfArticle) {
        const effUrl = d.sourceUrl || article.sourceUrl;
        const key = externalScoreKey({ courseId: d.courseId, courseName: d.courseName, teacher: d.teacher, sourceUrl: effUrl || undefined, fingerprint: contentFingerprint(d) });
        const duplicate = seen.has(key);
        seen.add(key);
        all.push({ ...d, articleIndex: ai, sourceUrl: effUrl, sourceLabel: d.sourceLabel || article.sourceLabel,
          semesterFallback: article.semester, duplicate,
          include: !duplicate && !(d.unresolvedScores?.length) });
      }
    }
    setBatchDrafts(all);
    setExpandedBatch([]);
    setParsing(false);
    const review = all.filter((d) => candidateNeedsReview(d, d.courseId, d.duplicate)).length;
    setBatchMessage({ ok: true, text: `共 ${queue.length} 篇、${all.length} 門：自動對應 ${all.length - review} 門、需確認 ${review} 門、重複 ${all.filter((d) => d.duplicate).length} 門。只需處理展開的需確認筆，其餘已勾選，按「一鍵儲存全部」。` });
    setGuiding((g) => ({ ...g, batch: false }));
  }

  /** 批次逐篇用 Gemini 解析：取代該篇候選，其餘篇不動；重複旗標整批重算。 */
  async function handleGeminiParseBatchArticle(ai: number) {
    const article = queue[ai];
    if (!article) return;
    setGeminiBusy(true);
    setBatchMessage({ ok: true, text: `Gemini 解析第 ${ai + 1} 篇中（模型 ${geminiModel}）…` });
    try {
      const candidates = await parseWithGemini(article.text, geminiKey, {
        model: geminiModel,
        onProgress: (t) => setBatchMessage({ ok: true, text: `第 ${ai + 1} 篇：${t}` }),
      });
      const draftsOfArticle = await candidatesToDrafts(candidates);
      setBatchDrafts((prev) => {
        const others = prev.filter((d) => d.articleIndex !== ai);
        const fresh: BatchDraft[] = draftsOfArticle.map((d) => ({
          ...d, articleIndex: ai, sourceUrl: article.sourceUrl, sourceLabel: article.sourceLabel,
          semesterFallback: article.semester, duplicate: false, include: true,
        }));
        const merged = [...others, ...fresh].sort((a, b) => a.articleIndex - b.articleIndex);
        const seen = new Set(existingKeys);
        return merged.map((d) => {
          const key = externalScoreKey({ courseId: d.courseId, courseName: d.courseName, teacher: d.teacher, sourceUrl: d.sourceUrl || undefined, fingerprint: contentFingerprint(d) });
          const duplicate = seen.has(key);
          seen.add(key);
          return { ...d, duplicate, include: d.include && !duplicate && !(d.unresolvedScores?.length) };
        });
      });
      setBatchMessage({ ok: true,
        text: `第 ${ai + 1} 篇 Gemini 解析出 ${draftsOfArticle.length} 門，已取代該篇候選，請核對後一鍵儲存。` });
    } catch (e) {
      setBatchMessage({ ok: false,
        text: `第 ${ai + 1} 篇：${e instanceof Error ? e.message : "Gemini 解析失敗，佇列與草稿都還在。"}` });
    } finally {
      setGeminiBusy(false);
    }
  }


  /** 貼連結自動匯入：逐篇抓文字→Gemini 解析→對應；信心高直接儲存，需確認保留預覽。 */
  async function handleLinkImport() {
    const urls = extractDcardUrls(linkText);
    if (!urls.length) {
      setBatchMessage({ ok: false, text: "沒有找到 Dcard 連結，請一行貼一個文章連結。" });
      return;
    }
    if (!geminiKey) {
      setBatchMessage({ ok: false, text: "貼連結匯入需要 Gemini 解析，請先在上方 Gemini 設定貼上金鑰。" });
      return;
    }
    setLinkBusy(true);
    setLinkStatuses(urls.map((url) => ({ url, status: "等待中…" })));
    const setStatus = (i: number, status: string, ok?: boolean) =>
      setLinkStatuses((prev) => prev.map((x, j) => (j === i ? { ...x, status, ok } : x)));
    const seen = new Set(existingKeys);
    const reviewArticles: BatchArticle[] = [];
    const reviewDrafts: BatchDraft[] = [];
    let savedTotal = 0, reviewTotal = 0;
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      const dup = duplicateLinkInfo(url);
      try {
        setStatus(i, `抓取文章中…${dup ? `（⚠ 已匯入過 ${dup.count} 筆）` : ""}`);
        let articleText = "";
        let candidates: ImportCandidate[];
        try {
          articleText = await fetchArticleText(url);
          setStatus(i, "已抓到文章，Gemini 解析中…");
          candidates = await parseWithGemini(articleText, geminiKey, { model: geminiModel,
            onProgress: (t) => setStatus(i, t) });
        } catch {
          setStatus(i, "代理抓不到，改用 Gemini 直接讀連結…");
          candidates = await parseUrlWithGemini(url, geminiKey, { model: geminiModel,
            onProgress: (t) => setStatus(i, t) });
        }
        const drafts = await candidatesToDrafts(candidates);
        const auto: Draft[] = [];
        const review: Draft[] = [];
        for (const d of drafts) {
          const key = externalScoreKey({ courseId: d.courseId, courseName: d.courseName, teacher: d.teacher,
            sourceUrl: url, fingerprint: contentFingerprint(d) });
          const duplicate = seen.has(key);
          seen.add(key);
          const high = !!d.courseId && d.confidence >= 0.8 && !duplicate && !(d.unresolvedScores?.length);
          (high ? auto : review).push(d);
          if (!high) {
            reviewDrafts.push({ ...d, articleIndex: -1, sourceUrl: url, sourceLabel: "Dcard",
              semesterFallback: "", duplicate, include: !duplicate && !(d.unresolvedScores?.length) });
          }
        }
        let savedHere = 0;
        if (auto.length) {
          setStatus(i, `自動儲存 ${auto.length} 門中…`);
          const r = await saveEntries(auto.map((draft) => ({ draft, sourceUrl: url, sourceLabel: "Dcard", semester: "" })));
          savedHere = auto.length;
          savedTotal += savedHere;
          if (r.anyError) throw new Error(r.summary);
        }
        if (review.length) {
          const ai = queue.length + reviewArticles.length;
          reviewArticles.push({ text: articleText || url, sourceUrl: url, sourceLabel: "Dcard", semester: "" });
          for (const rd of reviewDrafts) if (rd.articleIndex === -1 && rd.sourceUrl === url) rd.articleIndex = ai;
          reviewTotal += review.length;
        }
        setStatus(i, `✅ 已儲存 ${savedHere} 門${review.length ? `、需確認 ${review.length} 門（在下方預覽）` : ""}`, true);
      } catch (e) {
        setStatus(i, `❌ ${e instanceof Error ? e.message : "匯入失敗"}`, false);
      }
    }
    if (reviewArticles.length) {
      setQueue((q) => [...q, ...reviewArticles]);
      setBatchDrafts((prev) => [...prev, ...reviewDrafts.filter((d) => d.articleIndex >= 0)]);
    }
    setLinkBusy(false);
    setBatchMessage({ ok: reviewTotal === 0,
      text: `貼連結匯入完成：自動儲存 ${savedTotal} 門、需確認 ${reviewTotal} 門。${reviewTotal ? "需確認的在下方預覽，選好對應後按「一鍵儲存全部」。" : ""}` });
    await reload();
  }

  async function handleSaveBatch(force = false) {
    const unmatchedIncluded = batchDrafts.filter((d) => d.include && !d.courseId && !d.unresolvedScores?.length);
    if (!force && unmatchedIncluded.length) {
      setUnmatchedConfirm({ kind: "batch", names: unmatchedIncluded.map((d) => d.courseName || "未命名") });
      return;
    }
    setUnmatchedConfirm(null);
    const included = batchDrafts.filter((d) => d.include);
    const blocked = included.filter((d) => d.unresolvedScores?.length);
    const toSave = included.filter((d) => !d.unresolvedScores?.length);
    if (!toSave.length) {
      setBatchMessage({ ok: false, text: "沒有勾選可儲存的筆數（未寫分母待確認的需先在展開卡片處理）。" });
      return;
    }
    setBusy(true);
    setBatchMessage({ ok: true, text: "儲存中…" });
    const r = await saveEntries(toSave.map((d) => ({
      draft: d, sourceUrl: d.sourceUrl, sourceLabel: d.sourceLabel, semester: d.semesterFallback })));
    setBusy(false);
    // 保留失敗、待確認與未勾選的筆可重試；成功與重複跳過的移除
    const retained = batchDrafts.filter((d) =>
      !d.include || (d.unresolvedScores?.length ?? 0) > 0 ||
      r.failedNames.has((d.courseId ? courseIndex.byId.get(d.courseId)?.nameZh : undefined) ?? d.courseName.trim()));
    setBatchDrafts(retained);
    if (retained.length === 0) setQueue([]);
    setBatchMessage({ ok: !r.anyError && blocked.length === 0,
      text: r.summary + (blocked.length ? `另有 ${blocked.length} 筆未寫分母待確認，已保留。` : "") +
        (retained.length ? `保留 ${retained.length} 筆可修正後再按一次儲存。` : "佇列已清空，可貼下一批。") });
    await reload();
    if (retained.length === 0) batchTextRef.current?.focus();
  }


  // ---- 一鍵編輯模式 ----
  // 進入編輯模式時載入全部已匯入紀錄，疊上未儲存的編輯草稿（刷新不遺失）
  useEffect(() => {
    if (mode !== "edit" || editInit.current || !existingLoaded) return;
    editInit.current = true;
    const built = buildEditRecords(existing, existingNotes);
    const stored = loadDraft<{ records: EditRecord[] }>(EDIT_DRAFT_KEY);
    if (stored?.data?.records?.length) {
      const byKey = new Map(stored.data.records.map((r) => [r.key, r]));
      const merged = built.map((r) => {
        const saved = byKey.get(r.key);
        return saved ? { ...r, ...saved, orig: r.orig } : r;
      });
      setEditRecords(merged);
      const dirty = merged.filter((r) => editSnapshot(r) !== r.orig).length;
      if (dirty) setEditMessage({ ok: true, text: `已還原編輯草稿（${formatDraftTime(stored.savedAt)}），有 ${dirty} 筆未儲存修改。` });
    } else {
      setEditRecords(built);
    }
  }, [mode, existingLoaded, existing, existingNotes]);

  // 編輯中修改自動暫存
  useEffect(() => {
    if (!editInit.current || !editRecords.length) return;
    const t = setTimeout(() => {
      const dirty = editRecords.filter((r) => editSnapshot(r) !== r.orig);
      if (dirty.length) saveDraft(EDIT_DRAFT_KEY, { records: editRecords });
      else clearDraft(EDIT_DRAFT_KEY);
    }, 500);
    return () => clearTimeout(t);
  }, [editRecords]);

  useEffect(() => {
    if (unmatchedConfirm) document.getElementById("unmatched-confirm")
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [unmatchedConfirm]);

  const editDirtyCount = useMemo(
    () => editRecords.filter((r) => editSnapshot(r) !== r.orig).length, [editRecords]);

  const updateEditRecord = useCallback((i: number, patch: Partial<Draft>) => {
    setEditRecords((rs) => {
      const wasUnmatched = !rs[i]?.courseId;
      const next = rs.map((r, j) => (j === i ? { ...r, ...patch } : r));
      if (guiding.edit && wasUnmatched && patch.courseId) {
        const pending = next.filter((r) => !r.courseId && !r.deleted);
        const target = pending[0];
        if (target) {
          setEditFilter("pending"); setEditSearch("");
          setEditPage(Math.floor(pending.indexOf(target) / 20));
          setExpandedEdit((prev) => [...new Set([...prev, target.key])]);
          scrollToCard(`import-edit-${target.key}`);
        } else setGuiding((g) => ({ ...g, edit: false }));
      }
      return next;
    });
  }, [guiding.edit, scrollToCard]);

  async function handleSaveEdits() {
    const dirty = editRecords.filter((r) => editSnapshot(r) !== r.orig);
    if (!dirty.length) {
      setEditMessage({ ok: true, text: "沒有修改，不用儲存。" });
      return;
    }
    setBusy(true);
    setEditMessage({ ok: true, text: `儲存 ${dirty.length} 筆修改中…` });
    let scores = [...existing];
    let notes = [...existingNotes];
    let ok = 0;
    const failed: string[] = [];
    for (const r of dirty) {
      try {
        if (r.deleted) {
          if (r.scoreId) { await deleteExternalScore(r.scoreId, scores); scores = scores.filter((x) => x.id !== r.scoreId); }
          if (r.noteId) { await deletePrivateNote(r.noteId, notes); notes = notes.filter((x) => x.id !== r.noteId); }
          ok++; continue;
        }
        const course = r.courseId ? courseIndex.byId.get(r.courseId) : undefined;
        const push = r.push ?? computeAutoPush(r.sweet, r.cool, r.content);
        const fields = {
          courseId: r.courseId,
          courseName: course?.nameZh ?? r.courseName.trim(),
          teacher: course?.teacher ?? r.teacher.trim(),
          sweet: r.sweet, cool: r.cool, content: r.content, push,
          pushAuto: r.push == null || r.pushAuto === true,
          grade: r.grade && r.grade !== "其他/不透露" ? r.grade : undefined,
          semester: r.semester?.trim() || undefined,
          sourceUrl: r.sourceUrl.trim() || undefined,
          sourceLabel: r.sourceLabel.trim() || "外部來源",
        };
        const hasScore = r.sweet != null || r.cool != null || r.content != null || push != null;
        const fingerprint = contentFingerprint({ ...r, push });
        // 私人筆記（內文）
        if (r.noteId) {
          await updatePrivateNote(r.noteId,
            { ...syncPatch(fields), text: r.text, adminOnly: r.adminOnly === true, fingerprint }, notes);
          notes = notes.map((n) => n.id === r.noteId ? { ...n, ...fields, text: r.text } : n);
        } else if (r.text.trim()) {
          const created = await addPrivateNote({
            ...fields, text: r.text.trim(), adminOnly: r.adminOnly === true,
            fingerprint, createdBy,
          });
          notes = [created, ...notes];
        }
        // 公開分數
        if (r.adminOnly || !hasScore) {
          if (r.scoreId) {
            await setExternalScoreStatus(r.scoreId, "hidden", scores);
            scores = scores.map((x) => x.id === r.scoreId ? { ...x, status: "hidden" as const } : x);
          }
        } else if (r.scoreId) {
          const original = scores.find((x) => x.id === r.scoreId);
          const status = resolveEditedStatus(original?.status ?? r.status, r.status, r.courseId);
          await updateExternalScore(r.scoreId, { ...syncPatch(fields), status, fingerprint }, scores);
          scores = scores.map((x) => x.id === r.scoreId ? { ...x, ...fields, status } : x);
        } else {
          const status = r.courseId ? ("active" as const) : ("pending" as const);
          const res = await saveExternalScores([{ ...fields, status, fingerprint, createdBy }], scores);
          if (res.failed.length) throw new Error(res.failed[0].error);
          scores = [...res.saved, ...scores];
        }
        // 複製對應到其他課程（上下學期）：每門各存一筆分數與私人心得，
        // 重複判定以來源＋課程為準，已存在就跳過不覆寫。
        for (const extraId of (r.extraCourseIds ?? []).filter(
          (id): id is string => !!id && id !== r.courseId)) {
          const extraCourse = courseIndex.byId.get(extraId);
          const extraFields = {
            ...fields, courseId: extraId,
            courseName: extraCourse?.nameZh ?? fields.courseName,
            teacher: extraCourse?.teacher ?? fields.teacher,
          };
          if (!r.adminOnly && hasScore) {
            const res = await saveExternalScores(
              [{ ...extraFields, status: "active" as const, fingerprint, createdBy }], scores);
            if (res.failed.length) throw new Error(res.failed[0].error);
            scores = [...res.saved, ...scores];
          }
          if (r.text.trim()) {
            const nres = await savePrivateNotes(
              [{ ...extraFields, text: r.text.trim(), adminOnly: r.adminOnly === true,
                 fingerprint, createdBy }], notes);
            if (nres.failed.length) throw new Error(nres.failed[0].error);
            notes = [...nres.saved, ...notes];
          }
        }
        ok++;
      } catch (e) {
        const code = (e as { code?: string })?.code ?? (e instanceof Error ? e.message : String(e));
        failed.push(`${r.courseName || "未命名"}（${code}）`);
      }
    }
    setBusy(false);
    await reload();
    if (failed.length) {
      setEditMessage({ ok: false, text: `已儲存 ${ok} 筆，失敗 ${failed.length} 筆：${failed.join("；")}。修改保留在草稿，可修正後再按一次。` });
      return;
    }
    clearDraft(EDIT_DRAFT_KEY);
    editInit.current = false;
    setEditRecords([]);
    setEditMessage({ ok: true, text: `已儲存全部 ${ok} 筆修改，前台平均與排行榜即時反映。` });
  }

  const editVisible = useMemo(() => {
    const q = editSearch.trim().toLowerCase();
    let list = editRecords.filter((r) => {
      if (editFilter === "pending" && r.courseId) return false;
      if (editFilter === "noscore" && !(r.sweet == null && r.cool == null && r.content == null && r.push == null)) return false;
      if (q && !`${r.courseName} ${r.teacher} ${r.text} ${r.sourceUrl}`.toLowerCase().includes(q)) return false;
      return true;
    });
    if (editFilter === "group") {
      list = [...list].sort((a, b) =>
        (a.sourceUrl || "￿").localeCompare(b.sourceUrl || "￿") || b.createdAt - a.createdAt);
    }
    return list;
  }, [editRecords, editFilter, editSearch]);
  const EDIT_PAGE_SIZE = 20;
  const editPageCount = Math.max(1, Math.ceil(editVisible.length / EDIT_PAGE_SIZE));
  const editPageItems = editVisible.slice(
    Math.min(editPage, editPageCount - 1) * EDIT_PAGE_SIZE,
    (Math.min(editPage, editPageCount - 1) + 1) * EDIT_PAGE_SIZE);

  const batchStats = useMemo(() => ({
    articles: queue.length,
    total: batchDrafts.length,
    review: batchDrafts.filter((d) => candidateNeedsReview(d, d.courseId, d.duplicate)).length,
    duplicates: batchDrafts.filter((d) => d.duplicate).length,
    included: batchDrafts.filter((d) => d.include).length,
  }), [queue, batchDrafts]);


  return (
    <div>
      <h2>手動匯入外部分數</h2>
      <p className="small muted">
        貼上文章文字，系統截取課程、甜／涼／推分數與每門課的評價內文供你確認。
        文章是 10 分制或 100 分制（如甜度 8/10、推 85/100）會自動換算成網站的 5 分制並在預覽標示原文；
        沒寫分母又大於 5 分的會標示待確認，不會亂猜。
        分數（含甜／涼／料／推）會以「外部參考分數」公開，並與站內評價合併計算平均與排行榜（標示來源組成）；
        <b>評價內文只存進後台「評價整理」私人筆記</b>，有邀請碼的朋友可在課程頁看到；無分數文章（如斜線標題格式）自動存私人心得、不計分，朋友也看得到（勾「僅自己看」才只有你看得到）。
      </p>
      {restoredAt != null && (
        <p className="small" role="status">
          已還原暫存草稿（{formatDraftTime(restoredAt)}），刷新不會遺失。
          <button className="text-btn" onClick={clearImportDraft}>清除草稿</button>
        </p>
      )}
      {restoredAt == null && draftSavedAt != null && (
        <p className="small muted" role="status">
          草稿已自動暫存於此裝置（{formatDraftTime(draftSavedAt)}），刷新不會遺失。
          <button className="text-btn" onClick={clearImportDraft}>清除草稿</button>
        </p>
      )}
      <div className="tabs" style={{ marginBottom: 10 }}>
        <button className={mode === "single" ? "tab active" : "tab"} onClick={() => setMode("single")}>單篇匯入</button>
        <button className={mode === "batch" ? "tab active" : "tab"} onClick={() => setMode("batch")}>
          批次匯入{queue.length ? `（佇列 ${queue.length} 篇）` : ""}
        </button>
        <button className={mode === "edit" ? "tab active" : "tab"} onClick={() => setMode("edit")}>
          編輯模式（一鍵編輯已匯入）
        </button>
      </div>
      {!canEdit && <p className="small muted">你的角色沒有內容管理權限（需 super 或 content）。</p>}

      {mode !== "edit" && (
        <div className="card" style={{ padding: "10px 14px" }}>
          <b className="small">Gemini 解析設定</b>
          <p className="small muted" style={{ margin: "4px 0" }}>
            規則解析抓不完整時可用 Gemini 解析。金鑰只存在這台裝置的瀏覽器，
            不會上傳網站或資料庫；到 Google AI Studio（aistudio.google.com）登入後點左邊「Get API key」→「Create API key」即可免費取得。
            目前狀態：{geminiKey ? `已設定（${maskGeminiKey(geminiKey)}）` : "未設定"}；
            目前模型：{geminiModel}（flash-lite 較快，長文建議用 lite）
          </p>
          <div className="row gap wrap" style={{ alignItems: "center", marginBottom: 6 }}>
            <label className="small" htmlFor="gemini-model">解析模型</label>
            <select id="gemini-model" value={geminiModel} disabled={geminiBusy}
              onChange={(e) => {
                const m = e.target.value as GeminiModel;
                setGeminiModel(m); saveGeminiModel(m);
              }}>
              {GEMINI_MODELS.map((m) => (
                <option key={m} value={m}>{m}{m.includes("lite") ? "（快，推薦）" : "（思考較深、較慢）"}</option>
              ))}
            </select>
          </div>
          <div className="row gap wrap" style={{ alignItems: "center" }}>
            <input type="password" value={geminiKeyInput} autoComplete="off"
              onChange={(e) => setGeminiKeyInput(e.target.value)}
              placeholder={geminiKey ? "貼上新金鑰可更換" : "貼上 Gemini API 金鑰"}
              style={{ flex: "1 1 260px" }} />
            <button className="btn secondary" disabled={!geminiKeyInput.trim()}
              onClick={() => {
                saveGeminiKey(geminiKeyInput);
                setGeminiKey(geminiKeyInput.trim());
                setGeminiKeyInput("");
                setGeminiMessage({ ok: true, text: "金鑰已存到這台裝置，之後貼文章可按「用 Gemini 解析」。" });
              }}>
              儲存金鑰
            </button>
            <button className="btn secondary" disabled={geminiBusy || (!geminiKey && !geminiKeyInput.trim())}
              onClick={() => void handleTestGeminiKey()}>
              {geminiBusy ? `處理中…（已等待 ${geminiElapsed} 秒）` : "測試金鑰"}
            </button>
            {geminiKey && (
              <button className="btn secondary" onClick={() => {
                clearGeminiKey(); setGeminiKey(""); setGeminiKeyInput("");
                setGeminiMessage({ ok: true, text: "金鑰已清除。" });
              }}>
                清除金鑰
              </button>
            )}
          </div>
          {geminiMessage && (
            <p className="small" role="alert"
              style={{ color: geminiMessage.ok ? "#2b8a3e" : "#c92a2a", fontWeight: 600 }}>
              {geminiMessage.text}{geminiBusy && geminiMessage.ok ? `（已等待 ${geminiElapsed} 秒）` : ""}
            </p>
          )}
        </div>
      )}

      {mode === "single" && (<>
      <p className="small muted">貼上文章後按「開始解析」才會解析，不會自動開始；解析後按「開始盤點未對應」才會引導跳到未確認課程。儲存可用 Ctrl+Enter。不同文章評同一門課是不同評價，兩筆都會保留。</p>
      <label>文章文字（分數公開顯示，評價內文只存後台私人整理）</label>
      <textarea ref={textRef} rows={8} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && drafts.length) void handleSave(); }}
        placeholder={"例如：\n傅安德 醫學學術英文表達\n甜度 5/5 涼度 4.5/5 推薦度 5/5\n\n或整篇心得文也可以，貼上後按「開始解析」…"} />
      <div className="grid2">
        <div>
          <label>來源連結（選填，貼上文章含連結會自動帶入）</label>
          <input value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://…" />
        </div>
        <div>
          <label>來源標籤</label>
          <input value={sourceLabel} onChange={(e) => setSourceLabel(e.target.value)} placeholder="Dcard" />
        </div>
      </div>
      {singleDupLink && (
        <p className="small" role="alert" style={{ color: "#c92a2a", fontWeight: 700 }}>
          ⚠ 這篇連結已匯入過（{singleDupLink.count} 筆，{singleDupLink.date}）。可以繼續貼，同來源同課程儲存時會自動跳過；若是同一篇不用再匯入。
        </p>
      )}
      <label>學期（選填，如 1142）</label>
      <input value={semester} onChange={(e) => setSemester(e.target.value)} placeholder="1142" />
      <p>
        <button className="btn secondary" disabled={!canEdit || !text.trim() || parsing} onClick={() => void handleParse()}>
          {parsing ? "解析對應中…" : drafts.length ? "重新解析" : "開始解析"}
        </button>{" "}
        <button className="btn" disabled={!canEdit || !text.trim() || geminiBusy || !geminiKey}
          title={geminiKey ? "" : "先在上方 Gemini 設定貼上金鑰"}
          onClick={() => void handleGeminiParse()}>
          {geminiBusy ? `Gemini 解析中…（已等待 ${geminiElapsed} 秒）` : "✨ 用 Gemini 解析"}
        </button>
        {!geminiKey && <span className="small muted">（先在上方設定金鑰）</span>}
      </p>
      {geminiMessage && (
        <p className="small" role="alert"
          style={{ color: geminiMessage.ok ? "#2b8a3e" : "#c92a2a", fontWeight: 700 }}>
          {geminiMessage.text}
        </p>
      )}
      {message && <p className="small">{message}</p>}
      <p>
        <button className="btn secondary" disabled={!canEdit}
          onClick={() => setDrafts((ds) => [...ds, {
            courseName: "", teacher: "", sweet: null, cool: null, content: null, push: null,
            confidence: 0, warnings: ["手動新增：請填課名/老師/分數並選擇對應課程"],
            headerHint: "手動新增", text: ds.length ? "" : text.trim(), courseId: null,
          }])}>
          ＋手動新增一門
        </button>
      </p>
      {drafts.length > 0 && (
        <div className="row gap wrap" style={{ alignItems: "center", margin: "8px 0" }}>
          {drafts.some((d) => !d.courseId) ? (
            <button className="btn secondary" style={{ borderColor: "#e67700", color: "#e67700", fontWeight: 700 }}
              onClick={() => { setGuiding((g) => ({ ...g, single: true })); jumpToUnmatched("single", drafts, guiding.single ? (jumpCursor.current.single ?? -1) : -1); }}>
              ⚠ 開始盤點未對應（{drafts.filter((d) => !d.courseId).length} 門）
            </button>
          ) : <span className="small" style={{ color: "#2b8a3e", fontWeight: 700 }}>✓ 全部已對應課程</span>}
        </div>
      )}
      {drafts.map((d, i) => (
        <DraftCard key={i} draft={d} index={i} duplicate={duplicateFlags[i] ?? false}
          anchorId={`import-single-${i}`} flash={flashId === `import-single-${i}`}
          courseIndex={courseIndex} onUpdate={updateDraft} onRemove={removeDraft} />
      ))}
      {drafts.length > 0 && (
        <p>
          <button className="btn" disabled={!canEdit || busy || parsing} onClick={() => void handleSave()}>
            {busy ? "儲存中…" : `確認儲存 ${drafts.reduce((n, d) => n + draftSaveCount(d), 0)} 筆（${drafts.length} 門候選，Ctrl+Enter）`}
          </button>
        </p>
      )}
      {saveMessage && (
        <p className="small" role="alert"
          style={{ color: saveMessage.ok ? "#2b8a3e" : "#c92a2a", fontWeight: 600 }}>
          {saveMessage.text}
        </p>
      )}
      </>)}

      {mode === "batch" && (<>
      <p className="small muted">
        連續貼多篇文章一次處理：貼一篇按「加入佇列」再貼下一篇，或一次貼多篇用單獨一行 === 分隔，
        也可以拖放／選取多個 .txt 檔。文章含 Dcard 連結會自動當來源。不同文章評同一門課兩筆都保留，只有同來源重複才跳過。
      </p>
      <div className="card">
        <b className="small">🔗 貼連結自動匯入（新增）</b>
        <p className="small muted">
          一行貼一個 Dcard 文章連結，系統自動抓文章、Gemini 解析、對應課程，
          信心高的直接儲存，不確定的留在下方預覽讓你確認。抓不到會明確提示改貼全文。
          原本貼全文、批次、Gemini 解析、手動新增都保留不變。
        </p>
        <textarea rows={4} value={linkText} onChange={(e) => setLinkText(e.target.value)}
          placeholder={"https://www.dcard.tw/f/nsysu/p/…\nhttps://www.dcard.tw/f/nsysu/p/…"} />
        <div className="row gap wrap" style={{ marginTop: 8 }}>
          <button className="btn" disabled={!canEdit || linkBusy || !linkText.trim()}
            onClick={() => void handleLinkImport()}>
            {linkBusy ? "匯入中…" : "貼連結自動匯入"}
          </button>
        </div>
        {linkStatuses.map((x, i) => (
          <p key={i} className="small" style={{ color: x.ok === false ? "#c92a2a" : x.ok ? "#2b8a3e" : undefined, fontWeight: 600 }}>
            {x.url} — {x.status}
          </p>
        ))}
      </div>
      <div onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); void handleFiles(e.dataTransfer.files); }}>
        <label>批次文章（可拖放 .txt 檔到這裡）</label>
        <textarea ref={batchTextRef} rows={8} value={batchText} onChange={(e) => setBatchText(e.target.value)}
          onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") handleAddBatchText(); }}
          placeholder={"貼上一篇文章按「加入佇列」，或多篇用 === 分隔一次貼上…"} />
      </div>
      <label>這篇來源連結（選填，文章含連結會自動擷取）</label>
      <input value={batchSourceUrl} onChange={(e) => setBatchSourceUrl(e.target.value)} placeholder="https://www.dcard.tw/…" />
      {batchDupLink && (
        <p className="small" role="alert" style={{ color: "#c92a2a", fontWeight: 700 }}>
          ⚠ 這篇連結已匯入過（{batchDupLink.count} 筆，{batchDupLink.date}）。可以繼續加入，同來源同課程儲存時會自動跳過。
        </p>
      )}
      <div className="row gap wrap" style={{ marginTop: 8 }}>
        <button className="btn" disabled={!canEdit || !batchText.trim()} onClick={handleAddBatchText}>
          加入佇列（Ctrl+Enter）
        </button>
        <label className="btn secondary" style={{ cursor: "pointer" }}>
          選取 .txt 檔（可多選）
          <input type="file" accept=".txt,text/plain" multiple hidden
            onChange={(e) => { if (e.target.files) void handleFiles(e.target.files); e.target.value = ""; }} />
        </label>
        <button className="btn" disabled={!canEdit || !queue.length || parsing} onClick={() => void handleParseBatch()}>
          {parsing ? "解析中…" : `全部解析（${queue.length} 篇）`}
        </button>
      </div>
      {queue.length > 0 && (
        <div className="card">
          <b>佇列 {queue.length} 篇</b>
          {queue.map((a, i) => (
            <p key={i} className="small">
              第 {i + 1} 篇：{a.text.replace(/\s+/g, " ").slice(0, 40)}…
              {a.sourceUrl ? `（來源 ${a.sourceUrl}）` : "（無來源連結，以內容指紋判重）"}
              {(() => { const dup = duplicateLinkInfo(a.sourceUrl); return dup ? (
                <span style={{ color: "#c92a2a", fontWeight: 700 }}> ⚠ 已匯入過（{dup.count} 筆，{dup.date}）</span>) : null; })()}
              {(queueDupUrls.get(normalizeSourceUrl(a.sourceUrl)) ?? 0) > 1 && (
                <span style={{ color: "#c92a2a", fontWeight: 700 }}> ⚠ 與佇列中另一篇連結重複</span>)}
              <button className="text-btn" disabled={!canEdit || geminiBusy || !geminiKey}
                title={geminiKey ? "" : "先在上方 Gemini 設定貼上金鑰"}
                onClick={() => void handleGeminiParseBatchArticle(i)}>
                {geminiBusy ? `Gemini 解析中…（已等待 ${geminiElapsed} 秒）` : "✨ 用 Gemini 解析此篇"}
              </button>
              <button className="text-btn" onClick={() => setQueue(queue.filter((_, j) => j !== i))}>移除</button>
            </p>
          ))}
        </div>
      )}
      {batchMessage && (
        <p className="small" role="alert" style={{ color: batchMessage.ok ? "#2b8a3e" : "#c92a2a", fontWeight: 600 }}>
          {batchMessage.text}
        </p>
      )}
      {batchDrafts.length > 0 && (
        <>
          <p className="small">
            總覽：共 {batchStats.articles} 篇、{batchStats.total} 門，自動對應 {batchStats.total - batchStats.review} 門、
            需確認 {batchStats.review} 門、同來源重複 {batchStats.duplicates} 門，已勾選儲存 {batchStats.included} 筆。
            只有需確認的展開，其餘收合。
          </p>
          <div className="row gap wrap" style={{ alignItems: "center", margin: "8px 0" }}>
            <button className="btn" disabled={!canEdit || busy} onClick={() => void handleSaveBatch()}>
              {busy ? "儲存中…" : `一鍵儲存全部（已勾選 ${batchStats.included} 門候選、將存 ${batchDrafts.filter((d) => d.include).reduce((n, d) => n + draftSaveCount(d), 0)} 筆）`}
            </button>
            {batchDrafts.some((d) => !d.courseId) ? (
              <button className="btn secondary" style={{ borderColor: "#e67700", color: "#e67700", fontWeight: 700 }}
                onClick={() => { setGuiding((g) => ({ ...g, batch: true })); jumpToUnmatched("batch", batchDrafts, guiding.batch ? (jumpCursor.current.batch ?? -1) : -1); }}>
                ⚠ 開始盤點未對應（{batchDrafts.filter((d) => !d.courseId).length} 門）
              </button>
            ) : <span className="small" style={{ color: "#2b8a3e", fontWeight: 700 }}>✓ 全部已對應課程</span>}
          </div>
          {batchDrafts.map((d, i) => {
            const review = candidateNeedsReview(d, d.courseId, d.duplicate);
            const expanded = review || expandedBatch.includes(i);
            const course = d.courseId ? courseIndex.byId.get(d.courseId) : undefined;
            return (
              <div key={i} id={`import-batch-${i}`}>
                <div className={flashId === `import-batch-${i}` ? "card card-flash" : "card"}
                  style={{ padding: "8px 12px",
                    ...(!d.courseId ? { border: "2px solid #e67700", background: "#fff8e6" } : {}) }}>
                  <label style={{ display: "flex", gap: 8, alignItems: "center", margin: 0 }}>
                    <input type="checkbox" checked={d.include} style={{ width: "auto" }}
                      onChange={(e) => setBatchDrafts(batchDrafts.map((x, j) => j === i ? { ...x, include: e.target.checked } : x))} />
                    <span className="small">
                      第 {d.articleIndex + 1} 篇・<b>{course?.nameZh ?? d.courseName}</b>・{course?.teacher ?? d.teacher}
                      ・甜 {fmtScore(d.sweet)} 涼 {fmtScore(d.cool)} 料 {fmtScore(d.content)} 推 {fmtScore(d.push)}
                      {d.grade ? `・成績 ${d.grade}` : ""}
                      {draftSaveCount(d) > 1 ? `・將存 ${draftSaveCount(d)} 門` : ""}
                      {!d.courseId ? "・⚠ 未對應課程" : d.duplicate ? "・⚠ 同來源重複，儲存會跳過" : review ? "・⚠ 需確認" : "・✓ 自動對應"}
                    </span>
                    {!review && (
                      <button className="text-btn" onClick={() =>
                        setExpandedBatch(expanded ? expandedBatch.filter((x) => x !== i) : [...expandedBatch, i])}>
                        {expanded ? "收合" : "展開修改"}
                      </button>
                    )}
                  </label>
                </div>
                {expanded && (
                  <DraftCard draft={d} index={i} duplicate={d.duplicate}
                    courseIndex={courseIndex} onUpdate={updateBatchDraft} onRemove={removeBatchDraft} />
                )}
              </div>
            );
          })}
          <p>
            <button className="btn" disabled={!canEdit || busy} onClick={() => void handleSaveBatch()}>
              {busy ? "儲存中…" : `一鍵儲存全部（已勾選 ${batchStats.included} 門候選、將存 ${batchDrafts.filter((d) => d.include).reduce((n, d) => n + draftSaveCount(d), 0)} 筆）`}
            </button>
          </p>
        </>
      )}
      </>)}


      {unmatchedConfirm && (
        <div className="card" role="alert" id="unmatched-confirm" style={{ borderColor: "#e67700" }}>
          <p className="small" style={{ color: "#e67700", fontWeight: 700 }}>
            ⚠ 有 {unmatchedConfirm.names.length} 門還沒選對應課程：{unmatchedConfirm.names.join("、")}。
            先存待對應的話不會公開、不計入平均，之後可在編輯模式補對應。
          </p>
          <div className="row gap wrap">
            <button className="btn secondary" onClick={() => {
              const kind = unmatchedConfirm.kind;
              setUnmatchedConfirm(null);
              if (kind === "single") jumpToUnmatched("single", drafts);
              else jumpToUnmatched("batch", batchDrafts);
            }}>
              回去選對應（跳到未對應那門）
            </button>
            <button className="btn" disabled={busy} onClick={() => {
              const kind = unmatchedConfirm.kind;
              setUnmatchedConfirm(null);
              if (kind === "single") void handleSave(true); else void handleSaveBatch(true);
            }}>
              先存待對應
            </button>
          </div>
        </div>
      )}

      {mode === "edit" && (<>
        <p className="small muted">
          一鍵編輯所有已匯入紀錄：和匯入候選相同的卡片，可改分數、評價內文、對應課程、僅自己看與狀態，
          改完按「儲存全部修改」只寫有改的筆數。修改會自動暫存，刷新不遺失。
        </p>
        <p className="small muted">
          全部 {editRecords.length} 筆＝公開分數紀錄 {editRecords.filter((r) => r.scoreId).length} 筆
          ＋僅心得筆記 {editRecords.filter((r) => !r.scoreId).length} 筆（無分數／僅自己看，單篇匯入下方清單不列這部分）；
          待對應＝尚未對應到課程，與單篇清單定義相同。
        </p>
        <div className="tabs" style={{ marginBottom: 10 }}>
          {([["all", `全部 ${editRecords.length}`],
            ["pending", `待對應 ${editRecords.filter((r) => !r.courseId).length}`],
            ["noscore", `無分數 ${editRecords.filter((r) => r.sweet == null && r.cool == null && r.content == null && r.push == null).length}`], ["group", "依來源文章分組"]] as const).map(([v, label]) => (
            <button key={v} className={editFilter === v ? "tab active" : "tab"}
              onClick={() => { setEditFilter(v); setEditPage(0); }}>{label}</button>
          ))}
        </div>
        <input value={editSearch} placeholder="搜尋課名、老師、內文或來源連結…"
          onChange={(e) => { setEditSearch(e.target.value); setEditPage(0); }} />
        <p className="small">
          顯示 {editVisible.length} 筆{editDirtyCount ? `・已修改 ${editDirtyCount} 筆未儲存` : ""}
        </p>
        <div className="row gap wrap" style={{ alignItems: "center", margin: "8px 0" }}>
          {editRecords.some((r) => !r.courseId && !r.deleted) ? (
            <button className="btn secondary" style={{ borderColor: "#e67700", color: "#e67700", fontWeight: 700 }}
              onClick={() => {
                setGuiding((g) => ({ ...g, edit: true }));
                const pending = editRecords.filter((r) => !r.courseId && !r.deleted);
                const cur = guiding.edit ? (jumpCursor.current.edit ?? -1) : -1;
                const target = pending[(cur + 1) % pending.length];
                jumpCursor.current.edit = pending.indexOf(target);
                setEditFilter("pending"); setEditSearch("");
                setEditPage(Math.floor(pending.indexOf(target) / EDIT_PAGE_SIZE));
                setExpandedEdit((prev) => [...new Set([...prev, target.key])]);
                scrollToCard(`import-edit-${target.key}`);
              }}>
              ⚠ 開始盤點未對應（{editRecords.filter((r) => !r.courseId && !r.deleted).length} 門）
            </button>
          ) : <span className="small" style={{ color: "#2b8a3e", fontWeight: 700 }}>✓ 全部已對應課程</span>}
        </div>
        <p>
          <button className="btn" disabled={!canEdit || busy || !editDirtyCount}
            onClick={() => void handleSaveEdits()}>
            {busy ? "儲存中…" : `儲存全部修改（${editDirtyCount} 筆）`}
          </button>
        </p>
        {editMessage && (
          <p className="small" role="alert"
            style={{ color: editMessage.ok ? "#2b8a3e" : "#c92a2a", fontWeight: 600 }}>
            {editMessage.text}
          </p>
        )}
        {!existingLoaded && <p className="muted">載入已匯入紀錄中…</p>}
        {editPageItems.map((r, idx) => {
          const globalIndex = editRecords.indexOf(r);
          const expanded = expandedEdit.includes(r.key);
          const dirty = editSnapshot(r) !== r.orig;
          const prev = idx > 0 ? editPageItems[idx - 1] : null;
          const showGroupHeader = editFilter === "group" &&
            (!prev || normalizeSourceUrl(prev.sourceUrl) !== normalizeSourceUrl(r.sourceUrl));
          const course = r.courseId ? courseIndex.byId.get(r.courseId) : undefined;
          return (
            <div key={r.key}>
              {showGroupHeader && (
                <p className="small" style={{ fontWeight: 700, marginTop: 14 }}>
                  來源文章：{r.sourceUrl
                    ? <a href={r.sourceUrl} target="_blank" rel="noreferrer" style={{ color: "#c2255c" }}>{r.sourceUrl}</a>
                    : "（無來源連結）"}
                </p>
              )}
              <div id={`import-edit-${r.key}`}
                className={flashId === `import-edit-${r.key}` ? "card card-flash" : "card"}
                style={{ padding: "8px 12px", opacity: r.deleted ? 0.5 : 1,
                  ...(!r.courseId && !r.deleted ? { border: "2px solid #e67700", background: "#fff8e6" } : {}) }}>
                <span className="small">
                  <b>{course?.nameZh ?? r.courseName}</b>・{course?.teacher ?? r.teacher}
                  ・甜 {fmtScore(r.sweet)} 涼 {fmtScore(r.cool)} 料 {fmtScore(r.content)} 推 {fmtScore(r.push)}
                  {r.grade ? `・成績 ${r.grade}` : ""}
                  {draftSaveCount(r) > 1 ? `・將複製存 ${draftSaveCount(r)} 門` : ""}
                  {r.courseId ? "" : "・⚠ 未對應課程"}
                  {r.status === "hidden" ? "・已隱藏" : ""}
                  {r.adminOnly ? "・僅自己看" : ""}
                  {r.deleted ? "・已標記刪除" : dirty ? "・✎ 已修改" : ""}
                </span>
                <button className="text-btn" onClick={() =>
                  setExpandedEdit(expanded ? expandedEdit.filter((x) => x !== r.key) : [...expandedEdit, r.key])}>
                  {expanded ? "收合" : "展開編輯"}
                </button>
              </div>
              {expanded && (<>
                <DraftCard draft={r} index={globalIndex} duplicate={false}
                  flash={flashId === `import-edit-${r.key}`}
                  courseIndex={courseIndex} onUpdate={updateEditRecord}
                  removeLabel={r.deleted ? "取消刪除" : "刪除此筆"}
                  onRemove={(i) => setEditRecords(editRecords.map((x, j) =>
                    j === i ? { ...x, deleted: !x.deleted } : x))} />
                <div className="card">
                  <div className="grid2">
                    <div>
                      <label>來源連結</label>
                      <input value={r.sourceUrl} placeholder="https://…"
                        onChange={(e) => setEditRecords(editRecords.map((x) =>
                          x.key === r.key ? { ...x, sourceUrl: e.target.value } : x))} />
                    </div>
                    <div>
                      <label>來源標籤</label>
                      <input value={r.sourceLabel}
                        onChange={(e) => setEditRecords(editRecords.map((x) =>
                          x.key === r.key ? { ...x, sourceLabel: e.target.value } : x))} />
                    </div>
                    <div>
                      <label>狀態</label>
                      <select value={r.status}
                        onChange={(e) => setEditRecords(editRecords.map((x) =>
                          x.key === r.key ? { ...x, status: e.target.value as ExternalScoreStatus } : x))}>
                        <option value="active">公開（計入平均與排行榜）</option>
                        <option value="hidden">隱藏</option>
                        <option value="pending">待對應（不公開）</option>
                      </select>
                    </div>
                  </div>
                  <div className="row gap wrap">
                    {r.status !== "hidden" ? (
                      <button className="btn secondary" onClick={() => setEditRecords(editRecords.map((x) =>
                        x.key === r.key ? { ...x, status: "hidden" as const } : x))}>
                        隱藏此筆
                      </button>
                    ) : (
                      <button className="btn secondary" onClick={() => setEditRecords(editRecords.map((x) =>
                        x.key === r.key ? { ...x, status: "active" as const } : x))}>
                        恢復顯示
                      </button>
                    )}
                  </div>
                </div>
              </>)}
            </div>
          );
        })}
        {editPageCount > 1 && (
          <div className="row gap wrap" style={{ marginTop: 10 }}>
            <button className="btn secondary" disabled={editPage <= 0}
              onClick={() => setEditPage(Math.max(0, editPage - 1))}>上一頁</button>
            <span className="small">第 {Math.min(editPage, editPageCount - 1) + 1} / {editPageCount} 頁（每頁 {EDIT_PAGE_SIZE} 筆）</span>
            <button className="btn secondary" disabled={editPage >= editPageCount - 1}
              onClick={() => setEditPage(Math.min(editPageCount - 1, editPage + 1))}>下一頁</button>
          </div>
        )}
        <p style={{ marginTop: 10 }}>
          <button className="btn" disabled={!canEdit || busy || !editDirtyCount}
            onClick={() => void handleSaveEdits()}>
            {busy ? "儲存中…" : `儲存全部修改（${editDirtyCount} 筆）`}
          </button>
        </p>
      </>)}

      {mode !== "edit" && <ExistingList existing={existing} existingNotes={existingNotes} courseIndex={courseIndex} canEdit={canEdit} onChanged={reload} />}
    </div>
  );
}
