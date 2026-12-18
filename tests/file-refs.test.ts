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
  splitFileRefs,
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

describe('splitFileRefs', () => {
  it('links repo-relative paths with line ranges, single lines, columns and #L fragments', () => {
    expect(splitFileRefs('See lib/parser/types.go:30-45 for details.', index)).toEqual([
      { text: 'See ', ref: null },
      { text: 'lib/parser/types.go:30-45', ref: { path: 'lib/parser/types.go', line: 30, endLine: 45 } },
      { text: ' for details.', ref: null },
    ]);

    expect(splitFileRefs('Check lib/parser/types.go:30–45 and lib/parser/ast.go:12:4.', index)).toEqual([
      { text: 'Check ', ref: null },
      { text: 'lib/parser/types.go:30–45', ref: { path: 'lib/parser/types.go', line: 30, endLine: 45 } },
      { text: ' and ', ref: null },
      { text: 'lib/parser/ast.go:12:4', ref: { path: 'lib/parser/ast.go', line: 12 } },
      { text: '.', ref: null },
    ]);

    expect(splitFileRefs('Look at lib/parser/types.go#L30-L45 and lib/parser/types.go#L10.', index)).toEqual([
      { text: 'Look at ', ref: null },
      { text: 'lib/parser/types.go#L30-L45', ref: { path: 'lib/parser/types.go', line: 30, endLine: 45 } },
      { text: ' and ', ref: null },
      { text: 'lib/parser/types.go#L10', ref: { path: 'lib/parser/types.go', line: 10 } },
      { text: '.', ref: null },
    ]);

    expect(splitFileRefs('Ranges: types.go:30:12-45:20, types.go:30-30, types.go:45-30, types.go:0.', index)).toEqual([
      { text: 'Ranges: ', ref: null },
      { text: 'types.go:30:12-45:20', ref: { path: 'lib/parser/types.go', line: 30, endLine: 45 } },
      { text: ', ', ref: null },
      { text: 'types.go:30-30', ref: { path: 'lib/parser/types.go', line: 30 } },
      { text: ', ', ref: null },
      { text: 'types.go:45-30', ref: { path: 'lib/parser/types.go', line: 45 } },
      { text: ', types.go:0.', ref: null },
    ]);
  });

  it('links bare paths without line numbers to the top of the file', () => {
    expect(splitFileRefs('Edit lib/parser/types.go first.', index)).toEqual([
      { text: 'Edit ', ref: null },
      { text: 'lib/parser/types.go', ref: { path: 'lib/parser/types.go' } },
      { text: ' first.', ref: null },
    ]);
  });

  it('resolves suffix and ambiguous basenames to the first match (preferring diff files)', () => {
    expect(splitFileRefs('parser/types.go:15 and entrypoint.go:7 and entrypoint.go', index)).toEqual([
      { text: 'parser/types.go:15', ref: { path: 'lib/parser/types.go', line: 15 } },
      { text: ' and ', ref: null },
      { text: 'entrypoint.go:7', ref: { path: 'cmd/api/entrypoint.go', line: 7 } },
      { text: ' and ', ref: null },
      { text: 'entrypoint.go', ref: { path: 'cmd/api/entrypoint.go' } },
    ]);

    const treeOnly = buildFileRefIndex(REPO, [], ['pkg/a/entrypoint.go', 'pkg/b/entrypoint.go'])!;
    expect(splitFileRefs('See entrypoint.go:9', treeOnly)).toEqual([
      { text: 'See ', ref: null },
      { text: 'entrypoint.go:9', ref: { path: 'pkg/a/entrypoint.go', line: 9 } },
    ]);
  });

  it('strips ./, git a/b/ prefixes and repo-root absolute paths', () => {
    expect(splitFileRefs('./lib/parser/types.go:3 a/lib/parser/ast.go:4 /Users/dev/project/lib/parser/types.go:5', index)).toEqual([
      { text: './lib/parser/types.go:3', ref: { path: 'lib/parser/types.go', line: 3 } },
      { text: ' ', ref: null },
      { text: 'a/lib/parser/ast.go:4', ref: { path: 'lib/parser/ast.go', line: 4 } },
      { text: ' ', ref: null },
      { text: '/Users/dev/project/lib/parser/types.go:5', ref: { path: 'lib/parser/types.go', line: 5 } },
    ]);
  });

  it('handles surrounding brackets, quotes, punctuation and framework route brackets', () => {
    expect(splitFileRefs('(lib/parser/types.go:30-45): see [src/app/users/[id]/page.tsx:10] and (src/app/(auth)/login/page.tsx:12).', index)).toEqual([
      { text: '(', ref: null },
      { text: 'lib/parser/types.go:30-45', ref: { path: 'lib/parser/types.go', line: 30, endLine: 45 } },
      { text: '): see [', ref: null },
      { text: 'src/app/users/[id]/page.tsx:10', ref: { path: 'src/app/users/[id]/page.tsx', line: 10 } },
      { text: '] and (', ref: null },
      { text: 'src/app/(auth)/login/page.tsx:12', ref: { path: 'src/app/(auth)/login/page.tsx', line: 12 } },
      { text: ').', ref: null },
    ]);
  });

  it('avoids false positives on URLs, unrelated paths, timestamps, and extensionless words in prose', () => {
    const text = 'Check LICENSE and test at 12:30-45 or https://example.com/lib/parser/types.go:30 or /etc/hosts or wrong/types.go:10.';
    expect(splitFileRefs(text, index)).toEqual([{ text, ref: null }]);
  });

  it('links bare :N references that follow a file reference to that file, until another word ends the chain', () => {
    const path = 'lib/parser/types.go';
    expect(splitFileRefs('See types.go:152, :192, :186-190; and (:200), then :300.', index)).toEqual([
      { text: 'See ', ref: null },
      { text: 'types.go:152', ref: { path, line: 152 } },
      { text: ', ', ref: null },
      { text: ':192', ref: { path, line: 192 } },
      { text: ', ', ref: null },
      { text: ':186-190', ref: { path, line: 186, endLine: 190 } },
      { text: '; and (', ref: null },
      { text: ':200', ref: { path, line: 200 } },
      { text: '), then :300.', ref: null },
    ]);
    expect(splitFileRefs('Lines :192 and :193, :0.', index)).toEqual([{ text: 'Lines :192 and :193, :0.', ref: null }]);
  });

  it('links extensionless files when given a path or line number', () => {
    expect(splitFileRefs('See Makefile:12 and scripts/test.', index)).toEqual([
      { text: 'See ', ref: null },
      { text: 'Makefile:12', ref: { path: 'Makefile', line: 12 } },
      { text: ' and ', ref: null },
      { text: 'scripts/test', ref: { path: 'scripts/test' } },
      { text: '.', ref: null },
    ]);
  });
});

describe('parseWholeFileRef', () => {
  it('handles spaces and root extensionless filenames in inline code', () => {
    expect(parseWholeFileRef('src/my file.ts:12-20', index)).toEqual({ path: 'src/my file.ts', line: 12, endLine: 20 });
    expect(parseWholeFileRef('Makefile', index)).toEqual({ path: 'Makefile' });
    expect(parseWholeFileRef('test', index)).toBeNull();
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

  it('transforms inline code and prose while skipping pre, a and mention spans', () => {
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
          children: [{ type: 'text', value: 'lib/parser/types.go:30-45' }],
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
    expect(p.children![3]).toEqual({
      type: 'element',
      tagName: 'a',
      properties: { href: fileRefHref({ path: 'cmd/api/entrypoint.go', line: 10 }, false) },
      children: [{ type: 'text', value: 'entrypoint.go:10' }],
    });
    // pre and a remain untouched
    expect(tree.children![1].children![0].tagName).toBe('code');
    expect(tree.children![2].children![0]).toEqual({ type: 'text', value: 'lib/parser/types.go:30-45' });
  });

  it('links multiple refs inside one inline code span and href-less anchors', () => {
    const tree: TestHastNode = {
      type: 'root',
      children: [
        {
          type: 'element',
          tagName: 'p',
          properties: {},
          children: [
            { type: 'element', tagName: 'code', properties: {}, children: [{ type: 'text', value: 'lib/parser/types.go:30-45, lib/parser/ast.go:12' }] },
            { type: 'element', tagName: 'a', properties: {}, children: [{ type: 'text', value: 'types.go:30-45' }] },
          ],
        },
      ],
    };

    rehypeFileRefs(index)()(tree);

    const p = tree.children![0];
    const code = p.children![0];
    expect(code.tagName).toBe('code');
    expect(code.children).toEqual([
      {
        type: 'element',
        tagName: 'a',
        properties: { href: fileRefHref({ path: 'lib/parser/types.go', line: 30, endLine: 45 }, false) },
        children: [{ type: 'text', value: 'lib/parser/types.go:30-45' }],
      },
      { type: 'text', value: ', ' },
      {
        type: 'element',
        tagName: 'a',
        properties: { href: fileRefHref({ path: 'lib/parser/ast.go', line: 12 }, false) },
        children: [{ type: 'text', value: 'lib/parser/ast.go:12' }],
      },
    ]);
    expect(p.children![1].properties).toEqual({
      href: fileRefHref({ path: 'lib/parser/types.go', line: 30, endLine: 45 }, false),
    });
  });

  it('carries a :N chain across inline code and emphasis, but not into the next paragraph', () => {
    const code = (value: string): TestHastNode => ({ type: 'element', tagName: 'code', properties: {}, children: [{ type: 'text', value }] });
    const tree: TestHastNode = {
      type: 'root',
      children: [
        {
          type: 'element',
          tagName: 'p',
          properties: {},
          children: [
            code('types.go:152'),
            { type: 'text', value: ', ' },
            code(':192'),
            { type: 'text', value: ', ' },
            { type: 'element', tagName: 'strong', properties: {}, children: [{ type: 'text', value: ':186' }] },
            { type: 'text', value: '.' },
          ],
        },
        { type: 'element', tagName: 'p', properties: {}, children: [{ type: 'text', value: ':200' }] },
      ],
    };

    rehypeFileRefs(index)()(tree);

    const link = (value: string, line: number, isCode: boolean): TestHastNode => ({
      type: 'element',
      tagName: 'a',
      properties: { href: fileRefHref({ path: 'lib/parser/types.go', line }, isCode) },
      children: [{ type: 'text', value }],
    });
    const [first, second] = tree.children!;
    expect(first.children![0]).toEqual(link('types.go:152', 152, true));
    expect(first.children![2]).toEqual(link(':192', 192, true));
    expect(first.children![4].children).toEqual([link(':186', 186, false)]);
    expect(second.children).toEqual([{ type: 'text', value: ':200' }]);
  });
});
