import { create } from 'zustand';
import type { GuideRef } from './guide-refs';

interface GuideFocusState {
  target: GuideRef | null;
}

/** The block the guide or chat link last jumped to; its file keeps that block's rows mounted and expanded so the jump can reach it. */
const useGuideFocus = create<GuideFocusState>(() => ({ target: null }));

/** The focused target when it belongs to `path`, for pinning slices and auto-expanding gaps. */
export function useGuideFocusTarget(path: string): GuideRef | null {
  return useGuideFocus((state) => (state.target?.path === path ? state.target : null));
}

const FOCUS_CLASS = 'guide-line-focus';
const TOP_CLASS = 'guide-range-top';
const BOTTOM_CLASS = 'guide-range-bottom';

let expandingCount = 0;

/** Marks an async gap expansion for the focused target as in-flight so `focusGuideLine` waits for its rows. */
export function beginFocusExpansion(): void {
  expandingCount += 1;
}

export function endFocusExpansion(): void {
  expandingCount = Math.max(0, expandingCount - 1);
}

function rowByKey(scope: Element, key: string): HTMLTableRowElement | null {
  return scope.querySelector(`[data-find-line="${CSS.escape(key)}"]`)?.closest('tr') ?? null;
}

/**
 * The row showing `line`. A new-side line with no added or context row falls back to the removed row `delete-N` when
 * `allowRemoved`; that match is `guessed`, since N there is an old line number and may be an unrelated row while the
 * real line is still hidden in a gap that is being expanded.
 */
function findRow(
  scope: Element,
  side: GuideRef['side'],
  line: number,
  allowRemoved: boolean,
): { row: HTMLTableRowElement; guessed: boolean } | null {
  const keys = side === 'old' ? [`delete-${line}`] : [`add-${line}`, `context-${line}`];
  for (const key of keys) {
    const row = rowByKey(scope, key);
    if (row) {
      return { row, guessed: false };
    }
  }
  const removed = side === 'new' && allowRemoved ? rowByKey(scope, `delete-${line}`) : null;
  return removed ? { row: removed, guessed: true } : null;
}

function rowLineNumber(row: Element, side: GuideRef['side']): number | null {
  const keys = Array.from(row.querySelectorAll('[data-find-line]')).map((el) => el.getAttribute('data-find-line') ?? '');
  if (side === 'old') {
    for (const key of keys) {
      const match = /^delete-(\d+)$/.exec(key);
      if (match) {
        return Number(match[1]);
      }
    }
    return null;
  }
  for (const key of keys) {
    const match = /^(?:add|context)-(\d+)$/.exec(key);
    if (match) {
      return Number(match[1]);
    }
  }
  return null;
}

/**
 * The code rows from the block's first line to its last, in page order across `<tbody>` boundaries; rows in between
 * that hold no code (notes, comments) are left out, and removed lines inside a new-side block are kept so the outline
 * stays one piece. A block found through a guessed removed row is not `complete`, so the caller waits for any gap
 * expansion and takes the real rows if they appear.
 */
function blockRows(ref: GuideRef): { rows: HTMLTableRowElement[]; complete: boolean } {
  const scope = document.querySelector(`[data-find-scope="${CSS.escape(ref.path)}"]`);
  if (!scope || !ref.line) {
    return { rows: [], complete: false };
  }
  const start = findRow(scope, ref.side, ref.line, true);
  if (!start) {
    return { rows: [], complete: false };
  }
  const first = start.row;
  const end = ref.endLine && ref.endLine > ref.line ? ref.endLine : ref.line;
  if (end === ref.line) {
    return { rows: [first], complete: !start.guessed };
  }
  const codeRows = Array.from(scope.querySelectorAll('tr')).filter(
    (row): row is HTMLTableRowElement => row instanceof HTMLTableRowElement && !!row.querySelector('[data-find-line]'),
  );
  const startIdx = codeRows.indexOf(first);
  if (startIdx < 0) {
    return { rows: [first], complete: !start.guessed };
  }
  // Only a block that starts on a removed row, a block of removed lines, may end on one.
  const last = findRow(scope, ref.side, end, start.guessed);
  if (last) {
    const endIdx = codeRows.indexOf(last.row);
    if (endIdx >= startIdx) {
      return { rows: codeRows.slice(startIdx, endIdx + 1), complete: !start.guessed && !last.guessed };
    }
  }
  let lastInRange = startIdx;
  for (let i = startIdx + 1; i < codeRows.length; i++) {
    const num = rowLineNumber(codeRows[i], ref.side);
    if (num === null) {
      continue;
    }
    if (num > end) {
      break;
    }
    lastInRange = i;
  }
  return { rows: codeRows.slice(startIdx, lastInRange + 1), complete: false };
}

/** Marks rows as one outlined block, clearing the previous one. */
function markBlock(rows: Element[]): void {
  document.querySelectorAll(`.${FOCUS_CLASS}`).forEach((element) => element.classList.remove(FOCUS_CLASS, TOP_CLASS, BOTTOM_CLASS));
  rows.forEach((row, index) => {
    // Re-adding the class restarts the arrival pulse when the same block is stepped onto again.
    void (row as HTMLElement).offsetWidth;
    row.classList.add(FOCUS_CLASS);
    row.classList.toggle(TOP_CLASS, index === 0);
    row.classList.toggle(BOTTOM_CLASS, index === rows.length - 1);
  });
}

let cancelPrevious: (() => void) | null = null;

/** Clears any active line highlight and cancels any pending scroll-to-line poll. */
export function clearGuideFocus(): void {
  cancelPrevious?.();
  cancelPrevious = null;
  useGuideFocus.setState({ target: null });
  markBlock([]);
}

/**
 * Scrolls a line or block of the diff into the middle of the view and outlines it, waiting for its file, rows, and any
 * auto-expanded context gaps to mount. Until it shows, the file is brought on screen; a line the diff does not show
 * leaves the file there.
 */
export function focusGuideLine(ref: GuideRef): void {
  cancelPrevious?.();
  useGuideFocus.setState({ target: { ...ref } });
  markBlock([]);
  let disposed = false;
  let frame = 0;
  let fileShown = false;
  let partialSince: number | null = null;
  const started = performance.now();
  const settle = (rows: HTMLTableRowElement[]) => {
    rows[0].scrollIntoView({ behavior: 'instant', block: rows.length > 6 ? 'start' : 'center' });
    markBlock(rows);
  };
  const tick = () => {
    if (disposed) {
      return;
    }
    const now = performance.now();
    const { rows, complete } = blockRows(ref);
    if (rows.length > 0 && complete) {
      settle(rows);
      return;
    }
    if (rows.length > 0) {
      partialSince ??= now;
      if (expandingCount === 0 && now - partialSince >= 250) {
        settle(rows);
        return;
      }
    }
    if (!fileShown) {
      const file = document.getElementById(`file-${encodeURIComponent(ref.path)}`);
      if (file) {
        file.scrollIntoView({ behavior: 'instant', block: 'start' });
        fileShown = true;
      }
    }
    if (expandingCount > 0 || now - started < 4000) {
      frame = requestAnimationFrame(tick);
    } else if (rows.length > 0) {
      settle(rows);
    }
  };
  frame = requestAnimationFrame(tick);
  cancelPrevious = () => {
    disposed = true;
    cancelAnimationFrame(frame);
  };
}
