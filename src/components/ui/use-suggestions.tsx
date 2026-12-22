import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CompletionHead, CompletionRow, resultDetail } from "./completion-row";
import { suggest, type PickItem, type Source } from "../../lib/search-suggestions";

export type CompletionProps = { suggestions?: Source; processes?: Parameters<typeof suggest>[3] };

export function useSuggestions(
  field: React.RefObject<HTMLDivElement | null>, value: string, change: (text: string) => void,
  { suggestions, processes }: CompletionProps, label: string,
) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const pending = useRef<number | null>(null);
  const restore = useRef<number | null>(null);
  const [items, setItems] = useState<PickItem[]>([]);
  const [active, setActive] = useState(-1);
  const open = items.length > 0;
  const rich = items.some(item => item.summary);
  const [hover, setHover] = useState(-1);
  const preview = items[hover >= 0 ? hover : active];
  function close() {
    pending.current = null;
    setItems(old => old.length ? [] : old);
    setActive(-1);
    setHover(-1);
  }
  function show(caret: number) {
    setItems(suggest(value, caret, suggestions, processes));
    setActive(-1);
    setHover(-1);
  }
  function accept(item: PickItem) {
    close();
    restore.current = item.caret;
    change(item.value);
  }
  // Only take a new snapshot after editing, never on a telemetry tick.
  useLayoutEffect(() => {
    const input = field.current?.querySelector("input");
    if (restore.current != null) {
      input?.setSelectionRange(restore.current, restore.current);
      restore.current = null;
    }
    if (pending.current != null && input === document.activeElement) show(pending.current);
    else if (open) close();
    pending.current = null;
  }, [value]);

  useLayoutEffect(() => {
    const el = menu.current, anchor = field.current;
    if (!open || !el || !anchor) return;
    function place() {
      const r = anchor!.getBoundingClientRect();
      const width = Math.min(Math.max(rich ? 482 : 330, r.width), innerWidth - 16);
      const below = innerHeight - r.bottom - 12, above = r.top - 12;
      const flip = below < el!.scrollHeight + 8 && above > below;
      Object.assign(el!.style, {
        left: Math.max(8, Math.min(r.left, innerWidth - width - 8)) + "px",
        width: width + "px", maxHeight: Math.max(60, flip ? above : below) + "px",
        top: flip ? "auto" : r.bottom + 4 + "px", bottom: flip ? innerHeight - r.top + 4 + "px" : "auto",
      });
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    const dismiss = (e: Event) => {
      if (!el.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
    };
    window.addEventListener("resize", place);
    document.addEventListener("scroll", dismiss, true);
    document.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("blur", close);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", dismiss, true);
      document.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("blur", close);
    };
  }, [open, rich, items.length]);
  useLayoutEffect(() => {
    if (active >= 0) document.getElementById(id + active)?.scrollIntoView({ block: "nearest" });
  }, [active, id]);

  function keys(event: React.KeyboardEvent<HTMLInputElement>) {
    const key = event.key;
    if (event.ctrlKey && key === " ") show(event.currentTarget.selectionStart ?? value.length);
    else if (!open) return false;
    else if (key === "Escape") close();
    else if (key === "ArrowDown" || key === "ArrowUp") {
      setHover(-1);
      setActive(index => key === "ArrowDown" ? (index + 1) % items.length : index <= 0 ? items.length - 1 : index - 1);
    } else if (key === "Enter" && active >= 0) accept(items[active]);
    else {
      if (["ArrowLeft","ArrowRight","Home","End","Tab","Enter","F1"].includes(key)) close();
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  return {
    keys, close,
    props: {
      role: "combobox", "aria-autocomplete": "list" as const, "aria-expanded": open,
      "aria-controls": open ? id : undefined, "aria-activedescendant": active >= 0 ? id + active : undefined,
      onBlur: close, onPointerDown: close, onCompositionStart: close,
      onCompositionEnd: (event: React.CompositionEvent<HTMLInputElement>) => show(event.currentTarget.selectionStart ?? value.length),
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        pending.current = (event.nativeEvent as InputEvent).isComposing ? null : event.target.selectionStart;
        change(event.target.value);
      },
    },
    popup: open && createPortal(<div className="wb-completions" data-rich={rich || undefined} ref={menu}
      onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }}>
      {rich && <CompletionHead recorded={label === "Search recorded processes"}/>}
      <div className="wb-completion-list" onMouseLeave={() => setHover(-1)} id={id} role="listbox" aria-label={label + " suggestions"}>
        {items.map((item, i) =>
          <div key={item.value} role="option" id={id+i} aria-selected={i === active}
            data-process={!!item.summary || undefined} onMouseMove={() => setHover(i)}
            title={item.summary ? resultDetail(item) : item.text} onClick={() => accept(item)}>
            <CompletionRow item={item}/>
          </div>)}
      </div>
      {rich && <div className="wb-result-detail" aria-hidden="true">
        {preview ? resultDetail(preview) : "Select a process to see its path"}
      </div>}
      <div className="wb-completion-keys" aria-hidden="true"><kbd>↑ ↓</kbd> Navigate <kbd>Enter</kbd> Apply <kbd>Esc</kbd> Dismiss</div>
    </div>, document.body),
  };
}
