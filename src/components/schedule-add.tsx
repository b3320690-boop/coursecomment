"use client";
import Link from "next/link";
import { showToast } from "@/components/ui";
import {
  addSectionWithConfirm, conflictsWith, scheduleLabel, useSections, useSelectedSectionIds,
} from "@/lib/schedule";

/** 課程頁「加入排課」：目前學期有開課時列出班別（時間/教室/餘額）逐班加入，
 * 衝堂警告可強制加入；已選班別可移除。沒開課不顯示。 */
export function ScheduleAddCard({ courseId }: { courseId: string }) {
  const { data, loading } = useSections();
  const [selectedIds, setSelectedIds] = useSelectedSectionIds(data?.currentSemester ?? null, true);
  const sections = (data?.sections ?? []).filter((s) => s.courseId === courseId);
  if (loading || sections.length === 0) return null;
  const byId = new Map((data?.sections ?? []).map((s) => [s.id, s]));
  const selected = selectedIds.map((id) => byId.get(id)).filter((s) => !!s);
  return (
    <div className="card">
      <b>本學期班別・加入排課</b>
      <span className="muted small">（{data?.currentSemester ?? ""}，共 {sections.length} 個班別）</span>
      {sections.map((s) => {
        const isSel = selectedIds.includes(s.id);
        const conflicts = isSel ? [] : conflictsWith(s, selected as NonNullable<typeof selected[number]>[]);
        return (
          <div key={s.id} className="row between gap wrap" style={{ marginTop: 10 }}>
            <span className="small">
              <b>{s.courseNo}</b>・{scheduleLabel(s)}{s.room ? `・${s.room}` : ""}
              <span className="muted">・{(s.depts ?? [s.dept]).join("、")}{s.classType ? `・${s.classType}` : ""}
                ・選上 {s.enrolled ?? "—"}/{s.capacity ?? "—"}・餘額 {s.remaining ?? "—"}</span>
              {conflicts.length > 0 && (
                <span style={{ color: "#c92a2a", fontWeight: 700 }}>
                  {" "}⚠ 與已選「{conflicts.map((c) => c.nameZh).join("、")}」衝堂
                </span>
              )}
            </span>
            <button className={isSel ? "btn secondary" : "btn"}
              onClick={() => {
                if (isSel) {
                  setSelectedIds(selectedIds.filter((id) => id !== s.id));
                  showToast(`已從排課移除「${s.nameZh}」`);
                } else if (addSectionWithConfirm(s, data?.sections ?? [], selectedIds, setSelectedIds)) {
                  showToast(`已加入排課「${s.nameZh}」`);
                }
              }}>
              {isSel ? "已加入・移除" : "加入排課"}
            </button>
          </div>
        );
      })}
      <p className="small" style={{ margin: "10px 0 0" }}>
        <Link href="/schedule" style={{ color: "#c2255c", fontWeight: 700 }}>前往排課頁看課表 →</Link>
      </p>
    </div>
  );
}
