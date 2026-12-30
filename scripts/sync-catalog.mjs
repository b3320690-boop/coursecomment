#!/usr/bin/env node
/**
 * 課程目錄同步：抓非官方課程 API 全部學期（current + history），
 * 以 dept + 正規化課名 + teacher 跨學期聚合（同課不同班別/課號合併成一門，
 * 不同老師、不同系所仍分開），寫入 public/data/catalog.json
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

  // 聚合鍵：dept + 正規化課名 + 正規化老師組合。
  // 同課不同班別（課號 GEPE211/GEPE211A/GEPE211B…）合併成一門，評價不分散；
  // 不同老師（含合開 vs 單人）、不同系所的同名課仍是不同條目。
  // canonical id 沿用「代表班別」的舊 id（dept|courseNo|teacher）：
  // 未被合併的課程 id 完全不變；被併掉的舊 id 寫入 aliases 對照，
  // 前端把已存 reviews/externalScores/privateNotes/收藏的舊 courseId 解析回來。
  const normName = (n) => (n ?? "").trim().replace(/\s+/g, "").replace(/（/g, "(").replace(/）/g, ")");
  const groups = new Map();
  const ordered = [...rowsBySemester.keys()].sort();
  for (const sem of ordered) {
    for (const r of rowsBySemester.get(sem)) {
      // 老師正規化：多位老師合開以「、」連接並排序去重，
      // 同一組老師順序不同（如張玉泉、張美濙、于松桓）視為同一條目。
      const teacher = [...new Set((r.teacher ?? "").split(/[,、]/).map((t) => t.trim()).filter(Boolean))].sort().join("、");
      const dept = r.dept ?? "";
      const key = `${dept}|${normName(r.nameZh)}|${teacher}`;
      const oldId = slug(`${dept}|${r.courseNo}|${teacher}`);
      let g = groups.get(key);
      if (!g) { g = { dept, teacher, sections: new Map(), semesters: new Set(), tags: new Set(), latest: null, current: [] }; groups.set(key, g); }
      g.semesters.add(sem);
      for (const t of r.tags ?? []) g.tags.add(t);
      let sec = g.sections.get(oldId);
      if (!sec) { sec = { oldId, courseNo: r.courseNo ?? "", semesters: new Set(), latestSem: sem }; g.sections.set(oldId, sec); }
      sec.semesters.add(sem);
      if (sem >= sec.latestSem) sec.latestSem = sem;
      // 代表資料（課名/學分/必選修等）以最近學期的紀錄為準
      if (!g.latest || sem >= g.latest.sem) g.latest = { sem, r };
      if (sem === currentSemester) g.current.push(r);
    }
  }

  const aliases = {};
  const courses = [];
  // 代表班別：最近開課學期最新者；平手取開課學期最多，再取課號較短/字典序，結果穩定
  for (const g of groups.values()) {
    g.rep = [...g.sections.values()].sort((a, b) =>
      b.latestSem.localeCompare(a.latestSem) ||
      b.semesters.size - a.semesters.size ||
      a.courseNo.length - b.courseNo.length ||
      a.courseNo.localeCompare(b.courseNo))[0];
  }
  // 同一舊 id 可能被多組共用（課號歷年重用給不同課名，如校際選課、課程改名）：
  // 最近學期那組保留舊 id（舊評價對應到它），其餘組改用 dept|課名|老師 新 id，避免 id 重複。
  const repClaims = new Map();
  for (const g of groups.values()) {
    const list = repClaims.get(g.rep.oldId) ?? [];
    list.push(g); repClaims.set(g.rep.oldId, list);
  }
  for (const g of groups.values()) {
    const claims = repClaims.get(g.rep.oldId);
    const keeper = [...claims].sort((a, b) => b.latest.sem.localeCompare(a.latest.sem) || b.semesters.size - a.semesters.size)[0];
    g.id = g === keeper ? g.rep.oldId : slug(`${g.dept}|${normName(g.latest.r.nameZh)}|${g.teacher}`);
  }
  const canonicalIds = new Set([...groups.values()].map((g) => g.id));
  for (const g of groups.values()) {
    const rep = g.rep;
    for (const sec of g.sections.values()) {
      // 舊 id 若本身是某門課的 canonical id 不可再當 alias，否則會把那門課的評價導錯
      if (sec.oldId !== g.id && !canonicalIds.has(sec.oldId) && !(sec.oldId in aliases)) aliases[sec.oldId] = g.id;
    }
    const r = g.latest.r;
    const course = {
      id: g.id,
      dept: g.dept,
      courseNo: rep.courseNo,
      courseNos: [...new Set([...g.sections.values()].map((s) => s.courseNo).filter(Boolean))].sort(),
      nameZh: r.nameZh ?? "",
      nameEn: r.nameEn || undefined,
      teacher: g.teacher,
      credit: r.credit != null && r.credit !== "" ? Number(r.credit) : null,
      compulsory: r.compulsory ?? null,
      semester: g.latest.sem,
      semesters: [...g.semesters].sort(),
      // 英語授課：最近學期任一班別為英語授課即標示
      english: g.current.length ? g.current.some((c) => c.english) : r.english ?? null,
      tags: [...g.tags],
      remarks: r.remarks || null,
    };
    if (g.current.length) {
      // 即時人數：目前學期多班別同時開課時加總（限修/選上/餘額），不取單一班別誤導；
      // 教室列出所有不重複教室。
      const sum = (k) => g.current.reduce((a, c) => a + (Number(c[k]) || 0), 0);
      course.capacity = sum("capacity");
      course.enrolled = sum("enrolled");
      course.remaining = sum("remaining");
      const rooms = [...new Set(g.current.map((c) => c.room).filter(Boolean))];
      if (rooms.length) course.room = rooms.join("、");
    }
    for (const k of Object.keys(course)) {
      if (course[k] == null || (Array.isArray(course[k]) && !course[k].length)) delete course[k];
    }
    if (course.courseNos?.length === 1) delete course.courseNos;
    courses.push(course);
  }
  courses.sort((a, b) => a.nameZh.localeCompare(b.nameZh, "zh-Hant"));

  const outDir = dirname(fileURLToPath(import.meta.url)) + "/../public/data";
  await mkdir(outDir, { recursive: true });
  const generatedAt = new Date().toISOString();
  const catalogJson = JSON.stringify({ generatedAt, currentSemester, semesters: ordered, source: BASE_URL, courses, aliases });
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
  console.log(`aliases: ${Object.keys(aliases).length} 個舊 id 對應到合併後課程`);
  console.log(`Done: ${courses.length} courses（學期 ${ordered.join(", ")}）-> public/data/catalog.json（${(catalogJson.length / 1024 / 1024).toFixed(2)} MB）`);
}

main().catch((e) => { console.error(e); process.exit(1); });
