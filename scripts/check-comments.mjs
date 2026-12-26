import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const script = (directive) => String.raw`\/\/\s*(?:${directive})\s*|\/\*+[\s*]*(?:${directive})[\s*]*\*\/`;
const directives = [
  String.raw`\/\/\/\s*<reference(?:\s+(?:path|types|lib|no-default-lib|resolution-mode|preserve)=`
    + String.raw`(?:'[^']*'|"[^"]*"))+\s*\/>\s*`,
  script(String.raw`@ts-(?:check|nocheck|ignore|expect-error)|@jsx(?:ImportSource|Runtime|Frag)?\s+[\w.@/$-]+`),
  script(String.raw`[@#]__PURE__|@vite-ignore|@vitest-environment\s+[\w-]+`),
  String.raw`\/\/[#@]\s*sourceMappingURL=\S+\s*|\/\*[#@]\s*sourceMappingURL=\S+\s*\*\/`,
];
const jsdocType = String.raw`\/\*\*[\s*]*@type\s*\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}[\s*]*\*\/`;

const license = new RegExp(String.raw`copyright\s+(?:\(c\)|©|(?:19|20)\d\d)|^[\s/#;*!<>-]*(?:©|\(c\))\s*(?:19|20)\d\d`
  + String.raw`|SPDX-License-Identifier:\s*\S|@license\b`, 'i');

export function commentLines(path, text) {
  const kind = /\.jsonc?$/.test(path) ? ts.ScriptKind.JSON : undefined;
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, kind);
  const allowed = [...directives, ...(/\.[cm]?js$/.test(path) ? [jsdocType] : [])];
  const directive = new RegExp(`^(?:${allowed.join('|')})$`);
  const prologue = (statement) => ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression);
  const code = file.statements.find((statement) => !prologue(statement))?.getStart(file) ?? text.length;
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
      if (end <= code && license.test(text.slice(pos, end))) return;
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
