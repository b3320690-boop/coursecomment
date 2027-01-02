export interface Course {
  id: string; // 代表班別的舊 id（dept|courseNo|teacher）；同課不同班別已合併，舊 id 見 catalog aliases
  dept: string; // 代表開課單位（最近學期/開課最多者）
  depts?: string[]; // 跨系併班合併後的所有開課單位（只有一個時省略）
  compulsoryMixed?: boolean; // 部分單位必修、部分選修
  courseNo: string; // 代表課號（最近學期班別）
  courseNos?: string[]; // 合併的所有班別課號（只有一個時省略）
  nameZh: string;
  nameEn?: string;
  teacher: string;
  credit?: number | null;
  compulsory?: boolean | null;
  semester?: string;
  semesters?: string[];
  grade?: string | null;
  classType?: string | null;
  room?: string | null;
  schedule?: Record<string, string> | null;
  english?: boolean | null;
  tags?: string[];
  remarks?: string | null;
  capacity?: number | null;
  enrolled?: number | null;
  remaining?: number | null;
}

/** 排課班別（目前學期，sections.json）：同課不同班別時間不同，排課以班別為單位；
 * courseId 對應合併後課程，評價甜涼料推以該課程計算。跨系併班同一堂課只列一個班別。 */
export interface CourseSection {
  id: string;
  courseId: string;
  courseNo: string;
  nameZh: string;
  teacher: string;
  dept: string;
  depts?: string[];
  classType?: string;
  credit?: number | null;
  compulsory?: boolean | null;
  compulsoryMixed?: boolean;
  room?: string | null;
  schedule: Record<string, string>; // { "三": "34", "四": "B5" }
  capacity?: number | null;
  registered?: number | null;
  enrolled?: number | null;
  remaining?: number | null;
  english?: boolean | null;
  /** API 年級 "0"–"4"（0=不分年級，碩/博靠系所名區分）；併班多年級時改用 grades。 */
  grade?: string | null;
  grades?: string[];
  /** 哪些系所的哪個年級把這班別列必修（匯入必修精確對應，跨系併班逐系所保留）。 */
  compulsoryFor?: { dept: string; grade: string }[];
  tags?: string[];
}

/** 開課單位顯示：跨系併班合併後列出所有單位。 */
export function deptLabel(c: Pick<Course, "dept" | "depts">): string {
  return c.depts?.length ? c.depts.join("、") : c.dept;
}

export type ScoreKey = "sweet" | "easy" | "content" | "push";

/** 修課成績選項（評分表選填）：填寫者最後得到的成績，不計入甜涼料推平均。 */
export const GRADE_OPTIONS = [
  "A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D", "E/F",
  "通過", "不通過", "其他/不透露",
] as const;

/** 成績分布排序：等級由高到低，百分制（如 90分）在等級後依分數高到低，其餘最後。 */
export function gradeDistribution(
  siteGrades: (string | undefined | null)[],
  externalGrades: (string | undefined | null)[] = []
): { total: number; siteCount: number; externalCount: number; rows: { grade: string; count: number }[] } {
  const clean = (xs: (string | undefined | null)[]) =>
    xs.map((g) => g?.trim()).filter((g): g is string => !!g && g !== "其他/不透露");
  const site = clean(siteGrades);
  const external = clean(externalGrades);
  const counts = new Map<string, number>();
  for (const g of [...site, ...external]) counts.set(g, (counts.get(g) ?? 0) + 1);
  const order = new Map<string, number>(GRADE_OPTIONS.map((g, i) => [g, i]));
  const rows = [...counts.entries()]
    .map(([grade, count]) => ({ grade, count }))
    .sort((a, b) => {
      const oa = order.get(a.grade), ob = order.get(b.grade);
      if (oa != null || ob != null) return (oa ?? 99) - (ob ?? 99);
      const na = parseFloat(a.grade), nb = parseFloat(b.grade);
      if (Number.isFinite(na) && Number.isFinite(nb)) return nb - na;
      return a.grade.localeCompare(b.grade, "zh-TW");
    });
  return { total: site.length + external.length, siteCount: site.length, externalCount: external.length, rows };
}
export type ReviewStatus = "published" | "hidden" | "removed";

export interface Review {
  id: string;
  courseId: string;
  courseName: string;
  teacher: string;
  dept: string;
  semester?: string;
  mode: "quick" | "full";
  sweet: number | null;
  easy: number | null;
  content: number | null;
  push: number;
  pushSource: "system" | "author";
  grade?: string; // 修課成績（選填，如 A+、90分）；不計入平均
  identity: "anonymous" | "nickname";
  nickname?: string;
  /** 公開文件只留此旗標表示有心得文字；文字本體存 reviewTexts（邀請碼/管理員可讀）。
   * text/teaching/grading/suitableFor/tags 只在有權限讀到 reviewTexts 後合併進來顯示。 */
  hasText?: boolean;
  text?: string;
  teaching?: string;
  grading?: string;
  suitableFor?: string;
  tags: string[];
  checks: { homework: boolean; report: boolean; exam: boolean; attendance: boolean; group: boolean };
  status: ReviewStatus;
  likes: number;
  reportCount: number;
  deviceId: string;
  ownerUid?: string | null; // 登入後認領/發文時寫入；未登入為 null，以 deviceId 認定
  isDemo?: boolean;
  createdAt: number;
  updatedAt: number;
}

/** 站內評價心得文字（邀請碼限定）：reviewTexts/{reviewId}。
 * 公開 reviews 只存分數與 hasText；此集合 rules 限定管理員或邀請成員讀取。 */
export interface ReviewText {
  id: string; // = reviewId
  reviewId: string;
  courseId: string;
  text?: string;
  teaching?: string;
  grading?: string;
  suitableFor?: string;
  tags: string[];
  ownerUid?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface Aggregate {
  count: number; // 合併筆數（站內 published 評價 + active 外部參考）
  siteCount: number; // 站內評價筆數
  externalCount: number; // 外部參考筆數
  push: number | null;
  sweet: number | null;
  easy: number | null;
  content: number | null;
  likes: number;
  latestAt: number;
}

export const SCORE_META: Record<ScoreKey, { label: string; desc: string; color: string }> = {
  sweet: { label: "甜", desc: "給分友善程度", color: "#e8590c" },
  easy: { label: "涼", desc: "作業、考試、出席等負擔輕鬆程度", color: "#1971c2" },
  content: { label: "料", desc: "上課內容實用度與收穫", color: "#2b8a3e" },
  push: { label: "推", desc: "總分／推薦程度", color: "#c2255c" },
};

export const RANKING_MIN_REVIEWS = 3;
export const REPORT_HIDE_THRESHOLD = 3;

export type AdminRole = "super" | "content" | "data";
export interface AdminProfile { uid: string; role: AdminRole; active: boolean; email?: string; createdAt?: number }
export interface UserProfile {
  uid: string; email: string; likes: string[]; favs: string[];
  claimedReviewIds: string[]; createdAt: number; updatedAt: number;
}
/** 彙總列（免費版前端即時計算用 Aggregate；此型別保留給升級 Blaze 後的快照）。 */
export interface AggregateRow extends Aggregate {
  kind: "course" | "teacher"; key: string;
  courseName?: string | null; teacher?: string | null; updatedAt?: number;
}
/**
 * 外部參考分數（管理員手動匯入）：只保存課程對應與分數、來源連結，
 * 絕不保存文章全文或作者身分。與站內評價合併計算平均與排行榜，
 * 顯示時標示筆數組成（站內／外部參考）與來源連結。
 */
export type ExternalScoreStatus = "active" | "hidden" | "pending";
export interface ExternalScore {
  id: string;
  courseId: string | null; // null = 待對應
  courseName: string;
  teacher: string;
  sweet: number | null;
  cool: number | null;
  push: number | null;
  content?: number | null; // 「內容/料」分數（只是分數，公開儲存並計入料平均；舊資料可能沒有）
  pushAuto?: boolean; // 推分由系統以甜/涼/料平均計算（原文未寫推分）；手動改過為 false
  grade?: string; // 修課成績（文章寫的，如 A+、90分）；不計入平均
  semester?: string;
  sourceUrl?: string;
  /** 內容指紋（內文+分數雜湊）：無來源連結時判重用，不同文章同課程不誤跳過 */
  fingerprint?: string;
  sourceLabel: string; // 例如 Dcard
  status: ExternalScoreStatus;
  createdBy: string; // 管理員 uid 或 demo
  createdAt: number;
  updatedAt: number;
}

/**
 * 管理員私人評價整理筆記：手動匯入時擷取的評價內文，依課程分類。
 * 只存 privateNotes 集合，firestore.rules 限定管理員寫入，讀取為管理員或已兌換邀請碼成員，
 * 前台不讀取、不顯示，一般使用者完全看不到。
 */
export interface PrivateNote {
  id: string;
  courseId: string | null; // null = 待對應，之後可在整理頁補對應
  courseName: string;
  teacher: string;
  sweet: number | null;
  cool: number | null;
  push: number | null;
  content?: number | null; // 「內容/料」分數（私人筆記副本；公開分數另存 externalScores.content）
  pushAuto?: boolean; // 推分由系統以甜/涼/料平均計算
  grade?: string; // 修課成績（私人筆記副本；公開成績另存 externalScores.grade）
  text: string; // 評價內文（私人整理用）
  semester?: string;
  sourceUrl?: string;
  fingerprint?: string; // 內容指紋（無來源連結時判重）
  /** true = 僅管理員本人看（手動勾選），邀請碼成員也讀不到（rules 把關）；無分數心得預設 false，朋友看得到 */
  adminOnly?: boolean;
  sourceLabel: string;
  createdBy: string; // 管理員 uid 或 demo
  createdAt: number;
  updatedAt: number;
}

export interface HomeSnapshot {
  updatedAt?: number; generatedAt?: string;
  courseCount?: number; teacherCount?: number; source?: string;
  hotCourses: AggregateRow[]; courseRanking: AggregateRow[];
  teacherRanking: AggregateRow[]; latestReviews: Review[];
}

/**
 * 邀請碼（朋友限定看課程評論）：inviteCodes/{code}，只有管理員可讀寫清單，
 * 兌換者讀不到碼文件本身，rules 在兌換寫入時驗證存在/啟用/未過期。
 * 不寫進公開更新說明（私人功能）。
 */
export interface InviteCode {
  code: string;
  note: string; // 備註（給誰的）
  active: boolean;
  expiresAt: number | null; // null = 不過期
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

/** 邀請成員：inviteMembers/{uid}，兌換成功後由本人寫入，rules 驗證碼有效。 */
export interface InviteMember {
  uid: string;
  code: string;
  redeemedAt: number;
}
