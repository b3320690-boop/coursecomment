#!/usr/bin/env node
/**
 * 課程目錄同步：抓非官方課程 API 全部學期（current + history），
 * 以正規化課名 + teacher 跨學期聚合（同課不同班別/課號、跨院選修與必修
 * 併班上課的同課同老師不同系所都合併成一門，不同老師仍分開），
 * 寫入 public/data/catalog.json
 * （CDN 提供、前端快取搜尋，不耗 Firestore 讀取）、snapshot.json，
 * 以及排課用的 public/data/sections-{學期}.json（各學期班別粒度分檔，
 * 前端選學期時按需載入；課號/時間/教室/老師，courseId 對應合併後課程
 * 供評價分數對應；即時人數只有目前學期，歷史學期不帶）。
 * sections.json 保留為目前學期的同一份內容（課程頁加入排課用）。
 * 所有開過的課都能搜尋/對應/評分，不只限目前學期。
 * 即時人數（capacity/registered/enrolled/remaining）與教室只用目前學期資料；
 * 目前學期沒開的課不帶這些欄位，前端不會顯示錯誤的即時資訊。
 * 抓取失敗 fallback：歷史學期失敗只跳過該學期；semesters.json 失敗
 * 退回只抓 current；current 失敗才整體失敗（保留舊目錄不覆寫）。
 * 用法：npm run sync:catalog [-- --url <current.json url>]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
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

  // 聚合鍵：正規化課名 + 正規化老師組合（不含 dept）。
  // 同課不同班別（課號 GEPE211/GEPE211A/GEPE211B…）、跨院選修與必修併班
  // （同課名同老師掛不同系所）都合併成一門，評價不分散；
  // 不同老師（含合開 vs 單人）仍是不同條目。老師空白時保留 dept 避免誤併。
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
      const key = teacher ? `${normName(r.nameZh)}|${teacher}` : `${dept}|${normName(r.nameZh)}|`;
      const oldId = slug(`${dept}|${r.courseNo}|${teacher}`);
      let g = groups.get(key);
      if (!g) { g = { teacher, sections: new Map(), semesters: new Set(), tags: new Set(), latest: null, current: [], deptStats: new Map(), latestCompulsory: new Set() }; groups.set(key, g); }
      let ds = g.deptStats.get(dept);
      if (!ds) { ds = { semesters: new Set(), latestSem: sem }; g.deptStats.set(dept, ds); }
      ds.semesters.add(sem);
      if (sem >= ds.latestSem) ds.latestSem = sem;
      // 必選修以最近學期紀錄判斷是否混合（部分單位必修、部分選修）
      if (!g.latest || sem > g.latest.sem) g.latestCompulsory = new Set([r.compulsory ?? null]);
      else if (sem === g.latest.sem) g.latestCompulsory.add(r.compulsory ?? null);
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
    g.id = g === keeper ? g.rep.oldId : slug(`${normName(g.latest.r.nameZh)}|${g.teacher}`);
  }
  const canonicalIds = new Set([...groups.values()].map((g) => g.id));
  for (const g of groups.values()) {
    const rep = g.rep;
    for (const sec of g.sections.values()) {
      // 舊 id 若本身是某門課的 canonical id 不可再當 alias，否則會把那門課的評價導錯
      if (sec.oldId !== g.id && !canonicalIds.has(sec.oldId) && !(sec.oldId in aliases)) aliases[sec.oldId] = g.id;
    }
    const r = g.latest.r;
    // 代表開課單位：最近學期有開者優先，其次開課學期最多，再字典序穩定
    const deptEntries = [...g.deptStats.entries()].sort((a, b) =>
      b[1].latestSem.localeCompare(a[1].latestSem) ||
      b[1].semesters.size - a[1].semesters.size ||
      a[0].localeCompare(b[0], "zh-Hant"));
    const depts = deptEntries.map(([d]) => d).filter(Boolean);
    const course = {
      id: g.id,
      dept: depts[0] ?? "",
      depts: depts.length > 1 ? depts : undefined,
      courseNo: rep.courseNo,
      courseNos: [...new Set([...g.sections.values()].map((s) => s.courseNo).filter(Boolean))].sort(),
      nameZh: r.nameZh ?? "",
      nameEn: r.nameEn || undefined,
      teacher: g.teacher,
      credit: r.credit != null && r.credit !== "" ? Number(r.credit) : null,
      // 任一單位必修就標必修；混合時另標 compulsoryMixed，課程頁顯示「部分單位必修」
      compulsory: g.latestCompulsory.has(true) ? true : (r.compulsory ?? null),
      compulsoryMixed: g.latestCompulsory.has(true) && g.latestCompulsory.has(false) ? true : undefined,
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
  // 排課班別（各學期分檔）：同課不同班別時間不同，必須保留班別粒度。
  // 學期清單完全依 API semesters.json 動態產生（不寫死），API 之後加入
  // 新學期（如 1152）時，每日同步會自動產出該學期班別檔並出現在下拉。
  // 跨系併班/全英班等同一堂實體課會在 API 重複列出（同課號/老師/時間/教室），
  // 合併成一個班別並收集所有開課單位，避免排課清單重複、學分重複計算；
  // 即時人數只有目前學期（同一堂課取選上最多一筆，不加總），
  // 歷史學期不帶 capacity/registered/enrolled/remaining，前端顯示「—」。
  // 班別 id 不含學期：同一班別在學期由目前變歷史後 id 不變，已存排課選擇不失效；
  // 已選依學期分開保存，跨學期同 id 不會混。
  const teacherOf = (r) => [...new Set((r.teacher ?? "").split(/[,、]/).map((t) => t.trim()).filter(Boolean))].sort().join("、");
  const sectionCounts = {};
  let currentSections = [];
  for (const sem of ordered) {
    const rows = rowsBySemester.get(sem) ?? [];
    const isCurrent = sem === currentSemester;
    const sectionMap = new Map();
    for (const c of rows) {
      const teacher = teacherOf(c);
      const g = groups.get(teacher ? `${normName(c.nameZh)}|${teacher}` : `${c.dept ?? ""}|${normName(c.nameZh)}|`);
      if (!g) continue;
      const schedule = c.schedule ?? {};
      const scheduleKey = Object.entries(schedule).sort(([a], [b]) => a.localeCompare(b, "zh-Hant"))
        .map(([d, p]) => `${d}:${p}`).join(",");
      const key = `${c.courseNo}|${teacher}|${normName(c.nameZh)}|${scheduleKey}|${c.room ?? ""}`;
      let sec = sectionMap.get(key);
      if (!sec) {
        sec = {
          id: createHash("sha256").update(key).digest("base64url").slice(0, 24),
          courseId: g.id,
          courseNo: c.courseNo ?? "",
          nameZh: c.nameZh ?? "",
          teacher,
          dept: c.dept ?? "",
          deptsSet: new Set(),
          classTypesSet: new Set(),
          compulsoryValues: new Set(),
          // 必修歸屬（哪個系所、哪個年級把這班別列必修）：
          // API grade 為 "0"–"4"（0=不分年級，碩/博靠系所名區分，如化學碩 grade 1=碩一）；
          // 跨系併班同一班別可能對 A 系必修、B 系選修，必須逐系所保留，
          // 前端「匯入必修」依系所＋年級精確對應，不會把別系必修誤匯入。
          compulsoryForMap: new Map(),
          gradesSet: new Set(),
          credit: c.credit != null && c.credit !== "" ? Number(c.credit) : null,
          room: c.room || null,
          schedule,
          capacity: isCurrent ? (c.capacity ?? null) : null,
          registered: isCurrent ? (c.registered ?? null) : null,
          enrolled: isCurrent ? (c.enrolled ?? null) : null,
          remaining: isCurrent ? (c.remaining ?? null) : null,
          english: c.english ?? null,
          tags: c.tags ?? [],
        };
        sectionMap.set(key, sec);
      }
      if (c.dept) sec.deptsSet.add(c.dept);
      if (c.classType) sec.classTypesSet.add(c.classType);
      sec.compulsoryValues.add(c.compulsory ?? null);
      const grade = c.grade != null && c.grade !== "" ? String(c.grade) : null;
      if (grade) sec.gradesSet.add(grade);
      if (c.compulsory === true && c.dept) {
        sec.compulsoryForMap.set(`${c.dept}|${grade ?? ""}`, { dept: c.dept, grade: grade ?? "0" });
      }
      if (isCurrent && (Number(c.enrolled) || 0) > (Number(sec.enrolled) || 0)) {
        sec.capacity = c.capacity ?? sec.capacity;
        sec.registered = Math.max(sec.registered ?? 0, c.registered ?? 0) || sec.registered;
        sec.enrolled = c.enrolled ?? sec.enrolled;
        sec.remaining = c.remaining ?? sec.remaining;
      }
      if (c.english) sec.english = true;
      for (const t of c.tags ?? []) if (!sec.tags.includes(t)) sec.tags.push(t);
    }
    const sections = [...sectionMap.values()].map((s) => {
      const depts = [...s.deptsSet];
      const classTypes = [...s.classTypesSet];
      const out = {
        id: s.id, courseId: s.courseId, courseNo: s.courseNo, nameZh: s.nameZh,
        teacher: s.teacher, dept: depts[0] ?? s.dept,
        depts: depts.length > 1 ? depts : undefined,
        classType: classTypes.length ? classTypes.join("、") : undefined,
        credit: s.credit,
        compulsory: s.compulsoryValues.has(true) ? true : (s.compulsoryValues.has(false) ? false : null),
        compulsoryMixed: s.compulsoryValues.has(true) && s.compulsoryValues.has(false) ? true : undefined,
        grade: s.gradesSet.size === 1 ? [...s.gradesSet][0] : undefined,
        grades: s.gradesSet.size > 1 ? [...s.gradesSet].sort() : undefined,
        compulsoryFor: s.compulsoryForMap.size ? [...s.compulsoryForMap.values()] : undefined,
        room: s.room, schedule: s.schedule,
        capacity: s.capacity, registered: s.registered, enrolled: s.enrolled, remaining: s.remaining,
        english: s.english || undefined, tags: s.tags,
      };
      for (const k of Object.keys(out)) {
        if (out[k] == null || (Array.isArray(out[k]) && !out[k].length)) delete out[k];
      }
      return out;
    }).sort((a, b) => a.nameZh.localeCompare(b.nameZh, "zh-Hant") || a.courseNo.localeCompare(b.courseNo));
    const json = JSON.stringify({ generatedAt, currentSemester, semester: sem, semesters: ordered, source: BASE_URL, sections });
    await writeFile(`${outDir}/sections-${sem}.json`, json);
    if (isCurrent) {
      currentSections = sections;
      await writeFile(`${outDir}/sections.json`, json);
    }
    sectionCounts[sem] = sections.length;
    console.log(`排課班別 ${sem}：${sections.length} 個（原始 ${rows.length} 筆去重）-> sections-${sem}.json（${(json.length / 1024).toFixed(0)} KB，gzip ${(gzipSync(json).length / 1024).toFixed(0)} KB）`);
  }
  await writeFile(
    `${outDir}/snapshot.json`,
    JSON.stringify({
      generatedAt, currentSemester, semesters: ordered,
      courseCount: courses.length,
      sectionCount: currentSections.length,
      sectionCounts,
      teacherCount: new Set(courses.map((c) => c.teacher)).size, source: BASE_URL,
      hotCourses: [], courseRanking: [], teacherRanking: [], latestReviews: [],
    }, null, 2)
  );
  console.log(`aliases: ${Object.keys(aliases).length} 個舊 id 對應到合併後課程`);
  console.log(`Done: ${courses.length} courses（學期 ${ordered.join(", ")}）-> public/data/catalog.json（${(catalogJson.length / 1024 / 1024).toFixed(2)} MB）`);
  console.log(`排課班別學期：${ordered.join(", ")}（依 API semesters.json 動態產生，新學期加入 API 後自動出現）`);
}

main().catch((e) => { console.error(e); process.exit(1); });
