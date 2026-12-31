"use client";
import { useEffect, useRef, useState } from "react";

/**
 * 站內導覽堆疊與捲動/狀態還原（返回上一頁功能）。
 * - 堆疊存在 sessionStorage，整頁跳轉（<a>）與 Next Link 切換都適用。
 * - 捲動位置依網址保存；返回時等資料載入、頁面長高後再捲回。
 * - 直接打開子頁（堆疊只有自己）時返回回首頁，不跳出站外。
 */
const STACK_KEY = "hktt-nav-stack";
const SCROLL_KEY = "hktt-nav-scroll";
const PENDING_KEY = "hktt-nav-pending-restore";

function readJSON<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJSON(key: string, value: unknown) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 儲存空間不足時靜默略過 */
  }
}

export function currentUrl() {
  return window.location.pathname + window.location.search;
}
export function getStack(): string[] {
  return readJSON<string[]>(STACK_KEY, []);
}

/** 記錄目前頁面；回傳是否為「返回到這一頁」。 */
export function recordVisit(url: string): boolean {
  const stack = getStack();
  let returning = false;
  const navType = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type;
  const idx = stack.lastIndexOf(url);
  if (stack[stack.length - 1] === url) {
    // 重新整理或同頁重訪：堆疊不變；瀏覽器返回鍵回到同網址也算返回
    returning = navType === "back_forward";
  } else if (stack.length >= 2 && stack[stack.length - 2] === url) {
    stack.pop(); // 返回上一頁
    returning = true;
  } else if (navType === "back_forward" && idx >= 0) {
    stack.length = idx + 1; // 瀏覽器返回鍵跳回較早的頁面
    returning = true;
  } else {
    stack.push(url);
    if (stack.length > 50) stack.splice(0, stack.length - 50);
  }
  writeJSON(STACK_KEY, stack);
  try {
    if (sessionStorage.getItem(PENDING_KEY) === url) {
      returning = true;
      sessionStorage.removeItem(PENDING_KEY);
    }
  } catch { /* ignore */ }
  return returning;
}

export function saveScroll(url: string) {
  const map = readJSON<Record<string, number>>(SCROLL_KEY, {});
  map[url] = window.scrollY;
  const keys = Object.keys(map);
  if (keys.length > 50) for (const k of keys.slice(0, keys.length - 50)) delete map[k];
  writeJSON(SCROLL_KEY, map);
}

/** 返回時還原捲動：資料非同步載入、頁面會長高，重試到捲得動為止；使用者一操作就停。 */
export function restoreScroll(url: string) {
  const y = readJSON<Record<string, number>>(SCROLL_KEY, {})[url];
  if (!y || y <= 0) return;
  let stopped = false;
  const stop = () => { stopped = true; cleanup(); };
  const cleanup = () => {
    window.removeEventListener("wheel", stop);
    window.removeEventListener("touchstart", stop);
    window.removeEventListener("keydown", stop);
  };
  window.addEventListener("wheel", stop, { passive: true });
  window.addEventListener("touchstart", stop, { passive: true });
  window.addEventListener("keydown", stop);
  const started = Date.now();
  const attempt = () => {
    if (stopped) return;
    const maxY = document.documentElement.scrollHeight - window.innerHeight;
    if (maxY >= y - 4) {
      window.scrollTo(0, y);
      cleanup();
      return;
    }
    if (Date.now() - started > 4000) {
      window.scrollTo(0, Math.max(0, maxY));
      cleanup();
      return;
    }
    requestAnimationFrame(attempt);
  };
  requestAnimationFrame(attempt);
}

/** 返回上一頁：有站內上一頁就 history.back()（與瀏覽器上一頁一致），否則回首頁。 */
export function goBack() {
  const stack = getStack();
  const url = currentUrl();
  saveScroll(url);
  // 堆疊最後一筆應為目前頁；上一筆才是返回目標
  const prev = stack[stack.length - 1] === url ? stack[stack.length - 2] : stack[stack.length - 1];
  if (prev && prev !== url) {
    try { sessionStorage.setItem(PENDING_KEY, prev); } catch { /* ignore */ }
    window.history.back();
    // 保險：若 history 沒有站內上一頁（例如堆疊與瀏覽器紀錄不一致），短暫後直接導向目標
    setTimeout(() => {
      if (currentUrl() === url) window.location.href = prev;
    }, 350);
  } else {
    window.location.href = "/";
  }
}

/**
 * 列表狀態保存（排行榜分頁、搜尋關鍵字與篩選等）：
 * 掛載後從 sessionStorage 還原，之後每次變更自動保存，返回列表時狀態還在。
 */
export function useSessionState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(initial);
  const loaded = useRef(false);
  useEffect(() => {
    const saved = readJSON<T | null>(`hktt-state-${key}`, null);
    if (saved !== null) setValue(saved);
    loaded.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    if (loaded.current) writeJSON(`hktt-state-${key}`, value);
  }, [key, value]);
  return [value, setValue] as const;
}
