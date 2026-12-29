import type { MatchSpan } from "../shared/types";

export function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

export function toggleButton(
  label: string,
  title: string,
  initial: boolean
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = initial ? "toggle-btn active" : "toggle-btn";
  btn.textContent = label;
  btn.title = title;
  btn.setAttribute("aria-pressed", String(initial));
  return btn;
}

export function formatColumnLabel(column: string, fieldPath?: string): string {
  if (!fieldPath) return column;
  return fieldPath.startsWith("[]")
    ? `${column}${fieldPath}`
    : `${column}.${fieldPath}`;
}

export function basename(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

export function dirnameLabel(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  if (idx <= 0) return "";
  const dir = filePath.slice(0, idx);
  const parts = dir.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return dir;
  return `…/${parts.slice(-2).join("/")}`;
}

export function shortPath(filePath: string): string {
  const dir = dirnameLabel(filePath);
  const name = basename(filePath);
  return dir ? `${dir}/${name}` : name;
}

export function utf8ByteLengthOfCodePoint(cp: number): number {
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

/**
 * Convert Rust UTF-8 byte spans into JS UTF-16 code-unit spans without per-char TextEncoder allocations.
 */
export function utf8SpansToUtf16(text: string, spans: MatchSpan[]): MatchSpan[] {
  if (spans.length === 0) return [];
  let hasNonAscii = false;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) {
      hasNonAscii = true;
      break;
    }
  }
  if (!hasNonAscii) {
    return spans;
  }

  const byteToChar = new Map<number, number>();
  byteToChar.set(0, 0);
  let byteOffset = 0;
  let charOffset = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const charStep = cp > 0xffff ? 2 : 1;
    byteOffset += utf8ByteLengthOfCodePoint(cp);
    charOffset += charStep;
    byteToChar.set(byteOffset, charOffset);
    i += charStep;
  }

  return spans.map((s) => ({
    start: byteToChar.get(s.start) ?? 0,
    end: byteToChar.get(s.end) ?? text.length,
  }));
}

export function appendHighlightedText(
  container: HTMLElement,
  text: string,
  utf8Spans: MatchSpan[],
  truncateAroundMatch: boolean
): void {
  const spans = utf8SpansToUtf16(text, utf8Spans);
  let displayStart = 0;
  let displayEnd = text.length;
  let prefix = "";
  let suffix = "";

  if (truncateAroundMatch && text.length > 140) {
    const first = spans[0] ?? { start: 0, end: 0 };
    displayStart = Math.max(0, first.start - 36);
    displayEnd = Math.min(text.length, Math.max(first.end + 64, displayStart + 120));
    if (displayStart > 0) prefix = "…";
    if (displayEnd < text.length) suffix = "…";
  }

  if (prefix) {
    container.appendChild(document.createTextNode(prefix));
  }

  let cursor = displayStart;
  for (const span of spans) {
    const start = Math.max(displayStart, span.start);
    const end = Math.min(displayEnd, span.end);
    if (end <= start || start < cursor) continue;
    if (start > cursor) {
      container.appendChild(document.createTextNode(text.slice(cursor, start)));
    }
    const mark = document.createElement("mark");
    mark.className = "match-hit";
    mark.textContent = text.slice(start, end);
    container.appendChild(mark);
    cursor = end;
  }

  if (cursor < displayEnd) {
    container.appendChild(document.createTextNode(text.slice(cursor, displayEnd)));
  }
  if (suffix) {
    container.appendChild(document.createTextNode(suffix));
  }
}
