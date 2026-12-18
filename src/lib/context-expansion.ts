import type { DiffHunk, DiffLine } from '@/lib/diff-parser';
import type { Side } from './types';

const EXPAND_CHUNK_SIZE = 20;
const AUTO_EXPAND_PADDING = 5;
const SMALL_REMAINDER_THRESHOLD = 10;

export interface ExpandableGap {
  id: string;
  position: 'top' | 'between' | 'bottom';
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
  totalLines: number;
}

export interface GapExpansion {
  fromTop: number;
  fromBottom: number;
  linesFromTop: DiffLine[];
  linesFromBottom: DiffLine[];
}

export function computeGaps(hunks: DiffHunk[], fileLineCount: number | null): ExpandableGap[] {
  if (hunks.length === 0) {
    return [];
  }

  const gaps: ExpandableGap[] = [];

  const firstHunk = hunks[0];
  if (firstHunk.oldStart > 1) {
    const hiddenLines = firstHunk.oldStart - 1;
    gaps.push({
      id: 'top',
      position: 'top',
      oldStart: 1,
      oldEnd: firstHunk.oldStart - 1,
      newStart: 1,
      newEnd: firstHunk.newStart - 1,
      totalLines: hiddenLines,
    });
  }

  for (let i = 0; i < hunks.length - 1; i++) {
    const current = hunks[i];
    const next = hunks[i + 1];
    const currentEnd = current.oldStart + current.oldCount;
    const nextStart = next.oldStart;
    const hiddenLines = nextStart - currentEnd;

    if (hiddenLines > 0) {
      const currentNewEnd = current.newStart + current.newCount;
      gaps.push({
        id: `between-${i}`,
        position: 'between',
        oldStart: currentEnd,
        oldEnd: nextStart - 1,
        newStart: currentNewEnd,
        newEnd: next.newStart - 1,
        totalLines: hiddenLines,
      });
    }
  }

  const lastHunk = hunks[hunks.length - 1];
  const lastOldEnd = lastHunk.oldStart + lastHunk.oldCount;
  const lastNewEnd = lastHunk.newStart + lastHunk.newCount;

  if (fileLineCount !== null) {
    const remaining = fileLineCount - lastOldEnd + 1;

    if (remaining > 0) {
      gaps.push({
        id: 'bottom',
        position: 'bottom',
        oldStart: lastOldEnd,
        oldEnd: fileLineCount,
        newStart: lastNewEnd,
        newEnd: lastNewEnd + remaining - 1,
        totalLines: remaining,
      });
    }
  }

  return gaps;
}

export function createContextLines(
  fileLines: string[],
  oldStart: number,
  oldEnd: number,
  newOffset: number
): DiffLine[] {
  const lines: DiffLine[] = [];
  for (let i = oldStart; i <= oldEnd; i++) {
    const content = fileLines[i - 1] ?? '';
    lines.push({
      type: 'context',
      content,
      oldLineNumber: i,
      newLineNumber: i + newOffset,
    });
  }
  return lines;
}

export function getExpandRange(
  gap: ExpandableGap,
  direction: 'up' | 'down' | 'all',
  alreadyExpanded: { fromTop: number; fromBottom: number }
): { oldStart: number; oldEnd: number } | null {
  const remainingStart = gap.oldStart + alreadyExpanded.fromTop;
  const remainingEnd = gap.oldEnd - alreadyExpanded.fromBottom;

  if (remainingStart > remainingEnd) {
    return null;
  }

  const remaining = remainingEnd - remainingStart + 1;

  if (direction === 'all' || remaining <= EXPAND_CHUNK_SIZE) {
    return { oldStart: remainingStart, oldEnd: remainingEnd };
  }

  if (direction === 'down') {
    return { oldStart: remainingStart, oldEnd: Math.min(remainingStart + EXPAND_CHUNK_SIZE - 1, remainingEnd) };
  }

  return { oldStart: Math.max(remainingEnd - EXPAND_CHUNK_SIZE + 1, remainingStart), oldEnd: remainingEnd };
}

const EMPTY_EXPANSION: GapExpansion = { fromTop: 0, fromBottom: 0, linesFromTop: [], linesFromBottom: [] };

function gapSideBounds(gap: ExpandableGap, side: Side): { start: number; end: number; offset: number } {
  const offset = gap.newStart - gap.oldStart;
  return side === 'old'
    ? { start: gap.oldStart, end: gap.oldEnd, offset }
    : { start: gap.newStart, end: gap.newEnd, offset };
}

/** Whether `gap` still hides any lines in `[startLine, endLine]` on `side`. */
export function gapHidesRange(
  gap: ExpandableGap,
  existing: Pick<GapExpansion, 'fromTop' | 'fromBottom'> | undefined,
  startLine: number,
  endLine: number,
  side: Side,
): boolean {
  const { start, end } = gapSideBounds(gap, side);
  const overlapStart = Math.max(startLine, start);
  const overlapEnd = Math.min(endLine, end);
  if (overlapStart > overlapEnd) {
    return false;
  }
  const hiddenStart = start + (existing?.fromTop ?? 0);
  const hiddenEnd = end - (existing?.fromBottom ?? 0);
  if (hiddenStart > hiddenEnd) {
    return false;
  }
  return overlapStart <= hiddenEnd && overlapEnd >= hiddenStart;
}

/** Gaps that still hide at least one line in `[startLine, endLine]` on `side`. */
export function gapsNeedingExpansion(
  gaps: readonly ExpandableGap[],
  expansions: ReadonlyMap<string, GapExpansion>,
  startLine: number,
  endLine: number,
  side: Side,
): ExpandableGap[] {
  return gaps.filter((gap) => gapHidesRange(gap, expansions.get(gap.id), startLine, endLine, side));
}

/**
 * Expands `gap` just enough from its nearer edge (plus a few lines of context) to reveal `[startLine, endLine]`
 * on `side`, or expands the rest of the gap when only a handful of hidden lines would remain.
 */
export function expandGapToInclude(
  gap: ExpandableGap,
  existing: GapExpansion | undefined,
  fileLines: string[],
  startLine: number,
  endLine: number,
  side: Side,
  padding = AUTO_EXPAND_PADDING,
): GapExpansion | null {
  const current = existing ?? EMPTY_EXPANSION;
  if (!gapHidesRange(gap, current, startLine, endLine, side)) {
    return null;
  }

  const { start, end, offset } = gapSideBounds(gap, side);
  const hiddenStart = start + current.fromTop;
  const hiddenEnd = end - current.fromBottom;
  const overlapStart = Math.max(startLine, hiddenStart);
  const overlapEnd = Math.min(endLine, hiddenEnd);
  const needStart = Math.max(hiddenStart, overlapStart - padding);
  const needEnd = Math.min(hiddenEnd, overlapEnd + padding);

  let direction: 'up' | 'down' | 'all';
  if (gap.position === 'top') {
    direction = needStart - hiddenStart <= SMALL_REMAINDER_THRESHOLD ? 'all' : 'up';
  } else if (gap.position === 'bottom') {
    direction = hiddenEnd - needEnd <= SMALL_REMAINDER_THRESHOLD ? 'all' : 'down';
  } else {
    const costDown = needEnd - hiddenStart + 1;
    const costUp = hiddenEnd - needStart + 1;
    if (costDown <= costUp) {
      direction = hiddenEnd - needEnd <= SMALL_REMAINDER_THRESHOLD ? 'all' : 'down';
    } else {
      direction = needStart - hiddenStart <= SMALL_REMAINDER_THRESHOLD ? 'all' : 'up';
    }
  }

  const toOld = (line: number) => (side === 'old' ? line : line - offset);
  const hiddenOldStart = toOld(hiddenStart);
  const hiddenOldEnd = toOld(hiddenEnd);

  if (direction === 'all') {
    const contextLines = createContextLines(fileLines, hiddenOldStart, hiddenOldEnd, offset);
    return {
      fromTop: gap.totalLines,
      fromBottom: 0,
      linesFromTop: [...current.linesFromTop, ...contextLines, ...current.linesFromBottom],
      linesFromBottom: [],
    };
  }

  if (direction === 'down') {
    const oldEnd = toOld(needEnd);
    const contextLines = createContextLines(fileLines, hiddenOldStart, oldEnd, offset);
    return {
      ...current,
      fromTop: current.fromTop + (oldEnd - hiddenOldStart + 1),
      linesFromTop: [...current.linesFromTop, ...contextLines],
    };
  }

  const oldStart = toOld(needStart);
  const contextLines = createContextLines(fileLines, oldStart, hiddenOldEnd, offset);
  return {
    ...current,
    fromBottom: current.fromBottom + (hiddenOldEnd - oldStart + 1),
    linesFromBottom: [...contextLines, ...current.linesFromBottom],
  };
}
