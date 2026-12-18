import { useEffect } from 'react';
import { create } from 'zustand';
import type { FileRef, FileRefIndex } from './file-refs';

export type CodeJumpHandler = (ref: FileRef) => void;

interface CodeJumpState {
  /** Active repo's prebuilt file index for resolving paths, suffixes, and basenames. */
  fileIndex: FileRefIndex | null;
  /** Files in the currently visible diff, prioritized ahead of the rest of the repo. */
  diffPaths: string[];
  /** Jump handler registered by the active view (DiffPage or TreePage). */
  handler: CodeJumpHandler | null;
  /** Default repo-level jump handler (opens in Files) when a non-code page is active. */
  fallback: CodeJumpHandler | null;
}

export const useCodeJumpStore = create<CodeJumpState>(() => ({
  fileIndex: null,
  diffPaths: [],
  handler: null,
  fallback: null,
}));

/** Opens a resolved file/line reference in the active view (or falls back to Files). */
export function jumpToCode(ref: FileRef): void {
  const { handler, fallback } = useCodeJumpStore.getState();
  if (handler) {
    handler(ref);
    return;
  }
  fallback?.(ref);
}

/** Registers the active page's code-jump handler (DiffPage or TreePage). */
export function useCodeJumpHandler(handler: CodeJumpHandler | null): void {
  useEffect(() => {
    useCodeJumpStore.setState({ handler });
    return () => {
      useCodeJumpStore.setState((state) => (state.handler === handler ? { handler: null } : state));
    };
  }, [handler]);
}

/** Registers the files in the currently visible diff so basename/suffix resolution prefers them. */
export function useCodeJumpDiffPaths(paths: string[] | null): void {
  // Keyed on the paths, not the array: every diff refetch builds a new array, and a new index re-renders every message.
  const key = paths ? paths.join('\0') : '';
  useEffect(() => {
    const next = key ? key.split('\0') : [];
    useCodeJumpStore.setState({ diffPaths: next });
    return () => {
      useCodeJumpStore.setState((state) => (state.diffPaths === next ? { diffPaths: [] } : state));
    };
  }, [key]);
}
