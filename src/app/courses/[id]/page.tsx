import CoursePage from "./course-page";

// 靜態輸出：只產生殼頁，實際課程 id 由前端從網址列讀取，
// Firebase Hosting rewrite 負責把 /courses/<id>/ 導到這個殼頁。
export const dynamicParams = false;
export function generateStaticParams() {
  return [{ id: "_" }];
}

export default function Page() {
  return <CoursePage />;
}
