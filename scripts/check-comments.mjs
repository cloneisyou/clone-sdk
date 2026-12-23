import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const directive = /^(?:\/\/\/\s*<reference\s+[^>]+\/>|\/\/\s*@ts-(?:check|nocheck|ignore|expect-error)(?:\s.*)?|\/\*\s*[#@]__PURE__\s*\*\/)$/;

const license = /^\/[/*]+!?\s*(?:Copyright\s+(?:\(c\)|©|\d{4})|SPDX-License-Identifier:\s*\S+|@license\b)/i;

export function commentLines(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  const lines = new Set();
  function visit(node) {
    if (ts.isJSDoc(node) || ts.isJsxText(node)) return;
    if (!ts.isToken(node)) {
      node.getChildren(file).forEach(visit);
      return;
    }
    const start = node.getStart(file);
    if (node.pos === start) return;
    const report = (pos, end) => {
      if (end > start) return;
      if (directive.test(text.slice(pos, end))) return;
      if (pos === 0 && license.test(text.slice(pos, end))) return;
      lines.add(file.getLineAndCharacterOfPosition(pos).line + 1);
    };
    ts.forEachLeadingCommentRange(text, node.pos, report);
    ts.forEachTrailingCommentRange(text, node.pos, report);
  }
  visit(file);
  return [...lines];
}

function check(path, text, offset = 0) {
  for (const line of commentLines(path, text)) {
    console.error(path + ':' + (line + offset) + ': remove the comment or document the contract in docs/');
    process.exitCode = 1;
  }
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const path of process.argv.slice(2)) {
    if (path === '--inline') {
      for (const [source, offset, text] of JSON.parse(readFileSync(0, 'utf8'))) check(source, text, offset);
    } else {
      check(path, readFileSync(path, 'utf8'));
    }
  }
}
