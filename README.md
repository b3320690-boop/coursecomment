# 好課推推（coursecomment）

中山大學選課經驗分享網站：課程甜／涼／料／推評分、修課心得、老師綜合分與排行榜。
手機優先、簡潔底色加彩色評分標籤。

## 快速開始（本機示範模式）
未設定 Firebase 也能跑：自動使用範例目錄、標示清楚的示範評價與 localStorage。

```bash
npm install
npm run dev        # http://localhost:3000
```

## 載入真實課程目錄
課程資料來自非官方課程 API（靜態 JSON）：
https://github.com/dennischu0116-boop/nsysu-course-api

```bash
npm run sync:catalog   # 產生 public/data/catalog.json、sections.json（排課班別）與 snapshot.json（不進版控）
```

目錄由 CDN 提供、前端快取搜尋，減少 Firestore 讀取（見 docs/ARCHITECTURE.md）。

## 環境變數
複製 `.env.example` 為 `.env.local` 並填入 Firebase Web 設定。
未填時使用本機示範模式。不要把真實金鑰或 `.env.local` 提交到 repo。

## Firebase 部署（全免費 Spark 版）
不用綁卡、不用 Blaze：Next.js 靜態輸出放 Firebase Hosting，
Firestore 存評價、Authentication 只做管理員電子郵件+密碼登入（一般使用者免登入）。
Spark 不提供 App Hosting 與 Cloud Functions，彙總/排行榜改前端即時計算、
檢舉自動隱藏改前端處理、課程目錄由 GitHub Actions 每日同步部署。

```bash
npm i -g firebase-tools
firebase login
firebase use <your-project-id>
npm run build:catalog   # 同步課程目錄 + 靜態輸出到 out/
firebase deploy --only hosting,firestore:rules,firestore:indexes
```

完整步驟見 [docs/DEPLOY.md](docs/DEPLOY.md)。

## 功能
- 首頁搜尋、熱門課程、最新心得；進階搜尋（關鍵字、系所、必選修、學期、甜涼料推最低分、排序）
- 課程頁聚合評價（推分最醒目）、老師頁綜合分（所有評價推分直接平均）
- 課程與老師雙排行榜（至少 3 筆才進榜，站內評價與外部參考合併計算）
- 排課系統（/schedule）：目前學期班別清單含推分/甜涼料顯示、週課表、衝堂標示、學分與平均推分統計、匯出課表圖片；已選存裝置
- 快速評分（只填推）／完整評分（甜涼料平均帶入推、可手動調整，標示推分來源）
- 匿名或暱稱；心得等欄位全選填；直接上架；檢舉 3 次自動隱藏待管理員確認
- 按讚、收藏先存裝置；同一裝置一門課一則評價，可編輯/刪除自己的文章
- 一般使用者完全免登入（不用 Google、不用學校信箱）；登入只保留給管理員（電子郵件+密碼，帳號在 Firebase Console 建立、不開放註冊）
- 首頁熱門/排行榜/平均分由前端即時計算（免費版無 Cloud Function 快照）
- 管理後台登入守衛與 admins/{uid} 角色檢查、文章搜尋管理
- 後台手動匯入外部分數：貼上文章只截取課程與甜/涼/料/推，不存原文與作者；
  外部參考分數與站內評價合併計算平均與排行榜，頁面標示筆數組成與來源連結（見 docs/ADMIN.md）
- GitHub Actions 每日同步課程目錄、建置並部署到 Firebase Hosting（workflow 需手動放回 .github/workflows/）
- 前端裝置節流防灌水（Turnstile/伺服器速率限制需升級 Blaze 後再加，程式已保留）
- 底部導覽：首頁、排行榜、＋評分（正中間）、收藏、我的

## 尚未完成（需連結 Firebase 後驗證/完成）
- Firebase 專案已建立；待啟用 Firestore/Auth、取得 Web 設定並首次部署（Spark 免費版）
  —— 安全底線：絕不收集選課系統／SSO 密碼；一般使用者免登入，管理員帳號由擁有者在 Console 建立。
- 管理員登入、後台權限、檢舉自動隱藏在真實 Firebase 上的實測
- 管理後台課程/老師合併、API 同步觸發、多管理員管理介面（TODO 已標示，見 docs/ADMIN.md）
- 留言功能（未定案，不在第一版）

> Repo：`b3320690-boop/coursecomment`。GitHub Actions 部署用這個 repo；
> 課程 API repo 留在原帳號不動。

## 資料來源聲明
課程資料為非官方 API 整理的公開靜態 JSON，非國立中山大學官方資料；
實際開課、時間、教室與選課規定以學校選課系統為準。

## 版本編號
版本與更新說明單一來源在 `src/lib/version.ts`（`APP_VERSION` + `CHANGELOG`）。
每次改版更新該檔即可，頁尾、「我的」頁與 `/changelog` 頁自動顯示。
