/** A resolved reference to a file, line, or line range in the active repository. */
export interface FileRef {
  path: string;
  line?: number;
  endLine?: number;
}

/** Precomputed repo file lookup tables for O(1) path, suffix, and basename resolution. */
export interface FileRefIndex {
  /** Normalized repo root with trailing slash, for stripping absolute paths inside this repo. */
  repoPrefix: string;
  /** Exact repo-relative paths (diff files + tree files). */
  exact: Set<string>;
  /** All repo-relative paths sharing a basename, current diff files first. */
  byBasename: Map<string, string[]>;
}

const FILE_HREF_PREFIX = '#diffity-file:';
const URL_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const HASH_LINE_SUFFIX = /#L(\d+)(?:-L?(\d+))?$/;
const COLON_LINE_SUFFIX = /:L?(\d+)(?::\d+)?(?:[-–]L?(\d+)(?::\d+)?)?$/;
const TOKEN_SPLIT = /([\s,;—]+)/;
const TRAILING_PUNCT = /[.,;:!?]$/;
const LEADING_WRAP = /^['"`<@]/;
const TRAILING_WRAP = /['"`>]$/;
const MATCHING_PAIR: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const OPENER_FOR: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/');
}

function basenameOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(slash + 1) : path;
}

/** Builds a fast file lookup index, prioritizing `diffPaths` before `treePaths` on basename/suffix matches. */
export function buildFileRefIndex(
  repoPath: string,
  diffPaths: readonly string[],
  treePaths: readonly string[],
): FileRefIndex | null {
  const exact = new Set<string>();
  const byBasename = new Map<string, string[]>();

  const add = (raw: string) => {
    const path = normalizeSlashes(raw).replace(/^\.\//, '');
    if (!path || exact.has(path)) {
      return;
    }
    exact.add(path);
    const base = basenameOf(path);
    const list = byBasename.get(base);
    if (list) {
      list.push(path);
    } else {
      byBasename.set(base, [path]);
    }
  };

  for (const path of diffPaths) {
    add(path);
  }
  for (const path of treePaths) {
    add(path);
  }

  if (exact.size === 0) {
    return null;
  }

  const normalizedRepo = normalizeSlashes(repoPath).replace(/\/+$/, '');
  const repoPrefix = normalizedRepo ? `${normalizedRepo}/` : '';
  return { repoPrefix, exact, byBasename };
}

function parseLineSuffix(raw: string): { pathPart: string; line?: number; endLine?: number; hasLine: boolean } {
  const hashMatch = HASH_LINE_SUFFIX.exec(raw);
  if (hashMatch) {
    const line = Number(hashMatch[1]);
    if (line >= 1 && Number.isSafeInteger(line)) {
      const end = hashMatch[2] ? Number(hashMatch[2]) : undefined;
      return {
        pathPart: raw.slice(0, hashMatch.index),
        line,
        endLine: end && Number.isSafeInteger(end) && end > line ? end : undefined,
        hasLine: true,
      };
    }
  }

  const colonMatch = COLON_LINE_SUFFIX.exec(raw);
  if (colonMatch) {
    const line = Number(colonMatch[1]);
    if (line >= 1 && Number.isSafeInteger(line)) {
      const end = colonMatch[2] ? Number(colonMatch[2]) : undefined;
      return {
        pathPart: raw.slice(0, colonMatch.index),
        line,
        endLine: end && Number.isSafeInteger(end) && end > line ? end : undefined,
        hasLine: true,
      };
    }
  }

  return { pathPart: raw, hasLine: false };
}

function lookupCandidate(
  candidate: string,
  index: FileRefIndex,
  allowExactExtensionless: boolean,
  hasLine: boolean,
): string | null {
  if (!candidate || candidate.includes('..') && /(^|\/)\.\.(\/|$)/.test(candidate)) {
    return null;
  }

  const hasSlash = candidate.includes('/');
  const hasDot = candidate.includes('.');

  if (index.exact.has(candidate)) {
    if (!hasSlash && !hasDot && !hasLine && !allowExactExtensionless) {
      return null;
    }
    return candidate;
  }

  const base = basenameOf(candidate);
  const matches = index.byBasename.get(base);
  if (!matches || matches.length === 0) {
    return null;
  }

  if (hasSlash) {
    const suffix = `/${candidate}`;
    return matches.find((path) => path.endsWith(suffix)) ?? null;
  }

  if (!hasDot && !hasLine) {
    return null;
  }
  return matches[0];
}

function resolveCandidate(
  raw: string,
  index: FileRefIndex,
  allowExactExtensionless: boolean,
): FileRef | null {
  if (!raw || URL_SCHEME.test(raw)) {
    return null;
  }

  const { pathPart, line, endLine, hasLine } = parseLineSuffix(raw);
  if (!pathPart) {
    return null;
  }

  let normalized = normalizeSlashes(pathPart);
  if (index.repoPrefix && normalized.startsWith(index.repoPrefix)) {
    normalized = normalized.slice(index.repoPrefix.length);
  }
  if (normalized.startsWith('/')) {
    return null;
  }
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  if (!normalized || normalized.endsWith('/')) {
    return null;
  }

  let resolved = lookupCandidate(normalized, index, allowExactExtensionless, hasLine);
  if (!resolved && (normalized.startsWith('a/') || normalized.startsWith('b/'))) {
    resolved = lookupCandidate(normalized.slice(2), index, allowExactExtensionless, hasLine);
  }
  if (!resolved) {
    return null;
  }

  return line !== undefined
    ? (endLine !== undefined ? { path: resolved, line, endLine } : { path: resolved, line })
    : { path: resolved };
}

/** Parses an entire inline code string (allowing spaces and root extensionless filenames). */
export function parseWholeFileRef(text: string, index: FileRefIndex): FileRef | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes('\n')) {
    return null;
  }
  return resolveCandidate(trimmed, index, true);
}

function countChar(text: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ch) {
      count++;
    }
  }
  return count;
}

interface PeeledMatch {
  leading: string;
  matched: string;
  ref: FileRef;
  trailing: string;
}

function peelToken(token: string, index: FileRefIndex, allowExactExtensionless: boolean): PeeledMatch | null {
  let start = 0;
  let end = token.length;

  const trySlice = (): PeeledMatch | null => {
    const slice = token.slice(start, end);
    if (!slice || URL_SCHEME.test(slice)) {
      return null;
    }
    const ref = resolveCandidate(slice, index, allowExactExtensionless && start === 0 && end === token.length);
    if (!ref) {
      return null;
    }
    return {
      leading: token.slice(0, start),
      matched: slice,
      ref,
      trailing: token.slice(end),
    };
  };

  const direct = trySlice();
  if (direct) {
    return direct;
  }

  while (start < end) {
    const prevStart = start;
    const prevEnd = end;
    const slice = token.slice(start, end);

    if (URL_SCHEME.test(slice)) {
      return null;
    }

    if (TRAILING_PUNCT.test(slice)) {
      end--;
    } else if (TRAILING_WRAP.test(slice)) {
      end--;
    } else if (LEADING_WRAP.test(slice)) {
      start++;
    } else {
      const first = slice[0];
      const last = slice[slice.length - 1];
      if (MATCHING_PAIR[first] === last && slice.length > 2) {
        start++;
        end--;
      } else if (OPENER_FOR[last] && countChar(slice, last) > countChar(slice, OPENER_FOR[last])) {
        end--;
      } else if (MATCHING_PAIR[first] && countChar(slice, first) > countChar(slice, MATCHING_PAIR[first])) {
        start++;
      }
    }

    if (start === prevStart && end === prevEnd) {
      break;
    }

    const found = trySlice();
    if (found) {
      return found;
    }
  }

  return null;
}

/** A bare line, `:192` or `:186-190`, optionally in brackets or followed by punctuation. */
const CONTINUATION = /^([([]?)(:L?\d+(?::\d+)?(?:[-–]L?\d+(?::\d+)?)?)([)\].:!?]*)$/;
/** Words that keep a `:N` chain going, as in `types.go:30, :42 and :50`. */
const CHAIN_WORDS = new Set(['and', 'or', '&']);

/**
 * The file the text last referenced. A bare `:N` after it, with only separators, other `:N` or "and"/"or" between,
 * is a line in that file; any other word ends the chain.
 */
export interface RefChain {
  path: string | null;
}

function peelContinuation(token: string, path: string): PeeledMatch | null {
  const match = CONTINUATION.exec(token);
  if (!match) {
    return null;
  }
  const { line, endLine } = parseLineSuffix(match[2]);
  if (line === undefined) {
    return null;
  }
  return {
    leading: match[1],
    matched: match[2],
    ref: endLine !== undefined ? { path, line, endLine } : { path, line },
    trailing: match[3],
  };
}

export interface FileRefPart {
  text: string;
  ref: FileRef | null;
}

/** Splits text into plain spans and validated repository file references, continuing and updating `chain`. */
export function splitFileRefs(text: string, index: FileRefIndex, inCode = false, chain: RefChain = { path: null }): FileRefPart[] {
  const parts: FileRefPart[] = [];
  const pushPlain = (value: string) => {
    if (!value) {
      return;
    }
    const prev = parts[parts.length - 1];
    if (prev && prev.ref === null) {
      prev.text += value;
    } else {
      parts.push({ text: value, ref: null });
    }
  };

  const segments = text.split(TOKEN_SPLIT);
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (!segment) {
      continue;
    }
    if (i % 2 === 1) {
      pushPlain(segment);
      continue;
    }
    const peeled = peelToken(segment, index, inCode) ?? (chain.path ? peelContinuation(segment, chain.path) : null);
    if (!peeled) {
      if (!CHAIN_WORDS.has(segment.toLowerCase())) {
        chain.path = null;
      }
      pushPlain(segment);
      continue;
    }
    chain.path = peeled.ref.path;
    pushPlain(peeled.leading);
    parts.push({ text: peeled.matched, ref: peeled.ref });
    pushPlain(peeled.trailing);
  }

  return parts;
}

/** Encodes a `FileRef` into an internal href consumed by `MarkdownContent`. */
export function fileRefHref(ref: FileRef, code = false): string {
  const range = ref.line
    ? (ref.endLine && ref.endLine > ref.line ? `:${ref.line}-${ref.endLine}` : `:${ref.line}`)
    : '';
  return `${FILE_HREF_PREFIX}${code ? 'code:' : ''}${encodeURIComponent(ref.path)}${range}`;
}

/** Decodes an internal `#diffity-file:` href back into a `FileRef`. */
export function fileRefFromHref(href: string | undefined): { ref: FileRef; code: boolean } | null {
  if (!href?.startsWith(FILE_HREF_PREFIX)) {
    return null;
  }
  let rest = href.slice(FILE_HREF_PREFIX.length);
  let code = false;
  if (rest.startsWith('code:')) {
    code = true;
    rest = rest.slice('code:'.length);
  }
  const match = /^([^:]+)(?::(\d+)(?:-(\d+))?)?$/.exec(rest);
  if (!match) {
    return null;
  }
  let path: string;
  try {
    path = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  const line = match[2] ? Number(match[2]) : undefined;
  const endLine = match[3] ? Number(match[3]) : undefined;
  return {
    ref: {
      path,
      ...(line !== undefined ? { line } : {}),
      ...(line !== undefined && endLine !== undefined && endLine > line ? { endLine } : {}),
    },
    code,
  };
}

/** Resolves an author/agent-written relative or `file://` Markdown link href against the repo index. */
export function parseFileRefHref(href: string | undefined, index: FileRefIndex): FileRef | null {
  if (!href || href.startsWith('#') || /^(https?|mailto):/i.test(href)) {
    return null;
  }
  let raw = href;
  if (raw.startsWith('file://')) {
    raw = raw.slice('file://'.length);
    if (/^\/[A-Za-z]:\//.test(raw)) {
      raw = raw.slice(1);
    }
  } else if (URL_SCHEME.test(raw)) {
    return null;
  }
  const hashIdx = raw.indexOf('#');
  const fragment = hashIdx >= 0 ? raw.slice(hashIdx) : '';
  let beforeHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const queryIdx = beforeHash.indexOf('?');
  if (queryIdx >= 0) {
    beforeHash = beforeHash.slice(0, queryIdx);
  }
  try {
    beforeHash = decodeURIComponent(beforeHash);
  } catch {
    // Keep raw path when percent-encoding is malformed.
  }
  return resolveCandidate(`${beforeHash}${fragment}`, index, true);
}

/** Human-readable location string, e.g. `lib/parser/types.go:30-45`. */
export function formatFileRef(ref: FileRef): string {
  if (!ref.line) {
    return ref.path;
  }
  return ref.endLine && ref.endLine > ref.line ? `${ref.path}:${ref.line}-${ref.endLine}` : `${ref.path}:${ref.line}`;
}

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function hasMentionClass(node: HastNode): boolean {
  const classes = node.properties?.className;
  if (!Array.isArray(classes)) {
    return false;
  }
  return classes.includes('mention') || classes.includes('project-mention');
}

function makeLinkNode(text: string, ref: FileRef, code: boolean): HastNode {
  return {
    type: 'element',
    tagName: 'a',
    properties: { href: fileRefHref(ref, code) },
    children: [{ type: 'text', value: text }],
  };
}

function inlineCodeText(node: HastNode): string | null {
  if (!node.children || node.children.length === 0) {
    return null;
  }
  let text = '';
  for (const child of node.children) {
    if (child.type !== 'text' || typeof child.value !== 'string') {
      return null;
    }
    text += child.value;
  }
  return text;
}

/** Inline elements a `:N` chain runs through, as in `**types.go:30**, :42`; any other element ends it. */
const INLINE_TAGS = new Set(['a', 'b', 'del', 'em', 'i', 'mark', 's', 'span', 'strong', 'sub', 'sup']);

function linkifyNode(node: HastNode, index: FileRefIndex, chain: RefChain = { path: null }) {
  if (!node.children || node.tagName === 'pre' || hasMentionClass(node)) {
    chain.path = null;
    return;
  }
  if (node.tagName === 'a') {
    const href = node.properties?.href;
    let ref = typeof href === 'string' ? fileRefFromHref(href)?.ref ?? null : null;
    if (!href) {
      const text = inlineCodeText(node);
      ref = text ? parseWholeFileRef(text, index) : null;
      if (ref) {
        node.properties = { ...node.properties, href: fileRefHref(ref, false) };
      }
    }
    chain.path = ref?.path ?? null;
    return;
  }
  const next: HastNode[] = [];
  for (const child of node.children) {
    if (child.type === 'element' && child.tagName === 'code') {
      const text = inlineCodeText(child);
      if (text === null) {
        chain.path = null;
        next.push(child);
        continue;
      }
      const whole = parseWholeFileRef(text, index);
      if (whole) {
        chain.path = whole.path;
        next.push(makeLinkNode(text, whole, true));
        continue;
      }
      const parts = splitFileRefs(text, index, true, chain);
      // A span holding just `:N` after a file reference becomes a chip link, like a span holding the whole reference.
      if (parts.length === 1 && parts[0].ref) {
        next.push(makeLinkNode(text, parts[0].ref, true));
        continue;
      }
      if (parts.some((part) => part.ref !== null)) {
        child.children = parts.map((part) =>
          part.ref ? makeLinkNode(part.text, part.ref, false) : { type: 'text', value: part.text },
        );
      }
      next.push(child);
      continue;
    }

    if (child.type !== 'text' || !child.value) {
      if (child.type === 'element') {
        if (INLINE_TAGS.has(child.tagName ?? '')) {
          linkifyNode(child, index, chain);
        } else {
          linkifyNode(child, index);
          chain.path = null;
        }
      }
      next.push(child);
      continue;
    }

    const parts = splitFileRefs(child.value, index, false, chain);
    if (parts.every((part) => part.ref === null)) {
      next.push(child);
      continue;
    }
    for (const part of parts) {
      if (part.ref) {
        next.push(makeLinkNode(part.text, part.ref, false));
      } else {
        next.push({ type: 'text', value: part.text });
      }
    }
  }
  node.children = next;
}

function rewriteFileHrefs(node: HastNode, index: FileRefIndex) {
  if (node.type === 'element' && node.tagName === 'a' && typeof node.properties?.href === 'string') {
    const ref = parseFileRefHref(node.properties.href, index);
    if (ref) {
      node.properties = { ...node.properties, href: fileRefHref(ref, false) };
    }
  }
  for (const child of node.children ?? []) {
    rewriteFileHrefs(child, index);
  }
}

/**
 * rehype plugin, to run before rehype-sanitize: rewrites link hrefs that resolve to repository files into internal
 * links. Sanitize removes `file://` hrefs and bare `name.go:30` ones (it reads `name.go:` as a protocol).
 */
export function rehypeFileRefHrefs(index: FileRefIndex) {
  return () => (tree: HastNode) => {
    rewriteFileHrefs(tree, index);
  };
}

/** rehype plugin: turns validated repository file/line references in prose and inline code into internal links. */
export function rehypeFileRefs(index: FileRefIndex) {
  return () => (tree: HastNode) => {
    linkifyNode(tree, index);
  };
}
