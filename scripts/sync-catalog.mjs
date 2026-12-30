#!/usr/bin/env node
/**
 * 課程目錄同步：抓非官方課程 API 全部學期（current + history），
 * 以 dept + courseNo + teacher 跨學期聚合，寫入 public/data/catalog.json
 * （CDN 提供、前端快取搜尋，不耗 Firestore 讀取）與 snapshot.json。
 * 所有開過的課都能搜尋/對應/評分，不只限目前學期。
 * 即時人數（capacity/enrolled/remaining）與教室只用目前學期資料；
 * 目前學期沒開的課不帶這些欄位，前端不會顯示錯誤的即時資訊。
 * 抓取失敗 fallback：歷史學期失敗只跳過該學期；semesters.json 失敗
 * 退回只抓 current；current 失敗才整體失敗（保留舊目錄不覆寫）。
 * 用法：npm run sync:catalog [-- --url <current.json url>]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const urlArg = process.argv.indexOf("--url");
const CURRENT_URL =
  (urlArg >= 0 && process.argv[urlArg + 1]) ||
  process.env.COURSE_API_URL ||
  "https://raw.githubusercontent.com/dennischu0116-boop/nsysu-course-api/master/data/current.json";
const BASE_URL = CURRENT_URL.replace(/\/current\.json$/, "");

const slug = (s) => Buffer.from(s, "utf8").toString("base64url");

async function fetchRows(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`API 回應 ${res.status}（${url}）`);
  const raw = await res.json();
  const rows = Array.isArray(raw) ? raw : raw.courses ?? raw.data ?? [];
  if (!rows.length) throw new Error(`API 資料為空（${url}）`);
  return rows;
}

async function main() {
  console.log(`Fetching ${CURRENT_URL}`);
  const currentRows = await fetchRows(CURRENT_URL);
  const currentSemester = currentRows.find((r) => r.semester)?.semester;
  console.log(`目前學期：${currentSemester}，${currentRows.length} 筆開課紀錄`);

  let semesters = [currentSemester];
  try {
    const res = await fetch(`${BASE_URL}/semesters.json`);
    if (!res.ok) throw new Error(`semesters.json 回應 ${res.status}`);
    const list = await res.json();
    if (Array.isArray(list) && list.length) semesters = list.map(String);
    console.log(`學期清單：${semesters.join(", ")}`);
  } catch (e) {
    console.warn(`警告：抓學期清單失敗（${e.message}），只用目前學期建置`);
  }

  const rowsBySemester = new Map([[currentSemester, currentRows]]);
  for (const sem of semesters) {
    if (sem === currentSemester) continue;
    try {
      const rows = await fetchRows(`${BASE_URL}/history/${sem}.json`);
      rowsBySemester.set(sem, rows);
      console.log(`歷史學期 ${sem}：${rows.length} 筆`);
    } catch (e) {
      console.warn(`警告：抓歷史學期 ${sem} 失敗（${e.message}），跳過該學期`);
    }
  }

  const byKey = new Map();
  const ordered = [...rowsBySemester.keys()].sort();
  for (const sem of ordered) {
    for (const r of rowsBySemester.get(sem)) {
      // 老師正規化：多位老師合開以「、」連接並排序去重，
      // 同一組老師順序不同（如張玉泉、張美濙、于松桓）視為同一條目；
      // 老師不同（含合開 vs 單人）是不同條目，評價不混在一起。
      const teacher = [...new Set((r.teacher ?? "").split(/[,、]/).map((t) => t.trim()).filter(Boolean))].sort().join("、");
      const id = slug(`${r.dept}|${r.courseNo}|${teacher}`);
      const prev = byKey.get(id);
      const isCurrent = sem === currentSemester;
      const course = {
        id,
        dept: r.dept ?? "",
        courseNo: r.courseNo ?? "",
        nameZh: r.nameZh ?? prev?.nameZh ?? "",
        nameEn: r.nameEn || prev?.nameEn || undefined,
        teacher,
        credit: r.credit != null && r.credit !== "" ? Number(r.credit) : prev?.credit ?? null,
        compulsory: r.compulsory ?? prev?.compulsory ?? null,
        semester: sem,
        semesters: [...new Set([...(prev?.semesters ?? []), sem])].sort(),
        english: r.english ?? prev?.english ?? null,
        tags: r.tags?.length ? r.tags : prev?.tags ?? [],
        remarks: r.remarks || prev?.remarks || null,
      };
      if (isCurrent) {
        course.room = r.room ?? null;
        course.capacity = r.capacity ?? null;
        course.enrolled = r.enrolled ?? null;
        course.remaining = r.remaining ?? null;
      }
      for (const k of Object.keys(course)) {
        if (course[k] == null || (Array.isArray(course[k]) && !course[k].length)) delete course[k];
      }
      byKey.set(id, course);
    }
  }

  const courses = [...byKey.values()].sort((a, b) => a.nameZh.localeCompare(b.nameZh, "zh-Hant"));
  const outDir = dirname(fileURLToPath(import.meta.url)) + "/../public/data";
  await mkdir(outDir, { recursive: true });
  const generatedAt = new Date().toISOString();
  const catalogJson = JSON.stringify({ generatedAt, currentSemester, semesters: ordered, source: BASE_URL, courses });
  await writeFile(`${outDir}/catalog.json`, catalogJson);
  await writeFile(
    `${outDir}/snapshot.json`,
    JSON.stringify({
      generatedAt, currentSemester, semesters: ordered,
      courseCount: courses.length,
      teacherCount: new Set(courses.map((c) => c.teacher)).size, source: BASE_URL,
      hotCourses: [], courseRanking: [], teacherRanking: [], latestReviews: [],
    }, null, 2)
  );
  console.log(`Done: ${courses.length} courses（學期 ${ordered.join(", ")}）-> public/data/catalog.json（${(catalogJson.length / 1024 / 1024).toFixed(2)} MB）`);
}

main().catch((e) => { console.error(e); process.exit(1); });
