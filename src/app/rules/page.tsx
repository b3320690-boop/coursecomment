import { BackButton } from "@/components/back";
export default function Rules() {
  return (
    <div className="form-narrow">
      <BackButton />
      <h1>使用規則</h1>
      <ul>
        <li>禁止人身攻擊、歧視與騷擾言論。</li>
        <li>禁止公布他人個人資料（電話、地址、學號等）。</li>
        <li>禁止灌水、洗評價、廣告與與課程無關的內容。</li>
        <li>評價應基於實際修課經驗；文章直接上架，被檢舉 3 次會先自動隱藏，經管理員確認後恢復或下架。</li>
        <li>本站不用登入就能發文，不會要求你輸入學校選課系統／SSO 密碼；登入只保留給管理員。</li>
        <li>課程平均分合併站內評價與管理員匯入的外部參考分數（只記錄分數與來源連結，不轉載原文），頁面會標示筆數組成（站內／外部參考）。</li>
        <li>課程資料來自非官方 API，非中山大學官方網站，實際資訊以學校選課系統為準。</li>
      </ul>
    </div>
  );
}
