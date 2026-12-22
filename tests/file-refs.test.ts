import { describe, expect, it } from 'vitest';
import {
  buildFileRefIndex,
  fileRefFromHref,
  fileRefHref,
  formatFileRef,
  parseFileRefHref,
  parseWholeFileRef,
  rehypeFileRefHrefs,
  rehypeFileRefs,
} from '../src/lib/file-refs';
import rehypeSanitize from 'rehype-sanitize';

const REPO = '/Users/dev/project';
const DIFF_PATHS = [
  'lib/parser/types.go',
  'cmd/api/entrypoint.go',
  'src/app/(auth)/login/page.tsx',
  'src/app/users/[id]/page.tsx',
];
const TREE_PATHS = [
  'Makefile',
  'LICENSE',
  '.gitignore',
  'scripts/test',
  'cmd/worker/entrypoint.go',
  'cmd/cli/entrypoint.go',
  'cmd/api/entrypoint.go',
  'lib/parser/types.go',
  'lib/parser/ast.go',
  'src/my file.ts',
  'src/app/(auth)/login/page.tsx',
  'src/app/users/[id]/page.tsx',
];

const index = buildFileRefIndex(REPO, DIFF_PATHS, TREE_PATHS)!;

describe('buildFileRefIndex', () => {
  it('returns null when no files are provided', () => {
    expect(buildFileRefIndex(REPO, [], [])).toBeNull();
  });

  it('orders diff paths before tree paths for basename lookups', () => {
    expect(index.byBasename.get('entrypoint.go')).toEqual([
      'cmd/api/entrypoint.go',
      'cmd/worker/entrypoint.go',
      'cmd/cli/entrypoint.go',
    ]);
  });
});

describe('parseWholeFileRef', () => {
  const types = 'lib/parser/types.go';

  it.each([
    ['lib/parser/types.go', { path: types }],
    ['lib/parser/types.go:30', { path: types, line: 30 }],
    ['lib/parser/types.go:30-45', { path: types, line: 30, endLine: 45 }],
    ['lib/parser/types.go:30–45', { path: types, line: 30, endLine: 45 }],
    ['lib/parser/types.go:30:12-45:20', { path: types, line: 30, endLine: 45 }],
    ['lib/parser/types.go#L30-L45', { path: types, line: 30, endLine: 45 }],
    ['lib/parser/types.go:30-30', { path: types, line: 30 }],
    ['lib/parser/types.go:45-30', { path: types, line: 45 }],
    ['./lib/parser/types.go:3', { path: types, line: 3 }],
    ['a/lib/parser/types.go:4', { path: types, line: 4 }],
    ['/Users/dev/project/lib/parser/types.go:5', { path: types, line: 5 }],
    ['parser/types.go:15', { path: types, line: 15 }],
    ['src/app/users/[id]/page.tsx:10', { path: 'src/app/users/[id]/page.tsx', line: 10 }],
    ['src/my file.ts:12-20', { path: 'src/my file.ts', line: 12, endLine: 20 }],
    ['Makefile', { path: 'Makefile' }],
  ])('resolves %s', (text, ref) => {
    expect(parseWholeFileRef(text, index)).toEqual(ref);
  });

  it.each(['test', ':42', 'types.go:0', '12:30-45', '/etc/hosts', '../types.go', 'wrong/types.go:10', 'https://example.com/lib/parser/types.go:30'])(
    'ignores %s',
    (text) => {
      expect(parseWholeFileRef(text, index)).toBeNull();
    },
  );

  it('resolves an ambiguous basename to the first match, preferring diff files', () => {
    expect(parseWholeFileRef('entrypoint.go:7', index)).toEqual({ path: 'cmd/api/entrypoint.go', line: 7 });
  });
});

describe('href round-trip and author-written links', () => {
  it('round-trips internal file-ref hrefs', () => {
    const ref = { path: 'src/my file.ts', line: 30, endLine: 45 };
    expect(fileRefFromHref(fileRefHref(ref, true))).toEqual({ ref, code: true });
    expect(fileRefFromHref(fileRefHref({ path: 'lib/parser/types.go' }, false))).toEqual({
      ref: { path: 'lib/parser/types.go' },
      code: false,
    });
    expect(fileRefFromHref('https://example.com')).toBeNull();
  });

  it('resolves relative and file:// markdown link hrefs', () => {
    expect(parseFileRefHref('lib/parser/types.go#L30-L45', index)).toEqual({
      path: 'lib/parser/types.go',
      line: 30,
      endLine: 45,
    });
    expect(parseFileRefHref('file:///Users/dev/project/src/my%20file.ts#L8', index)).toEqual({
      path: 'src/my file.ts',
      line: 8,
    });
    expect(parseFileRefHref('https://github.com/org/repo/blob/main/lib/parser/types.go#L30', index)).toBeNull();
  });

  it('rewrites file:// and name:line hrefs before sanitize so they survive it', () => {
    const link = (href: string) => ({
      type: 'element',
      tagName: 'a',
      properties: { href },
      children: [{ type: 'text', value: 'here' }],
    });
    const build = () => ({
      type: 'root',
      children: [
        link('file:///Users/dev/project/src/my%20file.ts#L8'),
        link('types.go:30'),
        link('https://example.com/types.go'),
        link('file:///etc/passwd'),
      ],
    });
    const hrefs = (tree: { children: Array<{ properties?: { href?: unknown } }> }) =>
      tree.children.map((node) => node.properties?.href);
    const sanitize = (tree: unknown) => rehypeSanitize()(tree as Parameters<ReturnType<typeof rehypeSanitize>>[0]);

    // Without the rewrite, sanitize drops both file hrefs.
    expect(hrefs(sanitize(build()) as never)).toEqual([undefined, undefined, 'https://example.com/types.go', undefined]);

    const tree = build();
    rehypeFileRefHrefs(index)()(tree);
    expect(hrefs(sanitize(tree) as never)).toEqual([
      fileRefHref({ path: 'src/my file.ts', line: 8 }),
      fileRefHref({ path: 'lib/parser/types.go', line: 30 }),
      'https://example.com/types.go',
      undefined,
    ]);
  });

  it('formats refs cleanly', () => {
    expect(formatFileRef({ path: 'lib/parser/types.go' })).toBe('lib/parser/types.go');
    expect(formatFileRef({ path: 'lib/parser/types.go', line: 30 })).toBe('lib/parser/types.go:30');
    expect(formatFileRef({ path: 'lib/parser/types.go', line: 30, endLine: 45 })).toBe('lib/parser/types.go:30-45');
  });
});

describe('rehypeFileRefs', () => {
  interface TestHastNode {
    type: string;
    tagName?: string;
    value?: string;
    properties?: Record<string, unknown>;
    children?: TestHastNode[];
  }

  it('links inline code, leaving prose, pre and a alone', () => {
    const tree: TestHastNode = {
      type: 'root',
      children: [
        {
          type: 'element',
          tagName: 'p',
          properties: {},
          children: [
            { type: 'text', value: 'See ' },
            { type: 'element', tagName: 'code', properties: {}, children: [{ type: 'text', value: 'lib/parser/types.go:30-45' }] },
            { type: 'text', value: ' and entrypoint.go:10' },
          ],
        },
        {
          type: 'element',
          tagName: 'pre',
          properties: {},
          children: [
            { type: 'element', tagName: 'code', properties: {}, children: [{ type: 'text', value: 'lib/parser/types.go:30-45' }] },
          ],
        },
        {
          type: 'element',
          tagName: 'a',
          properties: { href: 'https://example.com' },
          children: [
            { type: 'element', tagName: 'code', properties: {}, children: [{ type: 'text', value: 'lib/parser/types.go:30-45' }] },
          ],
        },
      ],
    };

    rehypeFileRefs(index)()(tree);

    const p = tree.children![0];
    expect(p.children![1]).toEqual({
      type: 'element',
      tagName: 'a',
      properties: { href: fileRefHref({ path: 'lib/parser/types.go', line: 30, endLine: 45 }, true) },
      children: [{ type: 'text', value: 'lib/parser/types.go:30-45' }],
    });
    expect(p.children![2]).toEqual({ type: 'text', value: ' and entrypoint.go:10' });
    // pre and a remain untouched
    expect(tree.children![1].children![0].tagName).toBe('code');
    expect(tree.children![2].children![0].tagName).toBe('code');
  });
});
