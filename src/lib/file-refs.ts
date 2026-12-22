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
  hasLine: boolean,
): string | null {
  if (!candidate || candidate.includes('..') && /(^|\/)\.\.(\/|$)/.test(candidate)) {
    return null;
  }

  const hasSlash = candidate.includes('/');
  const hasDot = candidate.includes('.');

  if (index.exact.has(candidate)) {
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

function resolveCandidate(raw: string, index: FileRefIndex): FileRef | null {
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

  let resolved = lookupCandidate(normalized, index, hasLine);
  if (!resolved && (normalized.startsWith('a/') || normalized.startsWith('b/'))) {
    resolved = lookupCandidate(normalized.slice(2), index, hasLine);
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
  return resolveCandidate(trimmed, index);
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
  return resolveCandidate(`${beforeHash}${fragment}`, index);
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

function linkifyCode(node: HastNode, index: FileRefIndex) {
  if (!node.children || node.tagName === 'pre' || node.tagName === 'a') {
    return;
  }
  node.children = node.children.map((child) => {
    const text = child.tagName === 'code' ? inlineCodeText(child) : null;
    const ref = text ? parseWholeFileRef(text, index) : null;
    if (text && ref) {
      return {
        type: 'element',
        tagName: 'a',
        properties: { href: fileRefHref(ref, true) },
        children: [{ type: 'text', value: text }],
      };
    }
    linkifyCode(child, index);
    return child;
  });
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

/** rehype plugin: turns inline code holding just a repository file, line or range into an internal link; the prompts ask for that form. */
export function rehypeFileRefs(index: FileRefIndex) {
  return () => (tree: HastNode) => {
    linkifyCode(tree, index);
  };
}
