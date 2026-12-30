"use client";
import { useEffect, useMemo, useState } from "react";
import { deptLabel, GRADE_OPTIONS, type Course, ExternalScore, PrivateNote } from "@/lib/types";
import {
  loadPrivateNotes, addPrivateNote, updatePrivateNote, deletePrivateNote,
} from "@/lib/privateNotes";
import { buildCourseIndex, searchCourses, computeAutoPush, contentFingerprint } from "@/lib/manualImport";
import { loadExternalScores, updateExternalScore, saveExternalScores, setExternalScoreStatus } from "@/lib/externalScores";
import { findMatchingScores, syncPatch, resolveEditedStatus } from "@/lib/importSync";

/** 輸入停頓約 180ms 後才更新，避免每打一字就掃全目錄搜尋。 */
function useDebounced<T>(value: T, ms = 180): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

const fmtScore = (v: number | null) => (v == null ? "—" : v.toFixed(1));
const fmtDate = (t: number) =>
  new Date(t).toLocaleDateString("zh-TW", { year: "numeric", month: "2-digit", day: "2-digit" });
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

const parseScoreInput = (v: string): number | null => {
  const n = parseFloat(v);
  return Number.isFinite(n) && n >= 0 && n <= 5 ? Math.round(n * 100) / 100 : null;
};

interface CourseGroup {
  key: string;
  courseId: string | null;
  courseName: string;
  teacher: string;
  notes: PrivateNote[];
}

/**
 * 後台私人評價整理：依課程分類瀏覽手動匯入的評價內文。
 * 資料在 privateNotes 集合，只有管理員看得到，前台不顯示。
 */
export default function PrivateNotes({
  courses, canEdit, createdBy,
}: {
  courses: Course[];
  canEdit: boolean;
  createdBy: string;
}) {
  const [notes, setNotes] = useState<PrivateNote[]>([]);
  const [scores, setScores] = useState<ExternalScore[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  // 手動新增
  const [addSearch, setAddSearch] = useState("");
  const [addCourseId, setAddCourseId] = useState<string | null>(null);
  const [addText, setAddText] = useState("");
  const [addScores, setAddScores] = useState<{ sweet: number | null; cool: number | null; content: number | null; push: number | null }>(
    { sweet: null, cool: null, content: null, push: null }
  );
  const [addSourceUrl, setAddSourceUrl] = useState("");
  const [addGrade, setAddGrade] = useState<string | undefined>(undefined);
  // 編輯中
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [editScores, setEditScores] = useState<{ sweet: number | null; cool: number | null; content: number | null; push: number | null }>(
    { sweet: null, cool: null, content: null, push: null }
  );
  const [reassignSearch, setReassignSearch] = useState("");
  const [editSemester, setEditSemester] = useState("");
  const [editSourceUrl, setEditSourceUrl] = useState("");
  const [editSourceLabel, setEditSourceLabel] = useState("");
  const [editGrade, setEditGrade] = useState<string | undefined>(undefined);
  const [editAdminOnly, setEditAdminOnly] = useState(false);
  const [addAdminOnly, setAddAdminOnly] = useState(false);
  const [busy, setBusy] = useState(false);

  async function reload() {
    try { setNotes(await loadPrivateNotes()); }
    catch { setMessage("私人筆記讀取失敗，請確認管理員權限。"); }
    try { setScores(await loadExternalScores()); } catch { /* 同步用，讀不到就不自動同步 */ }
    finally { setLoading(false); }
  }

  /** 編輯/改對應後同步公開分數（配對用編輯前的值；配不到或多筆不亂改，回傳說明文字）。 */
  async function syncToExternal(
    before: PrivateNote,
    fields: Parameters<typeof syncPatch>[0],
    adminOnly: boolean
  ): Promise<string> {
    const matched = findMatchingScores(before, scores);
    const hasScore = fields.sweet != null || fields.cool != null ||
      fields.content != null || fields.push != null;
    if (matched.length > 1) {
      return `注意：配到 ${matched.length} 筆公開分數，未自動同步，請到手動匯入清單確認。`;
    }
    if (matched.length === 0) {
      // 無分數私人心得補上分數且取消僅自己看 → 轉為一般匯入紀錄公開計分
      if (!adminOnly && hasScore) {
        const push = fields.push ?? computeAutoPush(fields.sweet, fields.cool, fields.content ?? null);
        const r = await saveExternalScores([{
          ...syncPatch({ ...fields, push }),
          pushAuto: fields.push == null,
          fingerprint: before.fingerprint ?? contentFingerprint({ ...fields, push, text: before.text }),
          status: fields.courseId ? "active" : "pending",
          createdBy,
        }], scores);
        if (r.saved.length) {
          return fields.courseId
            ? "已補分數並轉為公開匯入紀錄，計入平均與排行榜。"
            : "已補分數轉為匯入紀錄（待對應課程，補對應後公開）。";
        }
        return "公開分數建立時被判定同來源重複，未新增，請到手動匯入清單確認。";
      }
      return "";
    }
    const target = matched[0];
    if (adminOnly || !hasScore) {
      if (target.status !== "hidden") await setExternalScoreStatus(target.id, "hidden", scores);
      return adminOnly ? "公開分數已隱藏，不再計入平均（僅自己看）。" : "公開分數已隱藏，不再計入平均（無分數心得朋友仍看得到）。";
    }
    const status = resolveEditedStatus(target.status, target.status, fields.courseId);
    await updateExternalScore(target.id, { ...syncPatch(fields), status }, scores);
    return status === "active" && target.status !== "active"
      ? "公開分數已同步並轉為公開，計入平均。"
      : "公開分數已同步。";
  }
  useEffect(() => { void reload(); }, []);

  const groups = useMemo<CourseGroup[]>(() => {
    const map = new Map<string, CourseGroup>();
    for (const n of notes) {
      const key = n.courseId ?? `pending|${n.courseName}|${n.teacher}`;
      const g = map.get(key) ?? {
        key, courseId: n.courseId, courseName: n.courseName, teacher: n.teacher, notes: [],
      };
      g.notes.push(n);
      map.set(key, g);
    }
    return [...map.values()].sort((a, b) =>
      b.notes.length - a.notes.length || a.courseName.localeCompare(b.courseName, "zh-TW"));
  }, [notes]);

  const filteredGroups = useMemo(() => groups.filter((g) =>
    !q.trim() || (g.courseName + g.teacher).includes(q.trim())), [groups, q]);
  const selected = groups.find((g) => g.key === selectedKey) ?? null;

  // 目錄索引只建一次；搜尋輸入 debounce 後才查，結果上限 8 筆
  const courseIndex = useMemo(() => buildCourseIndex(courses), [courses]);
  const debouncedAddSearch = useDebounced(addSearch);
  const debouncedReassignSearch = useDebounced(reassignSearch);
  const addResults = useMemo(
    () => searchCourses(courseIndex, debouncedAddSearch, 8),
    [courseIndex, debouncedAddSearch]
  );
  const reassignResults = useMemo(
    () => searchCourses(courseIndex, debouncedReassignSearch, 8),
    [courseIndex, debouncedReassignSearch]
  );

  const adminOnlyNoScore = notes.filter((n) => n.adminOnly === true &&
    n.sweet == null && n.cool == null && (n.content ?? null) == null && n.push == null);
  async function handleOpenToFriends() {
    setBusy(true);
    try {
      for (const n of adminOnlyNoScore) await updatePrivateNote(n.id, { adminOnly: false }, notes);
      setMessage(`已開放 ${adminOnlyNoScore.length} 筆無分數心得給邀請碼朋友看。`);
      await reload();
    } catch { setMessage("開放失敗，請確認管理員權限與網路。"); }
    finally { setBusy(false); }
  }

  async function handleAdd() {
    const course = addCourseId ? courseIndex.byId.get(addCourseId) : undefined;
    if (!course || !addText.trim()) { setMessage("請先選課程並填寫評價內容。"); return; }
    try {
      await addPrivateNote({
        courseId: course.id, courseName: course.nameZh, teacher: course.teacher,
        ...addScores, grade: addGrade, text: addText.trim(),
        adminOnly: addAdminOnly,
        sourceUrl: addSourceUrl.trim() || undefined, sourceLabel: "手動筆記", createdBy,
      });
      setAddText(""); setAddSourceUrl(""); setAddGrade(undefined);
      setAddScores({ sweet: null, cool: null, content: null, push: null }); setAddAdminOnly(false);
      setMessage("已新增一筆私人筆記。");
      setSelectedKey(course.id);
      await reload();
    } catch { setMessage("新增失敗，請確認管理員權限。"); }
  }

  async function handleSaveEdit(n: PrivateNote) {
    setBusy(true);
    setMessage("儲存中…");
    try {
      const fields = {
        courseId: n.courseId, courseName: n.courseName, teacher: n.teacher,
        ...editScores, grade: editGrade,
        semester: editSemester.trim() || undefined,
        sourceUrl: editSourceUrl.trim() || undefined,
        sourceLabel: editSourceLabel.trim() || "外部來源",
      };
      const adminOnly = editAdminOnly;
      await updatePrivateNote(n.id, { text: editText.trim(), ...fields, adminOnly }, notes);
      const syncText = await syncToExternal(n, fields, adminOnly);
      setEditingId(null);
      setMessage(`已儲存修改。${syncText}`);
      await reload();
    } catch (e) {
      const code = (e as { code?: string })?.code ?? (e instanceof Error ? e.message : String(e));
      setMessage(`儲存失敗（${code}），請確認管理員權限與網路。`);
    } finally { setBusy(false); }
  }

  async function handleReassign(n: PrivateNote, course: Course) {
    setBusy(true);
    setMessage("對應中…");
    try {
      const fields = {
        courseId: course.id, courseName: course.nameZh, teacher: course.teacher,
        sweet: n.sweet, cool: n.cool, content: n.content ?? null, push: n.push,
        grade: n.grade,
        semester: n.semester, sourceUrl: n.sourceUrl, sourceLabel: n.sourceLabel,
      };
      await updatePrivateNote(n.id, {
        courseId: course.id, courseName: course.nameZh, teacher: course.teacher,
      }, notes);
      const syncText = await syncToExternal(n, fields, n.adminOnly === true);
      setReassignSearch("");
      setMessage(`已對應到「${course.nameZh}・${course.teacher}」。${syncText}`);
      setSelectedKey(course.id);
      await reload();
    } catch (e) {
      const code = (e as { code?: string })?.code ?? (e instanceof Error ? e.message : String(e));
      setMessage(`對應失敗（${code}），請確認管理員權限與網路。`);
    } finally { setBusy(false); }
  }

  return (
    <div>
      <h2>評價整理（私人）</h2>
      <p className="small muted">
        手動匯入的評價內文依課程整理在這裡。一般心得與無分數私人心得，邀請碼成員都可在課程頁看到；<b>只有標「僅自己看」的只有管理員看得到</b>。
        共 {notes.length} 筆、{groups.length} 門課。
      </p>
      {message && <p className="small">{message}</p>}
      {loading && <p className="muted">讀取中…</p>}
      {adminOnlyNoScore.length > 0 && (
        <p>
          <button className="btn" disabled={!canEdit || busy} onClick={handleOpenToFriends}>
            把僅自己看的無分數心得開放給朋友（{adminOnlyNoScore.length} 筆）
          </button>
        </p>
      )}

      <div className="card">
        <b>手動新增筆記</b>
        <label>搜尋課程</label>
        <input value={addSearch} onChange={(e) => setAddSearch(e.target.value)}
          placeholder="輸入課名或老師搜尋…" />
        {addResults.map((c) => (
          <p key={c.id} className="small">
            <button className="text-btn"
              onClick={() => { setAddCourseId(c.id); setAddSearch(`${c.nameZh}・${c.teacher}`); }}>
              選 {c.nameZh}・{c.teacher}・{deptLabel(c)}・最近開課 {c.semester ?? "—"}
            </button>
          </p>
        ))}
        <div className="grid2">
          {(["sweet", "cool", "content", "push"] as const).map((f) => (
            <div key={f}>
              <label>{{ sweet: "甜（選填）", cool: "涼（選填）", content: "料（選填）", push: "推（選填）" }[f]}</label>
              <input inputMode="decimal" value={addScores[f] ?? ""}
                onChange={(e) => setAddScores({ ...addScores, [f]: parseScoreInput(e.target.value) })} />
            </div>
          ))}
          <div>
            <label>來源連結（選填）</label>
            <input value={addSourceUrl} onChange={(e) => setAddSourceUrl(e.target.value)} placeholder="https://…" />
          </div>
          <div>
            <label>修課成績（選填）</label>
            <GradeSelect value={addGrade} onChange={setAddGrade} />
          </div>
        </div>
        <p className="small">
          <label style={{ display: "inline-flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
            <input type="checkbox" style={{ width: "auto" }} checked={addAdminOnly}
              onChange={(e) => setAddAdminOnly(e.target.checked)} />
            僅自己看（邀請碼成員也看不到；不勾則朋友看得到）
          </label>
        </p>
        <label>評價內容</label>
        <textarea rows={4} value={addText} onChange={(e) => setAddText(e.target.value)}
          placeholder="寫下這門課的評價整理…" />
        <p>
          <button className="btn" disabled={!canEdit || !addCourseId || !addText.trim()} onClick={handleAdd}>
            新增筆記
          </button>
        </p>
      </div>

      <input placeholder="搜尋課名或老師…" value={q} onChange={(e) => setQ(e.target.value)} />
      {!loading && filteredGroups.length === 0 && (
        <p className="muted">尚無私人筆記。用「手動匯入」貼文章，或在上方手動新增。</p>
      )}
      <div className="grid2" style={{ alignItems: "start", marginTop: 12 }}>
        <div>
          {filteredGroups.map((g) => (
            <div key={g.key} className="card">
              <button className="text-btn" style={{ fontWeight: 700, fontSize: 16 }}
                onClick={() => setSelectedKey(g.key === selectedKey ? null : g.key)}>
                {g.courseName}
              </button>
              <div className="small muted">
                {g.teacher}・{g.notes.length} 筆評價
                {!g.courseId && "・待對應課程"}
              </div>
            </div>
          ))}
        </div>
        <div>
          {!selected && filteredGroups.length > 0 && (
            <p className="muted">點左邊一門課，看這門課的全部評價。</p>
          )}
          {selected && (
            <div>
              <h3 style={{ marginTop: 0 }}>
                {selected.courseName}・{selected.teacher}（{selected.notes.length} 筆）
              </h3>
              {selected.notes.map((n) => (
                <div key={n.id} className="card">
                  <div className="small muted">
                    甜 {fmtScore(n.sweet)}・涼 {fmtScore(n.cool)}・料 {fmtScore(n.content ?? null)}・推 {fmtScore(n.push)}
                    {n.grade ? `・修課成績 ${n.grade}` : ""}
                    {n.adminOnly ? "・僅自己看" : ""}
                    {n.sweet == null && n.cool == null && (n.content ?? null) == null && n.push == null ? "・無分數私人心得" : ""}
                    {n.semester ? `・${n.semester}` : ""}・{fmtDate(n.createdAt)}
                    ・來源：{n.sourceLabel}
                    {n.sourceUrl && (
                      <>・<a href={n.sourceUrl} target="_blank" rel="noreferrer" style={{ color: "#c2255c" }}>原文連結</a></>
                    )}
                  </div>
                  {editingId === n.id ? (
                    <div>
                      <div className="grid2">
                        {(["sweet", "cool", "content", "push"] as const).map((f) => (
                          <div key={f}>
                            <label>{{ sweet: "甜", cool: "涼", content: "料", push: "推" }[f]}</label>
                            <input inputMode="decimal" value={editScores[f] ?? ""}
                              onChange={(e) => setEditScores({ ...editScores, [f]: parseScoreInput(e.target.value) })} />
                          </div>
                        ))}
                      </div>
                      <div className="grid2">
                        <div>
                          <label>學期（如 1112）</label>
                          <input value={editSemester} onChange={(e) => setEditSemester(e.target.value)} />
                        </div>
                        <div>
                          <label>來源標籤</label>
                          <input value={editSourceLabel} onChange={(e) => setEditSourceLabel(e.target.value)} />
                        </div>
                        <div>
                          <label>修課成績（選填）</label>
                          <GradeSelect value={editGrade} onChange={setEditGrade} />
                        </div>
                      </div>
                      <label>來源連結</label>
                      <input value={editSourceUrl} onChange={(e) => setEditSourceUrl(e.target.value)} placeholder="https://…" />
                      <p className="small">
                        <label style={{ display: "inline-flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
                          <input type="checkbox" style={{ width: "auto" }}
                            checked={editAdminOnly}
                            onChange={(e) => setEditAdminOnly(e.target.checked)} />
                          僅自己看（邀請碼成員也看不到；補上分數並取消勾選會轉為公開匯入紀錄）
                        </label>
                      </p>
                      <textarea rows={6} value={editText} onChange={(e) => setEditText(e.target.value)} />
                      <div className="row gap wrap">
                        <button className="btn" disabled={!canEdit || busy} onClick={() => handleSaveEdit(n)}>
                          {busy ? "儲存中…" : "儲存"}
                        </button>
                        <button className="btn secondary" onClick={() => setEditingId(null)}>取消</button>
                      </div>
                    </div>
                  ) : (
                    <div>
                      <p style={{ whiteSpace: "pre-wrap" }}>{n.text}</p>
                      <div className="row gap wrap">
                        <button className="btn secondary" disabled={!canEdit}
                          onClick={() => {
                            setEditingId(n.id); setEditText(n.text);
                            setEditScores({ sweet: n.sweet, cool: n.cool, content: n.content ?? null, push: n.push });
                            setEditSemester(n.semester ?? "");
                            setEditSourceUrl(n.sourceUrl ?? "");
                            setEditSourceLabel(n.sourceLabel);
                            setEditGrade(n.grade);
                            setEditAdminOnly(n.adminOnly === true);
                          }}>
                          編輯
                        </button>
                        <button className="btn secondary" disabled={!canEdit}
                          onClick={async () => {
                            if (confirm(`刪除「${n.courseName}」這筆私人筆記？`)) {
                              await deletePrivateNote(n.id, notes); await reload();
                            }
                          }}>
                          刪除
                        </button>
                      </div>
                      <label>{n.courseId ? "改對應課程" : "補對應課程"}</label>
                      <input value={reassignSearch}
                        onChange={(e) => setReassignSearch(e.target.value)}
                        placeholder="輸入課名或老師搜尋…" />
                      {reassignResults.map((c) => (
                        <p key={c.id} className="small">
                          <button className="text-btn" disabled={!canEdit}
                            onClick={() => handleReassign(n, c)}>
                            對應到 {c.nameZh}・{c.teacher}・{deptLabel(c)}・最近開課 {c.semester ?? "—"}
                          </button>
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
