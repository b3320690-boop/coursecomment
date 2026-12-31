"use client";
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { currentUrl, goBack, recordVisit, restoreScroll, saveScroll } from "@/lib/navState";

/** 放在 layout：記錄站內導覽堆疊、保存捲動、返回時還原捲動位置。 */
export function NavTracker() {
  const pathname = usePathname();
  const first = useRef(true);
  useEffect(() => {
    try { window.history.scrollRestoration = "manual"; } catch { /* ignore */ }
    const url = currentUrl();
    const returning = recordVisit(url);
    if (returning) restoreScroll(url);
    else if (!first.current) window.scrollTo(0, 0); // 前進到新頁從頂部開始
    first.current = false;

    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => { saveScroll(currentUrl()); ticking = false; });
    };
    const onLeave = () => saveScroll(currentUrl());
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", onLeave);
    document.addEventListener("click", onLeave, true);
    return () => {
      saveScroll(url);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", onLeave);
      document.removeEventListener("click", onLeave, true);
    };
  }, [pathname]);
  return null;
}

/** 子頁面左上角返回鈕：回到上一頁並還原捲動與狀態；無站內上一頁回首頁。 */
export function BackButton() {
  return (
    <button type="button" className="back-btn" onClick={goBack} aria-label="返回上一頁">
      ← 返回
    </button>
  );
}
