# Firebase 設定與部署（好課推推・全免費 Spark 版）

目標架構：Next.js 靜態輸出部署在 Firebase Hosting，Firestore 存評價/檢舉/外部參考分數，
Authentication 做學校信箱登入。全部使用 Firebase 免費（Spark）方案，不需綁信用卡、
不需 Blaze、不使用 App Hosting 與 Cloud Functions（Spark 不提供這兩者）。

免費版做法：
- 平均分、熱門課程、排行榜、最新心得由前端用評價即時計算（不寫彙總/快照文件）。
- 檢舉滿 3 次由前端把文章改為 hidden，firestore.rules 限制只能改 reportCount/status。
- 課程目錄由 GitHub Actions 每日同步、建置並部署到 Hosting（見下方 workflow 說明）。
- 防灌水靠前端裝置節流＋檢舉自動隱藏；Turnstile 與伺服器端速率限制需升級 Blaze 後再加。
- Firestore 免費額度：每日 5 萬次讀取、2 萬次寫入、1 GiB 儲存；超過當日暫停、隔天重置，不會扣款。

## 1. 建立 Firebase 專案（專案擁有者本人操作）
1. 開 https://console.firebase.google.com ，用 Google 帳號登入。
2. 建立專案（已建立可略過），記下 Project ID。保持 Spark 免費方案，不要升級 Blaze。
3. 在專案設定中新增 Web 應用程式，取得 Web 設定值：
   apiKey、authDomain、projectId、storageBucket、messagingSenderId、appId。
   這些是公開的 Web 設定，不是私鑰；權限控制靠 firestore.rules。

## 2. 啟用服務
- Firestore Database：建立資料庫，地區建議 asia-east1（台灣），以正式模式建立。
- Authentication：啟用 Email/Password 並開啟 Email link（passwordless）登入。
  登入只允許 @student.nsysu.edu.tw；絕不收集選課系統/SSO 密碼。
  在 Authentication 設定把部署後的 Hosting 網域加入授權網域（預設已含 *.web.app / *.firebaseapp.com）。
- Hosting：不需在 Console 先建立，第一次 `firebase deploy` 會自動建立預設站台。

## 3. 設定環境變數
公開 Web 設定已放在 `.env.production`（專案 coursecomment-c8a32），可提交到 repo，
GitHub Actions 建置時自動讀取，不需再設 NEXT_PUBLIC_FIREBASE_* Variables。
本機開發可複製 `.env.example` 為 `.env.local` 覆寫；不要把 `.env.local` 提交到 repo。
`.firebaserc` 已指定 default project 為 coursecomment-c8a32。

靜態網站的設定值會打包進前端程式（公開值），不是私鑰。

## 4. 部署方式：GitHub Actions（主要）
Hosting 部署走 GitHub Actions，本機 `firebase deploy` 在 Muse 環境會因每個檔案
上傳都觸發核准卡而失敗，僅建議在自己電腦上用：
```bash
npm install
npm run build:catalog   # 同步課程目錄 + 靜態輸出到 out/
firebase deploy --only hosting,firestore:rules,firestore:indexes
```
Firestore rules/indexes 已部署；之後若修改 rules/indexes，需在本機或另加 workflow 部署。
部署完成 Hosting 網址為 https://coursecomment-c8a32.web.app 。

注意：`firebase.json` 只包含 hosting 與 firestore，不部署 functions / apphosting；
`functions/` 與 `apphosting.yaml` 保留僅供日後升級 Blaze 參考。

## 5. GitHub Actions 設定（專案擁有者本人操作一次）
workflow 內容在 `docs/github-workflow-catalog-sync.yml`。GitHub App 無 workflows
寫入權限，請手動完成以下三步：

1. 建立 workflow 檔：到 GitHub repo `b3320690-boop/coursecomment`，點
   **Add file → Create new file**，檔名輸入 `.github/workflows/catalog-sync.yml`，
   把 `docs/github-workflow-catalog-sync.yml` 的完整內容貼上，Commit 到 main。
2. 產生服務帳戶金鑰：Firebase Console → 左上角齒輪 **專案設定** → **服務帳戶**
   分頁 → **產生新的私密金鑰**，下載 JSON 檔（機密，不要寫進 repo、不要外傳）。
3. 新增 secret：GitHub repo → **Settings → Secrets and variables → Actions** →
   **New repository secret**，Name 填 `FIREBASE_SERVICE_ACCOUNT`，
   Secret 貼上 JSON 檔的完整內容，儲存。

完成後 workflow 會在 push 到 main、每日台灣 09:10、以及手動觸發
（Actions 分頁 → 選 workflow → Run workflow）時，同步課程目錄、建置並部署
Hosting。首次設定完可先手動 Run workflow 一次驗證部署成功。

## 6. 管理員建立
管理後台需 admins 文件：用管理員學校信箱登入一次後，在 Firebase Console 的
Firestore 手動建立 `admins/{uid}` = `{ role: "super", active: true, email, createdAt }`
（uid 在 Authentication 使用者清單可查）。前端 rules 禁止直接寫入 admins。

## 7. 上線檢查
- 首頁搜尋、進階搜尋、課程頁（/courses/<id>/）、老師頁、排行榜可正常開啟。
- 快速/完整評分可送出，平均與排行榜正確，檢舉 3 次自動隱藏、後台可恢復。
- 學校信箱 email link 登入寄送/回跳正常；非學校信箱被擋下。
- 示範評價有清楚標示；正式上線前確認是否保留。
- 在 Firebase Console 檢查 Firestore 用量是否在免費額度內。

## 已知取捨（免費版）
- 無伺服器端驗證：發文防灌水只有前端節流與檢舉機制，惡意使用者可繞過節流；
  rules 已限制欄位格式、計數增減與隱藏條件。流量或灌水變嚴重時升級 Blaze
  加回 Cloud Functions（functions/ 已保留）與 Turnstile。
- 首頁/排行榜即時計算只讀最近 500 則 published 評價；評價量大增後需改彙總快照。
- 課程目錄每日更新一次（GitHub Actions），非即時。

## 連結 Firebase 後需驗證
- 登入 email link 寄送/回跳/跨裝置確認、裝置文章認領與按讚收藏合併。
- Firestore rules/indexes 部署、admins/{uid} 建立與後台守衛、後台讀全部狀態評價。
- 檢舉 3 次前端自動隱藏在真實 Firestore 上成立（rules 條件）。
- GitHub Actions workflow 手動放回後，每日同步與部署成功。
- 尚未串接：課程/老師合併、多管理員管理介面、檢舉原因分類與 audit log（TODO 已標示）。
