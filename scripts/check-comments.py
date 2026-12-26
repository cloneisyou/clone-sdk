import ast
import io
import json
import re
import subprocess
import sys
import tokenize
from html.parser import HTMLParser
from pathlib import Path, PurePath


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
    for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if path.name == ".gitignore":
            if line.startswith("#"):
                yield n
            continue
        for token in CONFIG_TOKEN.finditer(line):
            if not token[0].startswith("#"):
                continue
            yield n


LANGUAGES = {suffix: kind for kind, suffixes in {
    "bash": ".sh .bash .zsh", "yaml": ".yaml .yml", "python": ".py .pyi", "css": ".css",
    "javascript": ".js .jsx .mjs .cjs", "typescript": ".ts .tsx .mts .cts",
}.items() for suffix in suffixes.split()}
INTERPRETERS = {
    "bash": r"(?:ba|z|da|k)?sh", "python": r"python[\d.]*|pypy3?", "javascript": r"node|deno|bun", "ruby": r"ruby",
    "powershell": r"pwsh|powershell",
}
CODE_FLAGS = {"bash": r"-\w*c", "python": r"-\w*c", "javascript": r"-\w*[ep]|--(?:eval|print)", "ruby": r"-\w*e",
              "powershell": r"(?i)-c(?:ommand)?"}
OPTION_ARGUMENT = re.compile(r"-\w*o|[-+]O|\+o|-[WXr]|--(?:require|import)|(?i:-ExecutionPolicy|-WorkingDirectory)")
SSH_ARGUMENT = re.compile(r"-[BbcDEeFIiJLlmOoPpQRSWw]")
SINK = re.compile(r"GITHUB_(?:STEP_SUMMARY|OUTPUT|ENV|PATH)\b|^/dev/null$|\.(?:md|json|txt|csv|log)$")
STDIN = {"-", "-s", "--"}
LINE_RULE = re.compile(r"\s*(?:#(?:\s|$)|//\s)")
COMPOSE = re.compile(r"(?:docker-)?compose(?:\.[\w-]+)*\.ya?ml")
YAML_KEY = re.compile(r"( *)((?:- +)?)([\w./-]+|\"[^\"]*\"|'[^']*'):(?=\s|$)[ \t]*(.*)")
BLOCK = re.compile(r"(?:[&!]\S*\s+)*[|>][-+0-9]*(?:\s+#.*)?$")
ITEM = re.compile(r"( *)- +(.*)")
YAML_TOKEN = re.compile(r"(?:^[ \t]*|[:?-][ \t]+|[\[{,][ \t]*)(?:\"(?:\\.|[^\"\\])*\"|'(?:''|[^'])*')|(?<!\S)#[^\n]*",
                        re.M)
ARITHMETIC = re.compile(r"\(\((?:[^()]|\([^()]*\))*\)\)")
HEREDOC = re.compile(r"<<(-?)[ \t]*(?:'([^'\n]*)'|\"([^\"\n]*)\"|\\?([^\s;&|()<>]+))")
REDIRECT = re.compile(r"<<<|(?:\d+|&)?(?:>>|>\||>&|<&|<>|>|<)(?![(<])")
OPERATOR = re.compile(r"\|\||&&|\|&|;;&?|;&|[;&|()]")
EXPANSION = re.compile(r"\$'(?:\\.|[^'\\])*'?|\$\(\((?:[^()]|\([^()]*\))*\)\)|\$\{[^}]*\}")
ASSIGNMENT = re.compile(r"[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=")
STOP = set(" \t\r\n;&|()<>")


def line_of(text, offset):
    return text.count("\n", 0, offset) + 1


def shift(found, by):
    return [item + by if isinstance(item, int) else (item[0] + by, item[1]) for item in found]


def kind_of(name):
    return LANGUAGES.get(PurePath(name).suffix)


def interpreter(words):
    for word in words:
        name = word.strip("'\"").rsplit("/", 1)[-1]
        for kind, pattern in INTERPRETERS.items():
            if re.fullmatch(pattern, name):
                return kind
    return None


def line_rule(text, skip_first, nested=()):
    found, offset = [], 0
    for number, line in enumerate(text.split("\n"), 1):
        if (number > 1 or not skip_first) and LINE_RULE.match(line) and not any(a <= offset < b for a, b in nested):
            found.append(number)
        offset += len(line) + 1
    return found


def lookup(entries, group, path):
    for index, (_, key, value, _, member) in enumerate(entries):
        if member == group and key == path[0]:
            if len(path) == 1:
                return re.sub(r"\s+#.*", "", value).strip().strip("'\"")
            child = next((j for j, entry in enumerate(entries) if entry[3] == index), None)
            return None if child is None else lookup(entries, entries[child][4], path[1:])
    return None


def setting(entries, index, *paths):
    while index is not None:
        for value in (lookup(entries, entries[index][4], path) for path in paths):
            if value is not None:
                return value
        index = entries[index][3]
    return ""


def block_lines(entries, index, body):
    shell = setting(entries, index, ("shell",), ("defaults", "run", "shell"))
    kind = "bash" if not shell or "${{" in shell else interpreter(shell.split()) or "bash"
    if entries[index][1] == "script" and setting(entries, index, ("uses",)).startswith("actions/github-script@"):
        kind = "javascript"
    lines = re.sub(r"\$\{\{.*?\}\}", lambda match: "_" * len(match[0]), body).split("\n")
    indent = min((len(line) - len(line.lstrip()) for line in lines if line.strip()), default=0)
    return comment_lines(kind, "\n".join(line[indent:] for line in lines))


def yaml_lines(text, name):
    lines, entries, stack, blocks, found, row = text.split("\n"), [], [], [], [], 0
    keys = {"run", "script"} | ({"command", "entrypoint"} if COMPOSE.fullmatch(PurePath(name).name) else set())
    masked = list(lines)
    while row < len(lines):
        line, match, end = lines[row], YAML_KEY.match(lines[row]), row + 1
        item = None if match else ITEM.match(line)
        if match:
            column, last = len(match[1]) + len(match[2]), None
            while stack and entries[stack[-1]][0] >= column:
                last = stack.pop()
            same = last is not None and entries[last][0] == column and not match[2]
            entries.append((column, match[3].strip("'\""), match[4], stack[-1] if stack else None,
                            entries[last][4] if same else len(entries)))
            stack.append(len(entries) - 1)
        value, column = (match[4], entries[-1][0]) if match else (item[2], len(item[1])) if item else ("", 0)
        while BLOCK.match(value) and end < len(lines) \
                and (not lines[end].strip() or len(lines[end]) - len(lines[end].lstrip(" ")) > column):
            masked[end] = " " * len(lines[end])
            end += 1
        if match and BLOCK.match(match[4]) and entries[-1][1] in keys:
            blocks.append((len(entries) - 1, "\n".join(lines[row + 1:end]), row + 1))
        row = end
    joined = "\n".join(masked)
    for token in YAML_TOKEN.finditer(joined):
        before = joined[joined.rfind("\n", 0, token.start()) + 1:token.start()]
        if token[0].startswith("#") and not (PIN.search(before) and TAG.fullmatch(token[0])):
            found.append(line_of(joined, token.start()))
    for index, body, base in blocks:
        found += shift(block_lines(entries, index, body), base)
    return found


class Word:
    def __init__(self, text, start, parts):
        self.text, self.start, self.end, self.parts = text, start, start + len(text), parts


class Command:
    def __init__(self):
        self.words, self.assignments, self.redirects, self.next = [], [], [], None


class Shell:
    def __init__(self, text):
        self.text, self.pending, self.comments, self.strings, self.heredocs = text, [], [], [], []
        self.scan(0)

    def scan(self, i, close=None):
        text, command = self.text, Command()
        while i < len(text) and not (close and text.startswith(close, i)):
            heredoc, redirect, operator = HEREDOC.match(text, i), REDIRECT.match(text, i), OPERATOR.match(text, i)
            arithmetic = ARITHMETIC.match(text, i)
            if text[i] in " \t\r" or text.startswith("\\\n", i):
                i += 2 if text[i] == "\\" else 1
            elif text[i] == "\n":
                i, command = self.bodies(i + 1), Command()
            elif text[i] == "#":
                self.comments.append(i)
                i = re.compile(r"[^\n]*").match(text, i).end()
            elif arithmetic:
                i = arithmetic.end()
            elif heredoc:
                self.pending.append((next(g for g in heredoc.groups()[1:] if g is not None), heredoc[1], command))
                i = heredoc.end()
            elif redirect:
                i, word = self.word(re.compile(r"[ \t]*").match(text, redirect.end()).end(), close)
                command.redirects.append((redirect[0], word.text))
                self.strings += [(part, word, None) for part in word.parts]
            elif operator:
                following = Command()
                command.next = following if operator[0] in ("|", "|&") else None
                command, i = following, operator.end()
            else:
                i, word = self.word(i, close)
                declared = command.words and command.words[0].text in {"export", "local", "declare", "readonly"}
                listed = command.assignments if ASSIGNMENT.match(word.text) and (declared or not command.words) \
                    else command.words
                listed.append(word)
                self.strings += [(part, word, command) for part in word.parts]
        return i + 1

    def word(self, i, close):
        text, start, parts = self.text, i, []
        while i < len(text) and (text[i] not in STOP or text.startswith(("<(", ">("), i)) and text[i] != close:
            if text[i] in "'\"":
                i = self.quoted(i, parts)
            elif EXPANSION.match(text, i):
                i = EXPANSION.match(text, i).end()
            elif text.startswith(("$(", "<(", ">(", "`"), i):
                i = self.scan(i + 1, "`") if text[i] == "`" else self.scan(i + 2, ")")
            else:
                i += 2 if text[i] == "\\" else 1
        return i, Word(text[start:i], start, parts)

    def quoted(self, i, parts):
        text, start, nested = self.text, i, []
        i = (text.find("'", i + 1) + 1 or len(text)) if text[i] == "'" else i + 1
        while text[start] == '"' and i < len(text) and text[i] != '"':
            if text.startswith(("$(", "`"), i) and not text.startswith("$((", i):
                end = self.scan(i + 1, "`") if text[i] == "`" else self.scan(i + 2, ")")
                nested.append((i, end))
            else:
                end = EXPANSION.match(text, i).end() if EXPANSION.match(text, i) else i + (2 if text[i] == "\\" else 1)
            i = end
        i += text[start] == '"'
        parts.append((text[start], start, i, nested))
        return i

    def bodies(self, i):
        for delimiter, strip, command in self.pending:
            end = re.compile((r"^\t*" if strip else "^") + re.escape(delimiter) + "$", re.M).search(self.text, i)
            if end:
                self.heredocs.append((i, end.start(), command))
                i = end.end() + 1
        self.pending = []
        return i


def code_start(texts):
    for index, word in enumerate(texts):
        kind = interpreter([word])
        if kind:
            index += 1
            while index < len(texts) and texts[index][:1] in "-+" and texts[index] not in STDIN \
                    and not re.fullmatch(CODE_FLAGS[kind], texts[index]):
                index += 2 if OPTION_ARGUMENT.fullmatch(texts[index]) else 1
            return kind, index
    return None, 0


def target_kind(text):
    name = text.strip("'\"")
    return "data" if SINK.search(name) else kind_of(name)


def reader_kind(command):
    if command.words and command.words[0].text in (":", "true"):
        return "comment"
    while command is not None:
        texts = [word.text for word in command.words]
        kind, end = code_start(texts)
        if kind:
            return kind if end == len(texts) or texts[end] in STDIN else None
        names = [word.strip("'\"").rsplit("/", 1)[-1] for word in texts]
        name = next((word for word in names if word in {"cat", "tee", "ssh", "gh", "jq"}), "")
        rest = texts[names.index(name) + 1:] if name else []
        if name == "ssh":
            skip, hosts = False, 0
            for word in rest:
                hosts, skip = hosts + (not skip and word[:1] != "-"), bool(SSH_ARGUMENT.fullmatch(word))
            return "bash" if hosts == 1 else None
        if name == "tee":
            kinds = [target_kind(word) for word in rest if word[:1] != "-"]
            return next((kind for kind in kinds if kind != "data"), "data" if kinds else None)
        if name != "cat" or rest:
            return "data" if name in {"gh", "jq"} else None
        out = [target for operator, target in command.redirects if ">" in operator and operator[:1] in "1&>"]
        if out:
            return target_kind(out[-1])
        command = command.next
    return None


def string_kind(text, part, word, command):
    if command is None or len(word.parts) != 1 or part[2] != word.end:
        return None
    if word in command.assignments:
        return "data" if ASSIGNMENT.fullmatch(text[word.start:part[1]]) else None
    texts = [other.text for other in command.words[:command.words.index(word)]]
    body = re.sub(r"\\.", "", text[part[1] + 1:part[2] - 1])
    if texts[:1] == [":"] and body.strip() and not (part[0] == '"' and re.search(r"[$`]", body)):
        return "comment"
    kind, end = code_start(texts)
    if part[1] == word.start and kind and end == len(texts) - 1 and re.fullmatch(CODE_FLAGS[kind], texts[end]):
        return kind
    return "data" if part[1] == word.start and texts and texts[0].rsplit("/", 1)[-1] in {"gh", "jq"} else None


def prose(body):
    return [number for number, line in enumerate(body.split("\n"), 1) if line.strip()]


def bash_lines(text):
    shell = Shell(text)
    found = [line_of(text, start) for start in shell.comments if start or not text.startswith("#!")]
    for (quote, start, end, nested), word, command in shell.strings:
        kind, body = string_kind(text, (quote, start, end), word, command), text[start + 1:end - 1]
        if kind is None:
            found += shift(line_rule(text[start:end], True, [(a - start, b - start) for a, b in nested]),
                           line_of(text, start) - 1)
        elif kind == "comment":
            found += shift(prose(body), line_of(text, start) - 1)
        elif kind != "data":
            body = re.sub(r'\\([\\"`$])', r"\1", body) if quote == '"' else body
            found += shift(comment_lines(kind, body), line_of(text, start) - 1)
    for start, end, command in shell.heredocs:
        kind, body = reader_kind(command), text[start:end]
        if kind != "data":
            lines = prose(body) if kind == "comment" else line_rule(body, False) if kind is None \
                else comment_lines(kind, body)
            found += shift(lines, line_of(text, start) - 1)
    return found


def python_comments(text):
    try:
        return list(python_lines(text))
    except (SyntaxError, ValueError, tokenize.TokenError):
        return line_rule(text, False)


def comment_lines(kind, text, name=""):
    readers = {
        "python": python_comments, "css": lambda source: list(css_lines(source)), "bash": bash_lines,
        "yaml": lambda source: yaml_lines(source, name), "javascript": lambda source: [(0, source)],
        "typescript": lambda source: [(0, source)],
    }
    return readers.get(kind, lambda source: line_rule(source, False))(text)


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
        elif Path(path).name in {".gitignore", ".npmrc"} or path.endswith(".toml"):
            lines = config_lines(Path(path))
        elif kind_of(path) in ("yaml", "bash"):
            found = comment_lines(kind_of(path), Path(path).read_text(encoding="utf-8"), path)
            inline.extend((path, *item) for item in found if not isinstance(item, int))
            lines = sorted({line for line in found if isinstance(line, int)})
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
