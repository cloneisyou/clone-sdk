import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { commentLines } from '../../scripts/check-comments.mjs';

test('checks comments in trivia, including the end of a file and JSX expressions', () => {
  assert.deepEqual(commentLines('api.ts', '/** contract */\nexport const x = /* why */ 1; // end\n// next'), [1, 2, 3]);
  assert.deepEqual(commentLines('view.tsx', 'const x = <p>{/* hidden */}</p>'), [1]);
  assert.deepEqual(commentLines('tool.mjs', '// only a comment'), [1]);
});

test('keeps literal text, regular expressions and JSX content', () => {
  const text = 'const url = "https://test"; const re = /[/*]/; const t = `/* text */`;';
  assert.deepEqual(commentLines('example.ts', text), []);
  assert.deepEqual(commentLines('api.d.ts', '/// <reference types="node" />\nexport {};'), []);
  assert.deepEqual(commentLines('test.ts', '// @ts-expect-error\nconst n: number = null;'), []);
  assert.deepEqual(commentLines('api.ts', '// @ts-ignored\nexport {};'), [1]);
  assert.deepEqual(commentLines('view.tsx', 'const x = <p>// visible</p>'), []);
});

test('distinguishes license headers from ordinary prose', () => {
  assert.deepEqual(commentLines('api.ts', '/*! SPDX-License-Identifier: MIT */\nexport {};'), []);
  assert.deepEqual(commentLines('api.ts', '// Copyright is explained below\nexport {};'), [1]);
  assert.deepEqual(commentLines('api.ts', 'export {};\n// Copyright 2026 Example'), [2]);
});

test('checks Python, workflow and embedded web comments without flagging literal text', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'comment-lint-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const py = join(dir, 'api.py');
  const html = join(dir, 'demo.html');
  const workflow = join(dir, 'ci.yml');
  const lint = () => spawnSync('python3', ['scripts/check-comments.py', py, html, workflow], { encoding: 'utf8' });
  writeFileSync(py, 'def api():\n    """Contract."""\n    return 1  # note\n# coding: utf-8\n');
  writeFileSync(html, '<!-- note -->\n<script type="module">\nconst n = 1; // note\n</script>\n<style>/* note */</style>');
  writeFileSync(workflow, 'run: |\n  # publication note\n  npm test\nenabled: true  # note\n');
  const result = lint();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ci\.yml:2:/);
  assert.match(result.stderr, /ci\.yml:4:/);
  writeFileSync(workflow, 'run: echo "# data"\nuses: org/action@' + 'a'.repeat(40) + ' # v4\n');
  assert.match(result.stderr, /api\.py:4:/);
  assert.match(result.stderr, /api\.py:2:/);
  assert.match(result.stderr, /api\.py:3:/);
  assert.match(result.stderr, /demo\.html:1:/);
  assert.match(result.stderr, /demo\.html:3:/);
  assert.match(result.stderr, /demo\.html:5:/);
  writeFileSync(py, '# Copyright is explained below\nvalue = 1\n');
  assert.match(lint().stderr, /api\.py:1:/);
  writeFileSync(py, '#!/usr/bin/env python3\n# coding: utf-8\n# SPDX-License-Identifier: MIT\nurl = "https://example.org/#anchor"\n');
  writeFileSync(html, '<style>/*! SPDX-License-Identifier: MIT */</style><script>const s = "<!-- text -->";</script>');
  assert.equal(lint().status, 0);
});
