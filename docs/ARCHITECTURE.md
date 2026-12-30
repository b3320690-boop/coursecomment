# 架構說明（全 Firebase 免費 Spark 版）

## 原則
Spark 免費方案不提供 App Hosting 與 Cloud Functions，網站為靜態輸出
（Next.js output: export）放 Firebase Hosting；Firestore 免費額度有限
（每日讀取 5 萬次、寫入 2 萬次），因此：
- **課程目錄與搜尋索引**：`scripts/sync-catalog.mjs` 抓課程 API 全部學期
  （current + history，1112 起）以 dept+courseNo+teacher 跨學期聚合，
  所有開過的課都能搜尋/對應/評分，不只限目前學期；同課不同老師是
  不同條目、評價不混，多位老師合開正規化（排序去重）後視為一組。
  產生 `public/data/catalog.json`（約 1 萬門、gzip 約 0.6 MB），由 Hosting
  CDN 提供、瀏覽器快取；搜尋、篩選（含開課學期）、排序全部在前端做，
  幾乎不耗 Firestore 讀取。即時人數與教室只帶目前學期資料。
- **首頁／排行榜／最新心得與課程／老師平均**：前端讀最近 500 則 published
  評價即時計算（免費版無 Cloud Function 彙總/快照）。老師綜合分 = 所有評價推分直接平均。
  動態路由 /courses/<id>/、/teachers/<name>/ 只產生殼頁，Hosting rewrite 導向殼頁，
  前端從網址列讀參數（src/lib/routeParam.ts）；連到這兩種頁面用一般 <a> 整頁跳轉。
- **評價列表**：分頁載入（一次 10 則），不用即時監聽（onSnapshot）。
- **按讚／收藏**：存裝置（localStorage），一般使用者免登入。
- **登入與所有權**：一般使用者完全免登入，文章以 deviceId 認定、一裝置一門課一則；
  登入只保留給管理員（電子郵件+密碼，帳號在 Console 建立、不開放註冊，絕不收集 SSO 密碼），
  管理員發的文章以 ownerUid 認定。
- **防灌水**：前端節流（發文 30 秒/檢舉 10 秒）＋檢舉 3 次前端自動隱藏
  （rules 限制只能改 reportCount/status 且達門檻才可隱藏）。
  Turnstile 與伺服器端速率限制需伺服器驗證，免費版不使用，升級 Blaze 後加回
  （functions/ 與 src/components/turnstile.tsx 已保留）。
- **課程 API 同步**：每日一次（配合 API 約 09:00 更新），只抓靜態 JSON 並快取，
  不高頻率請求學校系統；歷史學期抓取失敗只跳過該學期，current 失敗才保留舊目錄。

代價：無伺服器端把關（防灌水較弱）、即時計算只看最近 500 則評價；
課程目錄每日更新一次。

## 資料模型（Firestore）
| 集合 | 說明 |
| --- | --- |
| `reviews/{id}` | 一則評價（甜涼料可為 null＝快速評分；pushSource 標示系統平均/作者自填；status: published/hidden/removed） |
| `reports/{id}` | 檢舉紀錄；達 3 次由前端把評價改為 hidden（rules 驗證條件） |
| `aggregates/*`、`snapshots/*` | 免費版不使用（即時計算）；保留規則供升級 Blaze 後彙總/快照 |
| `users/{uid}` | 使用者按讚/收藏/認領文章清單（本人可讀寫） |
| `admins/{uid}` | 管理員角色（super/content/data）與 active |
| `rateLimits/{action}:{identity}` | 免費版不使用；保留供升級 Blaze 後伺服器速率限制 |
| `auditLogs`、`apiSyncLogs` | 後台操作與同步紀錄 |

課程聚合鍵：`dept + courseNo + teacher`（base64url 編碼為 courseId），跨學期聚合。
老師只有姓名、同名先以姓名聚合，後台保留合併/拆分維護。

## 未設定 Firebase 時
網站自動使用本機示範模式：範例目錄 + 標示清楚的示範評價 + localStorage，
可完整試搜尋、評分、按讚收藏、檢舉隱藏、編輯刪除流程。

## 目錄同步發布
- GitHub Actions（內容在 `docs/github-workflow-catalog-sync.yml`，需手動放回
  `.github/workflows/catalog-sync.yml`）：手動 + 每日台灣 09:10 跑
  `npm run build:catalog`（同步目錄 + 靜態建置）並部署到 Firebase Hosting。
  需在 repo 設定 FIREBASE_SERVICE_ACCOUNT secret 與 NEXT_PUBLIC_FIREBASE_* variables。
- 課程 API repo 留在原帳號不動，COURSE_API_URL 指向原帳號。
