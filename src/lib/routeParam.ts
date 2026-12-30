"use client";
import { useEffect, useState } from "react";

/**
 * 靜態輸出下動態路由的參數讀取。
 * /courses/<id> 與 /teachers/<name> 在 build 時只產生殼頁（_），
 * Firebase Hosting rewrite 把實際網址導到殼頁，參數要從網址列讀，
 * 不能用 Next 的 params（那會是殼頁的 "_"）。
 * 本機 dev（next dev）網址格式相同，一樣適用。
 */
export function usePathParam(segmentIndex: number): string | null {
  const [value, setValue] = useState<string | null>(null);
  useEffect(() => {
    const parts = window.location.pathname.split("/").filter(Boolean);
    const raw = parts[segmentIndex];
    setValue(raw ? decodeURIComponent(raw) : "");
  }, [segmentIndex]);
  return value;
}
