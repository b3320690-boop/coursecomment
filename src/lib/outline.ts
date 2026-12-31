import type { Course } from "@/lib/types";

/**
 * 學校課程大綱連結（中山選課系統 showoutline）。
 * 格式：https://selcrs.nsysu.edu.tw/menu5/showoutline.asp?SYEAR=115&SEM=1&CrsDat=CSE201
 * SYEAR=學年、SEM=學期（1 上、2 下、3 暑）、CrsDat=課號。
 * 學期代碼如 "1151" → SYEAR 115、SEM 1。格式不符或範例課號回傳 null，不顯示連結。
 */
export function outlineUrl(semester: string | null | undefined, courseNo: string | null | undefined): string | null {
  const sem = semester?.trim() ?? "";
  const no = courseNo?.trim() ?? "";
  const m = /^(\d{3})([123])$/.exec(sem);
  if (!m || !no || /^SAMPLE/i.test(no)) return null;
  return `https://selcrs.nsysu.edu.tw/menu5/showoutline.asp?SYEAR=${m[1]}&SEM=${m[2]}&CrsDat=${encodeURIComponent(no)}`;
}

/** 課程最近開課學期（semesters 取最大，否則 semester）。 */
export function latestSemester(course: Pick<Course, "semester" | "semesters">): string | null {
  const list = (course.semesters?.length ? course.semesters : course.semester ? [course.semester] : [])
    .filter((s) => /^\d{4}$/.test(s));
  return list.length ? [...list].sort().at(-1)! : null;
}

/** 課程大綱連結清單：最近開課學期 × 各班別課號（代表課號排第一）。 */
export function courseOutlineLinks(
  course: Pick<Course, "semester" | "semesters" | "courseNo" | "courseNos">
): { courseNo: string; semester: string; url: string }[] {
  const semester = latestSemester(course);
  if (!semester) return [];
  const nos = [...new Set([course.courseNo, ...(course.courseNos ?? [])].filter(Boolean))];
  return nos.flatMap((courseNo) => {
    const url = outlineUrl(semester, courseNo);
    return url ? [{ courseNo, semester, url }] : [];
  });
}
