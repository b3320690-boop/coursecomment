"use client";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MANUAL_IMPORT_DRAFT_KEY, saveDraft, loadDraft, clearDraft, formatDraftTime,
} from "@/lib/drafts";
import type { Course, ExternalScore } from "@/lib/types";
import {
  parseManualImport, matchCourses, autoMatch, externalScoreKey,
  buildCourseIndex, searchCourses,
  type CourseIndex, type ImportCandidate,
} from "@/lib/manualImport";
import {
  loadExternalScores, saveExternalScores, setExternalScoreStatus, deleteExternalScore,
} from "@/lib/externalScores";
import { loadPrivateNotes, savePrivateNotes } from "@/lib/privateNotes";
import type { PrivateNote } from "@/lib/types";

interface Draft extends ImportCandidate {
  courseId: string | null;
}

/** 手動匯入草稿（只存這台裝置的 localStorage，刷新不遺失；儲存成功後清除）。 */
interface ManualImportDraft {
  text: string;
  sourceUrl: string;
  sourceLabel: string;
  semester: string;
  drafts: Draft[];
}

const fmtScore = (v: number | null) => (v == null ? "—" : v.toFixed(1));
const parseScoreInput = (v: string): number | null => {
  const n = parseFloat(v);
  return Number.isFinite(n) && n >= 1 && n <= 5 ? Math.round(n * 10) / 10 : null;
};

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
  draft: d, index, duplicate, courseIndex, onUpdate, onRemove,
}: {
  draft: Draft;
  index: number;
  duplicate: boolean;
  courseIndex: CourseIndex;
  onUpdate: (i: number, patch: Partial<Draft>) => void;
  onRemove: (i: number) => void;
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
  return (
    <div className="card">
      <div className="row between wrap gap">
        <b>候選 {index + 1}</b>
        <span className="small muted">信心 {Math.round(d.confidence * 100)}%{d.headerHint ? `・${d.headerHint}` : ""}</span>
      </div>
      {d.warnings.map((w) => <p key={w} className="small" style={{ color: "#e67700" }}>⚠ {w}</p>)}
      {duplicate && <p className="small" style={{ color: "#c2255c" }}>⚠ 與既有匯入重複（同一來源連結＋課程），儲存時會跳過。</p>}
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
            <input inputMode="decimal" value={d[f] ?? ""}
              onChange={(e) => onUpdate(index, { [f]: parseScoreInput(e.target.value) })} />
          </div>
        ))}
        <div>
          <label>修課學期（如 1112）</label>
          <input value={d.semester ?? ""} placeholder="文章沒寫可留空"
            onChange={(e) => onUpdate(index, { semester: e.target.value.trim() || undefined })} />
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
            {m.course.nameZh}・{m.course.teacher}・{m.course.dept}・開課 {m.course.semesters?.join("/") ?? m.course.semester ?? "—"}（{m.reason}）
          </option>
        ))}
        {selected && !matches.some((m) => m.course.id === selected.id) && (
          <option value={selected.id}>{selected.nameZh}・{selected.teacher}・{selected.dept}（手動選擇）</option>
        )}
      </select>
      <label>手動搜尋選課</label>
      <input value={search} onChange={(e) => setSearch(e.target.value)}
        placeholder="輸入課名或老師搜尋…" />
      {searchResults.map((c) => (
        <p key={c.id} className="small">
          <button className="text-btn" onClick={() => { onUpdate(index, { courseId: c.id }); setSearch(""); }}>
            選 {c.nameZh}・{c.teacher}・{c.dept}・最近開課 {c.semester ?? "—"}
          </button>
        </p>
      ))}
      <p>
        <button className="btn secondary" onClick={() => onRemove(index)}>
          移除此候選
        </button>
      </p>
    </div>
  );
});

/** 已匯入清單（memo）：在上方打字時不跟著重 render。 */
const ExistingList = memo(function ExistingList({
  existing, canEdit, onChanged,
}: {
  existing: ExternalScore[];
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  return (
    <>
      <h3>已匯入的外部參考分數（{existing.length}）</h3>
      {existing.length === 0 && <p className="muted">尚無匯入紀錄。</p>}
      {existing.map((s) => (
        <div key={s.id} className="card">
          <b>{s.courseName}</b>
          <span className="muted">・{s.teacher}・甜 {fmtScore(s.sweet)} 涼 {fmtScore(s.cool)} 料 {fmtScore(s.content ?? null)} 推 {fmtScore(s.push)}
            ・{s.status === "active" ? "顯示中" : s.status === "hidden" ? "已隱藏" : "待對應"}
            {s.semester ? `・${s.semester}` : ""}</span>
          <p className="small muted">
            來源：{s.sourceLabel}
            {s.sourceUrl && <>・<a href={s.sourceUrl} target="_blank" rel="noreferrer" style={{ color: "#c2255c" }}>原文連結</a></>}
          </p>
          <div className="row gap wrap">
            {s.status !== "hidden" && (
              <button className="btn secondary" disabled={!canEdit}
                onClick={async () => { await setExternalScoreStatus(s.id, "hidden", existing); await onChanged(); }}>
                隱藏
              </button>
            )}
            {s.status === "hidden" && s.courseId && (
              <button className="btn secondary" disabled={!canEdit}
                onClick={async () => { await setExternalScoreStatus(s.id, "active", existing); await onChanged(); }}>
                恢復顯示
              </button>
            )}
            <button className="btn secondary" disabled={!canEdit}
              onClick={async () => {
                if (confirm(`刪除「${s.courseName}」這筆外部參考分數？`)) {
                  await deleteExternalScore(s.id, existing); await onChanged();
                }
              }}>
              刪除
            </button>
          </div>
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
      setDrafts(Array.isArray(d.drafts) ? d.drafts.map((x) => ({
        courseName: typeof x?.courseName === "string" ? x.courseName : "",
        teacher: typeof x?.teacher === "string" ? x.teacher : "",
        sweet: typeof x?.sweet === "number" ? x.sweet : null,
        cool: typeof x?.cool === "number" ? x.cool : null,
        push: typeof x?.push === "number" ? x.push : null,
        content: typeof x?.content === "number" ? x.content : null,
        semester: typeof x?.semester === "string" ? x.semester : undefined,
        confidence: typeof x?.confidence === "number" ? x.confidence : 0,
        warnings: Array.isArray(x?.warnings) ? x.warnings.filter((w) => typeof w === "string") : [],
        headerHint: typeof x?.headerHint === "string" ? x.headerHint : "",
        text: typeof x?.text === "string" ? x.text : "",
        courseId: typeof x?.courseId === "string" ? x.courseId : null,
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
      !semester.trim() && (sourceLabel.trim() === "" || sourceLabel.trim() === "Dcard");
    const t = setTimeout(() => {
      if (empty) {
        clearDraft(MANUAL_IMPORT_DRAFT_KEY);
        setDraftSavedAt(null);
      } else {
        const savedAt = saveDraft<ManualImportDraft>(MANUAL_IMPORT_DRAFT_KEY, {
          text, sourceUrl, sourceLabel, semester, drafts,
        });
        if (savedAt) setDraftSavedAt(savedAt);
      }
    }, 500);
    return () => clearTimeout(t);
  }, [text, sourceUrl, sourceLabel, semester, drafts]);

  const clearImportDraft = useCallback(() => {
    clearDraft(MANUAL_IMPORT_DRAFT_KEY);
    setText(""); setSourceUrl(""); setSourceLabel("Dcard"); setSemester("");
    setDrafts([]); setRestoredAt(null); setDraftSavedAt(null);
    setMessage("已清除暫存草稿。");
  }, []);

  // 目錄索引只建一次（目錄陣列換新才重建），對應與搜尋都重用
  const courseIndex = useMemo(() => buildCourseIndex(courses), [courses]);

  const reload = useCallback(async () => {
    try { setExisting(await loadExternalScores()); } catch { /* 後台清單讀取失敗時保持空 */ }
    try { setExistingNotes(await loadPrivateNotes()); } catch { /* 私人筆記讀取失敗時保持空 */ }
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const existingKeys = useMemo(() => new Set(existing.map(externalScoreKey)), [existing]);

  // 重複旗標一次算好傳給卡片，不在每張卡 render 時重掃
  const duplicateFlags = useMemo(() => {
    const seen = new Set<string>();
    return drafts.map((d) => {
      const key = externalScoreKey({
        courseId: d.courseId, courseName: d.courseName, teacher: d.teacher,
        sourceUrl: sourceUrl.trim() || undefined,
      });
      const dup = existingKeys.has(key) || seen.has(key);
      seen.add(key);
      return dup;
    });
  }, [drafts, existingKeys, sourceUrl]);

  async function handleParse() {
    const candidates = parseManualImport(text);
    if (!candidates.length) {
      setDrafts([]);
      setMessage("沒有解析出課程與分數，請確認貼上內容包含課名與甜/涼/推薦分數（支援「推薦程度：5/5」「甜度 5/5」等寫法）。");
      return;
    }
    // 分批計算對應並讓出主執行緒，解析多門時畫面不凍結
    setParsing(true);
    setMessage(`解析出 ${candidates.length} 門課，正在對應課程…`);
    const next: Draft[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      next.push({
        ...c,
        courseId: autoMatch(matchCourses(c, courseIndex), c.teacher)?.id ?? null,
      });
      if (i % 4 === 3) {
        setDrafts([...next]);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    setDrafts(next);
    setParsing(false);
    const missingCount = candidates.filter((c) => c.sweet == null || c.cool == null || c.push == null).length;
    const noTeacher = candidates.filter((c) => !c.teacher).length;
    setMessage(
      `解析出 ${candidates.length} 門課，請逐筆確認課程對應、分數與評價內文後再儲存。` +
      `分數會顯示在課程頁；評價內文只存後台私人整理，前台不顯示。` +
      (missingCount ? `其中 ${missingCount} 門有分數留空（文章沒寫就不猜，可手動補）。` : "") +
      (noTeacher ? `${noTeacher} 門未辨識到老師。` : "")
    );
  }

  const updateDraft = useCallback((i: number, patch: Partial<Draft>) => {
    setDrafts((ds) => ds.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  }, []);
  const removeDraft = useCallback((i: number) => {
    setDrafts((ds) => ds.filter((_, j) => j !== i));
  }, []);

  async function handleSave() {
    // 先給即時回饋，避免按了像沒反應；任何錯誤都顯示在按鈕旁
    setSaveMessage({ ok: true, text: "儲存中…" });
    const valid = drafts.filter((d) => (d.courseName ?? "").trim() &&
      (d.sweet != null || d.cool != null || d.push != null || (d.text ?? "").trim()));
    if (valid.length === 0) {
      setSaveMessage({ ok: false, text: "沒有可儲存的候選（需課名與至少一項分數或評價內文）。" });
      return;
    }
    setBusy(true);
    const toScoreItem = (d: Draft) => {
      const course = d.courseId ? courseIndex.byId.get(d.courseId) : undefined;
      return {
        courseId: d.courseId,
        courseName: course?.nameZh ?? d.courseName.trim(),
        teacher: course?.teacher ?? (d.teacher ?? "").trim(),
        sweet: d.sweet ?? null, cool: d.cool ?? null, push: d.push ?? null, content: d.content ?? null,
        semester: d.semester || semester.trim() || undefined,
        sourceUrl: sourceUrl.trim() || undefined,
        sourceLabel: sourceLabel.trim() || "外部來源",
        status: d.courseId ? ("active" as const) : ("pending" as const),
        createdBy,
      };
    };
    const toNoteItem = (d: Draft) => {
      const course = d.courseId ? courseIndex.byId.get(d.courseId) : undefined;
      return {
        courseId: d.courseId,
        courseName: course?.nameZh ?? d.courseName.trim(),
        teacher: course?.teacher ?? (d.teacher ?? "").trim(),
        sweet: d.sweet ?? null, cool: d.cool ?? null, push: d.push ?? null, content: d.content ?? null,
        text: (d.text ?? "").trim(),
        semester: d.semester || semester.trim() || undefined,
        sourceUrl: sourceUrl.trim() || undefined,
        sourceLabel: sourceLabel.trim() || "外部來源",
        createdBy,
      };
    };
    // 分數與私人筆記分開儲存：一邊失敗不掩蓋另一邊結果，錯誤原因直接顯示
    let scoreText = "";
    let noteText = "";
    let anySaved = false;
    let anyError = false;
    try {
      const result = await saveExternalScores(
        valid.filter((d) => d.sweet != null || d.cool != null || d.push != null || d.content != null)
          .map(toScoreItem), existing);
      anySaved = anySaved || result.saved.length > 0;
      scoreText = `外部參考分數：儲存 ${result.saved.length} 筆` +
        (result.duplicates.length ? `、已匯入過跳過 ${result.duplicates.length} 筆` : "") +
        (result.saved.some((x) => x.status === "pending") ? "（含待對應）" : "");
    } catch (e) {
      anyError = true;
      const code = (e as { code?: string })?.code ?? (e instanceof Error ? e.message : String(e));
      console.error("saveExternalScores failed", e);
      scoreText = `外部參考分數儲存失敗（${code}）`;
    }
    try {
      const noteResult = await savePrivateNotes(valid.map(toNoteItem), existingNotes);
      anySaved = anySaved || noteResult.saved.length > 0;
      noteText = `評價內文：儲存 ${noteResult.saved.length} 筆` +
        (noteResult.duplicates.length ? `、已匯入過跳過 ${noteResult.duplicates.length} 筆` : "");
    } catch (e) {
      anyError = true;
      const code = (e as { code?: string })?.code ?? (e instanceof Error ? e.message : String(e));
      console.error("savePrivateNotes failed", e);
      noteText = `評價內文儲存失敗（${code}）`;
    } finally { setBusy(false); }

    const summary = `${scoreText}；${noteText}。`;
    if (anyError) {
      // 失敗不清除草稿，可修正後再按一次
      setSaveMessage({ ok: false, text: `${summary}草稿已保留，請確認管理員登入狀態與網路後再試。` });
      await reload();
      return;
    }
    if (!anySaved) {
      // 全部重複：明確告知且保留畫面，不要默默清空讓人以為沒反應
      setSaveMessage({ ok: false, text: `${summary}這批都已匯入過，沒有新增。若要重新匯入，請先在下方已匯入清單刪除舊筆，或更換來源連結。` });
      await reload();
      return;
    }
    setSaveMessage({ ok: true, text: summary });
    setMessage(summary);
    // 儲存成功：清除草稿與表單，避免刷新後又還原已匯入的內容
    clearDraft(MANUAL_IMPORT_DRAFT_KEY);
    setDrafts([]);
    setText(""); setSourceUrl(""); setSourceLabel("Dcard"); setSemester("");
    setRestoredAt(null); setDraftSavedAt(null);
    await reload();
  }

  return (
    <div>
      <h2>手動匯入外部分數</h2>
      <p className="small muted">
        貼上文章文字，系統截取課程、甜／涼／推分數與每門課的評價內文供你確認。
        分數（含甜／涼／料／推）會以「外部參考分數」公開，並與站內評價合併計算平均與排行榜（標示來源組成）；
        <b>評價內文只存進後台「評價整理」私人筆記，前台不顯示、一般使用者看不到</b>。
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
      <label>文章文字（分數公開顯示，評價內文只存後台私人整理）</label>
      <textarea rows={8} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={"例如：\n傅安德 醫學學術英文表達\n甜度 5/5 涼度 4.5/5 推薦度 5/5\n\n或整篇心得文也可以：\n台灣海岸環境 曾以帆\n修課成績：A+\n推薦程度：5/5\n要點名，作業不多…（心得段落會存進後台私人整理）"} />
      <div className="grid2">
        <div>
          <label>來源連結（選填）</label>
          <input value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://…" />
        </div>
        <div>
          <label>來源標籤</label>
          <input value={sourceLabel} onChange={(e) => setSourceLabel(e.target.value)} placeholder="Dcard" />
        </div>
      </div>
      <label>學期（選填，如 1142）</label>
      <input value={semester} onChange={(e) => setSemester(e.target.value)} placeholder="1142" />
      <p>
        <button className="btn" disabled={!canEdit || !text.trim() || parsing} onClick={handleParse}>
          {parsing ? "解析對應中…" : "解析分數"}
        </button>
      </p>
      {!canEdit && <p className="small muted">你的角色沒有內容管理權限（需 super 或 content）。</p>}
      {message && <p className="small">{message}</p>}

      {drafts.map((d, i) => (
        <DraftCard key={i} draft={d} index={i} duplicate={duplicateFlags[i] ?? false}
          courseIndex={courseIndex} onUpdate={updateDraft} onRemove={removeDraft} />
      ))}
      {drafts.length > 0 && (
        <p>
          <button className="btn" disabled={!canEdit || busy || parsing} onClick={handleSave}>
            {busy ? "儲存中…" : `確認儲存 ${drafts.length} 筆`}
          </button>
        </p>
      )}
      {saveMessage && (
        <p className="small" role="alert"
          style={{ color: saveMessage.ok ? "#2b8a3e" : "#c92a2a", fontWeight: 600 }}>
          {saveMessage.text}
        </p>
      )}

      <ExistingList existing={existing} canEdit={canEdit} onChanged={reload} />
    </div>
  );
}
