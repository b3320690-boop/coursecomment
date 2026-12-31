"use client";
import { useEffect, useMemo, useRef, useState } from "react";

/**
 * 系所輸入篩選 combobox：輸入關鍵字即時篩選清單（開頭符合排前面，
 * 其次包含），點選或鍵盤 ↑↓＋Enter 選定；清空回到全部（value=""）。
 * value 是已選定的系所（"" 表示全部/不排除），打字本身不改 value，
 * 避免打到一半就把列表篩成不存在的系所。
 */
export function DeptCombobox({
  options, value, onChange, placeholder, ariaLabel,
}: {
  options: string[];
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  ariaLabel: string;
}) {
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // 外部改 value（例如清除篩選）時同步顯示文字；打字中不覆蓋
  useEffect(() => { if (document.activeElement !== inputRef.current) setText(value); }, [value]);

  const filtered = useMemo(() => {
    const kw = text.trim();
    if (!kw || kw === value) return options;
    const starts = options.filter((d) => d.startsWith(kw));
    const contains = options.filter((d) => !d.startsWith(kw) && d.includes(kw));
    return [...starts, ...contains];
  }, [options, text, value]);

  const pick = (d: string) => {
    onChange(d);
    setText(d);
    setOpen(false);
    inputRef.current?.blur();
  };
  const clear = () => {
    onChange("");
    setText("");
    setHighlight(0);
    inputRef.current?.focus();
  };

  return (
    <div className="dept-combobox" ref={rootRef}
      onBlur={(e) => {
        if (!rootRef.current?.contains(e.relatedTarget as Node)) {
          setOpen(false);
          setText(value); // 沒選定就還原成已選系所（或空＝全部）
        }
      }}>
      <input ref={inputRef} value={text} placeholder={placeholder} aria-label={ariaLabel}
        role="combobox" aria-expanded={open} aria-autocomplete="list" autoComplete="off"
        onFocus={() => { setOpen(true); setHighlight(Math.max(0, filtered.indexOf(value))); }}
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          setOpen(true);
          setHighlight(0);
          if (!v.trim()) onChange(""); // 清空立即回到全部
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setHighlight((h) => Math.min(h + 1, filtered.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHighlight((h) => Math.max(h - 1, 0)); }
          else if (e.key === "Enter") {
            e.preventDefault();
            if (open && filtered[highlight]) pick(filtered[highlight]);
            else if (!text.trim()) pick("");
          } else if (e.key === "Escape") { setOpen(false); setText(value); }
        }} />
      {(value || text) && (
        <button type="button" className="dept-combobox-clear" aria-label={`清除${ariaLabel}，回到全部`}
          onMouseDown={(e) => e.preventDefault()} onClick={clear}>✕</button>
      )}
      {open && (
        <ul className="dept-combobox-list" role="listbox" aria-label={`${ariaLabel}清單`}>
          <li>
            <button type="button" role="option" aria-selected={!value}
              className={`dept-combobox-item${!value ? " active" : ""}`}
              onMouseDown={(e) => e.preventDefault()} onClick={() => pick("")}>
              {placeholder}
            </button>
          </li>
          {filtered.length === 0 && <li className="dept-combobox-empty">沒有符合「{text.trim()}」的系所</li>}
          {filtered.slice(0, 60).map((d, i) => (
            <li key={d}>
              <button type="button" role="option" aria-selected={d === value}
                className={`dept-combobox-item${d === value ? " active" : ""}${i === highlight ? " highlight" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setHighlight(i)}
                onClick={() => pick(d)}>
                {d}
              </button>
            </li>
          ))}
          {filtered.length > 60 && <li className="dept-combobox-empty">還有 {filtered.length - 60} 個，繼續輸入縮小範圍</li>}
        </ul>
      )}
    </div>
  );
}
