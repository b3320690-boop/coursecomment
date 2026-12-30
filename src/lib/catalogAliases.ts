"use client";
/**
 * 課程 id alias 對照：同課不同班別合併後，被併掉的舊 courseId
 * （dept|courseNo|teacher）對應到合併後課程的 canonical id。
 * 目錄 catalog.json 隨同步輸出 aliases；已存的 reviews / externalScores /
 * privateNotes / 裝置收藏若用舊 id，讀取時一律解析成 canonical id，
 * 資料不用搬移也不會對不上。
 */
export type CourseAliases = Record<string, string>;

let aliases: CourseAliases = {};
let loaded = false;
let loading: Promise<CourseAliases> | null = null;

export function setCourseAliases(next: CourseAliases | undefined | null): void {
  aliases = next ?? {};
  loaded = true;
}

export function getCourseAliases(): CourseAliases {
  return aliases;
}

/** 把舊 courseId 解析成合併後的 canonical id；不是 alias 就原樣回傳。 */
export function resolveCourseId(id: string | null | undefined): string | null {
  if (!id) return null;
  return aliases[id] ?? id;
}

export function resolveWith(map: CourseAliases, id: string | null | undefined): string | null {
  if (!id) return null;
  return map[id] ?? id;
}

/** 某 canonical id 的所有舊 id（含自己），查 Firestore 時要一起查。 */
export function courseIdVariants(id: string): string[] {
  const canonical = resolveCourseId(id) ?? id;
  const olds = Object.keys(aliases).filter((k) => aliases[k] === canonical);
  return [canonical, ...olds];
}

/** 確保 alias 已載入（後台等不走 useAppData 的路徑用）；只抓一次目錄。 */
export async function ensureCourseAliases(): Promise<CourseAliases> {
  if (loaded) return aliases;
  if (!loading) {
    loading = (async () => {
      try {
        const res = await fetch("/data/catalog.json", { cache: "no-cache" });
        if (res.ok) {
          const data = (await res.json()) as { aliases?: CourseAliases };
          setCourseAliases(data.aliases);
        }
      } catch { /* 拿不到目錄就維持空對照，id 原樣使用 */ }
      loaded = true;
      return aliases;
    })();
  }
  return loading;
}
