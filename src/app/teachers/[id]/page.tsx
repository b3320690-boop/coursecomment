import TeacherPage from "./teacher-page";

// 靜態輸出：只產生殼頁，實際老師姓名由前端從網址列讀取，
// Firebase Hosting rewrite 負責把 /teachers/<name>/ 導到這個殼頁。
export const dynamicParams = false;
export function generateStaticParams() {
  return [{ id: "_" }];
}

export default function Page() {
  return <TeacherPage />;
}
