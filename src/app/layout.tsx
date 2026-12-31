import type { Metadata } from "next";
import { BottomNav, TopNav, ToastHost } from "@/components/ui";
import { NavTracker } from "@/components/back";
import { APP_VERSION } from "@/lib/version";
import "./globals.css";

export const metadata: Metadata = {
  title: "好課推推｜中山大學選課經驗分享",
  description: "中山大學課程甜、涼、料、推評分與修課心得，選課前先看學長姐怎麼說。",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-Hant-TW">
      <body>
        <header className="topbar"><div className="topbar-inner"><div className="brand"><a href="/">好課推推</a><span className="muted small">中山大學選課經驗分享</span></div><TopNav /></div></header>
        <NavTracker /><main className="container">{children}</main>
        <footer className="footer muted small">
          課程資料來源為非官方課程 API 靜態 JSON，非國立中山大學官方網站；實際開課資訊以學校選課系統為準。
          <br />
          好課推推 v{APP_VERSION}・<a href="/changelog">更新說明</a>
        </footer>
        <BottomNav /><ToastHost />
      </body>
    </html>
  );
}
