import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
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

function lint(files) {
  const dir = mkdtempSync(join(tmpdir(), 'comment-lint-'));
  try {
    const paths = Object.entries(files).map(([name, text]) => {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
      return join(dir, name);
    });
    const { stderr } = spawnSync('python3', ['scripts/check-comments.py', ...paths], { encoding: 'utf8' });
    const found = {};
    for (const [, path, line] of stderr.matchAll(/^(.+?):(\d+): /gm)) (found[relative(dir, path)] ??= []).push(+line);
    return Object.fromEntries(Object.entries(found).map(([name, lines]) => [name, lines.sort((a, b) => a - b)]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('reads heredocs and strings in the language of the program that reads them', () => {
  const script = [
    "python3 - <<'PY'", "print('# data')", '    # note', 'PY', 'cat > unit <<UNIT', 'ExecStart=$BIN', '# note', 'UNIT',
    "sh -euc '", '  # note', '  echo "# data"', "'", 'echo "$(', '  # note', '  date)"',
    "printf '%s\\n' '#literal' \"#!/bin/sh\"", 'cat >> "$GITHUB_STEP_SUMMARY" <<\'EOF\'', '# Release summary', 'EOF',
    "gh pr comment 1 --body-file - <<'EOF'", '# Heading', 'EOF', "cat <<'PY' | python3 -", '"""Docstring."""', 'PY',
    "ssh deploy@host <<'EOF'", '# drain first', 'EOF', "x='", "# data in a variable'", "jq -n '", "# data for jq'", '',
  ];
  assert.deepEqual(lint({ 'run.sh': script.join('\n') }), { 'run.sh': [3, 7, 10, 14, 24, 27] });
});

test('reads workflow and compose blocks by their shell and treats other blocks as data', () => {
  const workflow = [
    'on: push', 'jobs:', '  a:', '    runs-on: ubuntu-latest', '    defaults:', '      run:', '        shell: python',
    '    steps:', '      - run: |', '          """Docstring."""', '      - shell: bash', '        run: |',
    "          echo '# data'", '          cat >> "$GITHUB_OUTPUT" <<EOF', '          body<<BODY', '          # Heading',
    '          BODY', '          EOF', "          python3 -c '", "          # note'",
    `      - uses: actions/github-script@${'a'.repeat(40)} # v7`, '        with:', '          script: |',
    '            const body = `', '            # Deploy report', '            `', '            /* note */',
    '          body: |', '            # Heading', '',
  ];
  const compose = 'services:\n  app:\n    command: |\n      # note\n';
  assert.deepEqual(lint({ 'ci.yml': workflow.join('\n'), 'compose.yaml': compose, 'prompts.yaml': compose }),
    { 'ci.yml': [10, 20, 27], 'compose.yaml': [4] });
});

test('reads block-comment idioms and arithmetic, and reads an unterminated heredoc as shell', () => {
  const script = [
    '(( n = 1 << 2 ))', 'echo ok # note', ": <<'NOTE'", 'Drain the host first.', 'NOTE', ': "${FOO:=bar}"',
    ': "${A:=${B:-x}}"', ': "$((count++))"', ': "$(mkdir -p out)"', ": '", 'Drain it.', "'", 'true <<EOF', 'Prose.',
    'EOF', 'cat <<EOF', 'echo ok # note', '',
  ];
  assert.deepEqual(lint({ 'run.sh': script.join('\n') }), { 'run.sh': [2, 4, 11, 14, 17] });
});

test('reads YAML quotes only at the start of a value and skips every block scalar', () => {
  const yaml = [
    "name: Don't stop # note", 'args:', '  - |', '    # data', 'x: &a |', '  # data', 'msg: "first',
    '  # still a string"', "other: 'first", "  # still a string'", 'y: *a # note', '',
  ];
  assert.deepEqual(lint({ 'a.yaml': yaml.join('\n') }), { 'a.yaml': [1, 11] });
});
