import type { ExternalScore, ExternalScoreStatus, PrivateNote } from "./types";
import { externalScoreKey } from "./manualImport";

/**
 * 已匯入紀錄編輯時，externalScores（公開分數）與 privateNotes（私人筆記）
 * 雙向同步的配對邏輯。兩邊沒有關聯欄位，匯入時是同一批候選各存一筆，
 * 以「來源連結 + 課程」key（externalScoreKey）配對；
 * 課程補對應前後 key 會變（courseId null → 有值），所以配對要用編輯前的值。
 * 配對不到或配到多筆時不亂同步，由呼叫端在訊息中說明。
 */
export type ImportRecordFields = Pick<
  ExternalScore,
  "courseId" | "courseName" | "teacher" | "sweet" | "cool" | "content" | "push" | "pushAuto" | "grade" |
  "semester" | "sourceUrl" | "sourceLabel"
>;

const norm = (s: string) => s.replace(/\s+/g, "").toLowerCase();

function sameRecord(
  a: Pick<ExternalScore, "courseId" | "courseName" | "teacher" | "sourceUrl">,
  b: Pick<ExternalScore, "courseId" | "courseName" | "teacher" | "sourceUrl">
): boolean {
  if (externalScoreKey(a) === externalScoreKey(b)) return true;
  // 補對應/改對應後 courseId 不同，但來源連結相同且課名老師相同，仍視為同一筆
  const urlA = (a.sourceUrl ?? "").trim().toLowerCase();
  const urlB = (b.sourceUrl ?? "").trim().toLowerCase();
  return !!urlA && urlA === urlB &&
    norm(a.courseName) === norm(b.courseName) && norm(a.teacher) === norm(b.teacher);
}

/** 找與這筆公開分數對應的私人筆記（通常 0 或 1 筆）。 */
export function findMatchingNotes(score: ExternalScore, notes: PrivateNote[]): PrivateNote[] {
  return notes.filter((n) => sameRecord(score, n));
}

/** 找與這筆私人筆記對應的公開分數（通常 0 或 1 筆；手動筆記通常 0 筆）。 */
export function findMatchingScores(note: PrivateNote, scores: ExternalScore[]): ExternalScore[] {
  return scores.filter((s) => sameRecord(note, s));
}

/** 編輯後要同步到另一邊的欄位（不含 status / text，兩邊各自保留）。 */
export function syncPatch(fields: ImportRecordFields): ImportRecordFields {
  return {
    courseId: fields.courseId,
    courseName: fields.courseName,
    teacher: fields.teacher,
    sweet: fields.sweet,
    cool: fields.cool,
    content: fields.content ?? null,
    push: fields.push,
    pushAuto: fields.pushAuto === true,
    grade: fields.grade || undefined,
    semester: fields.semester || undefined,
    sourceUrl: fields.sourceUrl || undefined,
    sourceLabel: fields.sourceLabel,
  };
}

/**
 * 編輯儲存時的狀態決定：
 * - 沒對應課程 → 一律 pending（不公開、不計入平均）
 * - 原本 pending 且這次補上課程、狀態欄仍選 pending → 自動轉 active 公開
 * - 其他照使用者選的（active / hidden；選 pending 但有課程也尊重，暫不公開）
 */
export function resolveEditedStatus(
  original: ExternalScoreStatus,
  chosen: ExternalScoreStatus,
  courseId: string | null
): ExternalScoreStatus {
  if (!courseId) return "pending";
  if (original === "pending" && chosen === "pending") return "active";
  return chosen;
}
