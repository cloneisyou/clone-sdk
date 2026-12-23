import ast
import io
import json
import re
import subprocess
import sys
import tokenize
from html.parser import HTMLParser
from pathlib import Path


def python_lines(text):
    tree = ast.parse(text)
    first_code = tree.body[0].lineno if tree.body else len(text.splitlines()) + 1
    for token in tokenize.generate_tokens(io.StringIO(text).readline):
        if token.type != tokenize.COMMENT:
            continue
        if token.start == (1, 0) and token.string.startswith("#!"):
            continue
        if token.start[0] < first_code:
            if re.match(r"#\s*(?:SPDX-License-Identifier:\s*\S+|Copyright\s+(?:\(c\)|©|\d{4}))", token.string, re.I):
                continue
            if token.start[0] <= 2 and re.fullmatch(
                r"#\s*(?:-\*-\s*)?coding[:=]\s*[\w.-]+(?:\s*-\*-)?\s*", token.string
            ):
                continue
        if re.fullmatch(r"#\s*type:\s*ignore(?:\[[\w,\s-]+\])?\s*", token.string):
            continue
        yield token.start[0]
    for node in ast.walk(tree):
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
            yield node.lineno


CSS_TOKEN = re.compile(r'''(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|/\*.*?(?:\*/|\Z))''', re.S)


def css_lines(text):
    for token in CSS_TOKEN.finditer(text):
        if token.start() == 0 and re.match(
            r"/\*+!?\s*(?:SPDX-License-Identifier:\s*\S+|Copyright\s+(?:\(c\)|©|\d{4})|@license\b)", token[0], re.I
        ):
            continue
        if token[0].startswith("/*"):
            yield text.count("\n", 0, token.start()) + 1


class Markup(HTMLParser):
    def __init__(self):
        super().__init__()
        self.lines = []
        self.scripts = []
        self.embedded = None

    def handle_starttag(self, tag, attrs):
        if tag == "style":
            self.embedded = "style"
        elif tag == "script":
            kind = (dict(attrs).get("type") or "").lower()
            if kind in ("", "module", "text/javascript", "application/javascript"):
                self.embedded = "script"

    def handle_endtag(self, tag):
        if tag == self.embedded:
            self.embedded = None

    def handle_data(self, data):
        if self.embedded == "script" and data.strip():
            self.scripts.append((self.getpos()[0] - 1, data))
        elif self.embedded == "style":
            self.lines.extend(self.getpos()[0] + line - 1 for line in css_lines(data))

    def handle_comment(self, data):
        self.lines.append(self.getpos()[0])


CONFIG_TOKEN = re.compile(r"""'(?:''|[^'])*'|"(?:\\.|[^"\\])*"|(?<!\S)#[^\n]*""")
PIN = re.compile(r"@[a-f0-9]{40}\s+$")
TAG = re.compile(r"#\s*v?\d+(?:\.\d+){0,3}\s*$")


def config_lines(path):
    workflow = path.suffix in {".yaml", ".yml"}
    for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if path.name == ".gitignore":
            if line.startswith("#"):
                yield n
            continue
        if workflow and line.lstrip().startswith("//"):
            yield n
            continue
        for token in CONFIG_TOKEN.finditer(line):
            if not token[0].startswith("#"):
                continue
            if workflow and PIN.search(line[:token.start()]) and TAG.fullmatch(token[0]):
                continue
            yield n


def check(paths):
    scripts, inline = [], []
    failed = False
    for path in paths:
        if path in {"src/generated/api-types.ts", "pnpm-lock.yaml"}:
            continue
        if re.search(r"\.[cm]?[jt]sx?$", path):
            scripts.append(path)
            continue
        if path.endswith((".py", ".pyi")):
            lines = python_lines(Path(path).read_text(encoding="utf-8"))
        elif path.endswith(".css"):
            text = Path(path).read_text(encoding="utf-8")
            lines = css_lines(text)
        elif Path(path).name in {".gitignore", ".npmrc"} or path.endswith((".yaml", ".yml", ".toml")):
            lines = config_lines(Path(path))
        elif path.endswith(".html"):
            parser = Markup()
            parser.feed(Path(path).read_text(encoding="utf-8"))
            parser.close()
            inline.extend((path, offset, data) for offset, data in parser.scripts)
            lines = parser.lines
        else:
            continue
        for line in lines:
            print(f"{path}:{line}: remove the comment or document the contract in docs/", file=sys.stderr)
            failed = True
    if scripts or inline:
        args = ["node", "scripts/check-comments.mjs", *scripts]
        if inline:
            args.append("--inline")
        result = subprocess.run(args, input=json.dumps(inline) if inline else None, text=True, check=False)
        failed = failed or result.returncode != 0
    return int(failed)


if __name__ == "__main__":
    paths = sys.argv[1:]
    if not paths:
        files = subprocess.check_output(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"])
        paths = sorted({p for p in files.decode().split("\0") if p and Path(p).is_file() and not Path(p).is_symlink()})
    sys.exit(check(paths))
