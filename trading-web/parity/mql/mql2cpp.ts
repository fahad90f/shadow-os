// SPDX-License-Identifier: GPL-3.0-or-later
//
// mql2cpp: turns the MQL5 engine (mt5/ApexForexBot/Sbt.mqh) into C++ for the
// parity test, and checks that it stays inside the MQL5 subset it is written
// in (no MQL5 compiler runs here; MetaEditor compiles the original).
//
// The conversion only rewrites syntax, never logic, and keeps every line
// where it was (a #line directive points the C++ compiler's messages at the
// .mqh):
//   T name[];              ->  MqlArray<T> name;        (a dynamic array)
//   T &name[]              ->  MqlArray<T> &name        (an array parameter)
//   const T &name[]        ->  const MqlArray<T> &name
// Everything else (structs, the class, enums, #define, string) is the same
// in both languages; parity/mql/mql_prelude.h supplies the MQL5 builtins.
//
// The check (lint) rejects what MQL5 does not have or what this port avoids
// so that MetaEditor accepts it: std::, auto, lambdas, templates, namespaces,
// enum class, inline, constexpr, static, size_t, nullptr, this, pointers to
// structs, references other than parameters, structs passed or returned by
// value, temporary structs, default member initializers, fixed-size arrays,
// string literals joined with + or by adjacency, and MQL5 keywords used as
// names (input, final, ...).
//
//   npx tsx parity/mql/mql2cpp.ts [<in.mqh> [<out.h>]]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

type Segment = { kind: "code" | "comment" | "string"; text: string };

// Splits MQL5 / C++ source into code, comments and string or char literals.
function lex(source: string): Segment[] {
  const out: Segment[] = [];
  let i = 0;
  let code = "";
  const flush = () => {
    if (code) out.push({ kind: "code", text: code });
    code = "";
  };
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      flush();
      const end = source.indexOf("\n", i);
      const stop = end < 0 ? source.length : end;
      out.push({ kind: "comment", text: source.slice(i, stop) });
      i = stop;
    } else if (ch === "/" && next === "*") {
      flush();
      const end = source.indexOf("*/", i + 2);
      if (end < 0) throw new Error("unterminated /* comment");
      out.push({ kind: "comment", text: source.slice(i, end + 2) });
      i = end + 2;
    } else if (ch === '"' || ch === "'") {
      flush();
      let j = i + 1;
      while (j < source.length && source[j] !== ch) {
        if (source[j] === "\\") ++j;
        if (source[j] === "\n") throw new Error(`a newline in a literal at offset ${i}`);
        ++j;
      }
      out.push({ kind: "string", text: source.slice(i, j + 1) });
      i = j + 1;
    } else {
      code += ch;
      ++i;
    }
  }
  flush();
  return out;
}

// The code alone: comments blanked (newlines kept), literals as "S".
function codeOnly(segments: Segment[]): string {
  return segments
    .map((s) => (s.kind === "code" ? s.text : s.kind === "comment" ? s.text.replace(/[^\n]/g, " ") : '"S"'))
    .join("");
}

const STRUCTS = ["SbtCandle", "SbtPdArray", "SbtPoint", "SbtSetup", "SbtSettings", "SbtEvent", "SbtSwing", "SbtValidation", "SbtArea", "SbtSortItem"];
const S = `(?:${STRUCTS.join("|")})`;

// Checked on every line.
const RULES: [RegExp, string][] = [
  [/\bstd\s*::/, "std:: (no STL in MQL5)"],
  [/\bauto\b/, "auto"],
  [/\bnullptr\b|\bNULL\b/, "nullptr / NULL"],
  [/\bthis\b/, "this"],
  [/->/, "-> (no pointers)"],
  [/\btemplate\b|\btypename\b/, "templates"],
  [/\bnamespace\b|\busing\b/, "namespaces"],
  [/\benum\s+class\b/, "enum class"],
  [/\binline\b|\bconstexpr\b|\bstatic\b|\bextern\b|\bvolatile\b|\bmutable\b/, "inline / constexpr / static / extern"],
  [/\bsize_t\b|\bunsigned\b|\blong\s+long\b|\bchar\b|\bfloat\b|\bshort\b/, "a C++ type (use int, long, double, bool, string)"],
  [/\b(?:static|reinterpret|const|dynamic)_cast\b/, "C++ casts"],
  [/#\s*include\b/, "#include (Sbt.mqh is self-contained)"],
  [/\bnew\b|\bdelete\b/, "new / delete"],
  [/\b(?:input|sinput|final|override|virtual|interface|export|group|color|datetime)\b/, "an MQL5 keyword or type used as a name"],
  [/\bsizeof\b|\bgoto\b|\bthrow\b|\btry\b|\bcatch\b|\bunion\b|\btypedef\b/, "a C++ construct MQL5 lacks"],
  [/\[\s*[&=][^\]]*\]|\[\s*\]\s*\(/, "a lambda"],
  [/(?<!CSbtEngine)::/, ":: other than CSbtEngine:: method definitions"],
  [/\boperator\b(?!\s*=\s*\()/, "an operator other than operator="],
  [/\b(?:Sbt\w+|CSbtEngine|int|double|bool|long|string|void)\s*\*(?!=)/, "a pointer"],
  [new RegExp(`[(,]\\s*(?:const\\s+)?${S}\\s+[A-Za-z_]\\w*\\s*[,)=]`), "a struct passed by value"],
  [new RegExp(`(?:[=,(+?:!&|]|\\breturn)\\s*${S}\\s*\\(`), "a temporary struct"],
  [/\bstring\s*&/, "a string by reference (pass strings by value)"],
];

// Checked on every statement (and every head before a '{'), from its start.
const STATEMENT_RULES: [RegExp, string][] = [
  [/^(?:const\s+)?[A-Za-z_]\w*\s*&\s*[A-Za-z_]\w*\s*(?:=|$)/, "a local reference (only parameters can be references)"],
  [new RegExp(`^${S}\\s+(?:CSbtEngine::)?[A-Za-z_]\\w*\\s*\\(`), "a struct returned by value (or built with arguments)"],
  [/^(?!return\b|else\b)(?:const\s+)?[A-Za-z_]\w*\s+[A-Za-z_]\w*\s*\[[^\]]+\]\s*(?:=|$)/, "a fixed-size array or an array initializer"],
  [/^const\s+(?:int|double|bool|long|string)\s+\w+\s*=/, "a const local (use a plain variable)"],
];

export function lintMql(source: string): string[] {
  const problems: string[] = [];
  const code = codeOnly(lex(source));
  const lines = code.split("\n");
  lines.forEach((line, i) => {
    for (const [re, what] of RULES) if (re.test(line)) problems.push(`line ${i + 1}: ${what}: ${line.trim()}`);
  });
  // Statements: split at ';', '{' and '}', without access specifiers and
  // case labels in front.
  let begin = 0;
  for (let i = 0; i <= code.length; ++i) {
    if (i < code.length && code[i] !== ";" && code[i] !== "{" && code[i] !== "}") continue;
    const raw = code.slice(begin, i);
    const text = raw.replace(/^(?:\s*(?:(?:public|private|protected)\s*:|case\s+[^:;]+:|default\s*:))*/, "").trim();
    const at = code.slice(0, begin + raw.length - raw.trimStart().length).split("\n").length;
    for (const [re, what] of STATEMENT_RULES) if (re.test(text)) problems.push(`line ${at}: ${what}: ${text.replace(/\s+/g, " ")}`);
    begin = i + 1;
  }
  // String literals joined at compile time ("a" + "b", or "a" "b"): MQL5 and
  // C++ disagree on them.
  for (const m of code.matchAll(/"S"\s*\+?\s*"S"/g)) {
    problems.push(`line ${code.slice(0, m.index).split("\n").length}: two string literals joined`);
  }
  // Default member initializers (a struct or class member declared with '='):
  // MQL5 has none, the constructors set the values.
  const stack: ("agg" | "enum" | "code")[] = [];
  let statement = 0;
  for (let i = 0; i < code.length; ++i) {
    const ch = code[i];
    if (ch === "{") {
      const head = code.slice(statement, i);
      stack.push(/\b(?:struct|class)\s+\w+\s*$/.test(head) ? "agg" : /\benum\s+\w+\s*$/.test(head) ? "enum" : "code");
      statement = i + 1;
    } else if (ch === "}") {
      stack.pop();
      statement = i + 1;
    } else if (ch === ";") {
      const text = code.slice(statement, i);
      if (stack[stack.length - 1] === "agg" && /=/.test(text) && !/\boperator\b/.test(text) && !/\(/.test(text))
        problems.push(`line ${code.slice(0, i).split("\n").length}: a default member initializer: ${text.trim()}`);
      statement = i + 1;
    }
  }
  if (stack.length !== 0) problems.push("unbalanced braces");
  return problems;
}

// The C++ text of an MQL5 source (see the top of this file).
export function mqlToCpp(source: string, sourcePath: string): string {
  const out = lex(source).map((s) => {
    if (s.kind !== "code") return s.text;
    let t = s.text;
    t = t.replace(/(\bconst\s+)?\b([A-Za-z_]\w*)\s*&\s*([A-Za-z_]\w*)\s*\[\s*\]/g, (_m, c: string | undefined, type: string, name: string) =>
      `${c ?? ""}MqlArray<${type}> &${name}`);
    t = t.replace(/\b([A-Za-z_]\w*)(\s+)([A-Za-z_]\w*)\s*\[\s*\]\s*;/g, (_m, type: string, space: string, name: string) =>
      `MqlArray<${type}>${space}${name};`);
    if (/\[\s*\]/.test(t)) {
      const line = t.split("\n").find((l) => /\[\s*\]/.test(l));
      throw new Error(`an array declaration mql2cpp does not know: ${line?.trim()}`);
    }
    return t;
  });
  return `// Generated by parity/mql/mql2cpp.ts from ${path.basename(sourcePath)}: do not edit.\n`
    + `#line 1 "${sourcePath}"\n${out.join("")}`;
}

export const MQH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../mt5/ApexForexBot/Sbt.mqh");

// Lints and converts 'input' into 'output'; throws with every problem found.
export function convertFile(input: string, output: string): void {
  const source = fs.readFileSync(input, "utf8");
  const problems = lintMql(source);
  if (problems.length > 0)
    throw new Error(`${path.basename(input)} leaves the MQL5 subset:\n  ${problems.join("\n  ")}`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, mqlToCpp(source, input));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const input = process.argv[2] ?? MQH;
  const output = process.argv[3] ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../build/mql/Sbt.gen.h");
  try {
    convertFile(input, output);
    console.log(`${path.relative(process.cwd(), input)}: MQL5 subset OK; C++ written to ${path.relative(process.cwd(), output)}`);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
