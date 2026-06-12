/**
 * Statement-vs-expression guidance for the expression-only body pane.
 *
 * The playground accepts a single expression. When an author types a
 * statement instead — a bare `switch`, a loop, a `const` binding, a `return`,
 * an `if` — the compiler would otherwise emit a cascade of confusing errors
 * (TS1108 "return outside function", DISALLOWED_SYNTAX, etc.). This module
 * detects that case up front so the UI can show ONE targeted message and a
 * one-click "Wrap in IIFE" affordance instead.
 *
 * The fix is always the same and is lossless: wrap the statements in a
 * zero-arg IIFE, `(() => { … })()`, which is itself an expression and is
 * exactly what an author must write to use statements in an expression slot.
 * The compiler lowers the IIFE identically to the equivalent block body.
 *
 * This file is **pure logic** — no Monaco, no React — and is unit-tested in
 * `statement-guidance.test.ts`.
 */

import ts from "typescript";

/** A leading statement keyword we can name in the guidance message. */
export type StatementKeyword =
  | "switch"
  | "const"
  | "let"
  | "var"
  | "return"
  | "if"
  | "for"
  | "while"
  | "do"
  | "throw"
  | "try"
  | "statement";

export interface StatementGuidance {
  /** The statement keyword that triggered the guidance (for the message). */
  readonly keyword: StatementKeyword;
  /** The full targeted message to show in the problems area. */
  readonly message: string;
}

/**
 * Inspect the body text. Returns guidance when the text parses as one or more
 * STATEMENTS rather than a single expression, or `null` when the body is a
 * valid single expression (including a zero-arg IIFE, which is already an
 * expression and needs no wrapping).
 *
 * Detection parses the body as a script and looks at the top-level
 * statements:
 *   - exactly one `ExpressionStatement` (and nothing else) → an expression,
 *     no guidance (`null`).
 *   - empty / whitespace-only → no guidance (the synthesizer fills in `true`).
 *   - anything else (a `SwitchStatement`, `VariableStatement`, `ReturnStatement`,
 *     multiple statements, …) → guidance.
 *
 * Parsing the body directly (rather than `(<body>)`) keeps the check robust
 * against bodies that span multiple statements: `(const x = 1; …)` would be a
 * syntax error and tell us nothing about WHICH statement to name.
 */
export function detectStatementGuidance(body: string): StatementGuidance | null {
  if (body.trim() === "") return null;

  let sourceFile: ts.SourceFile;
  try {
    sourceFile = ts.createSourceFile(
      "body.ts",
      body,
      ts.ScriptTarget.Latest,
      /* setParentNodes */ false,
      ts.ScriptKind.TS,
    );
  } catch {
    // Unparseable text isn't actionable as statement-guidance — let the
    // compiler's own diagnostics surface the syntax error.
    return null;
  }

  const statements = sourceFile.statements;
  if (statements.length === 0) return null;

  // A single expression statement is the normal, correct case.
  if (statements.length === 1) {
    const only = statements[0];
    if (only && ts.isExpressionStatement(only)) return null;
  }

  // Otherwise the body is statement-shaped. Name the leading statement so the
  // message is concrete.
  const first = statements[0];
  const keyword = first ? keywordFor(first) : "statement";
  return { keyword, message: buildMessage(keyword) };
}

/**
 * Losslessly wrap `body` in a zero-arg IIFE so its statements become a single
 * expression. Indents the original lines one level (two spaces) inside the
 * arrow body. The result is itself an expression the playground accepts.
 *
 *   switch (role) { … }
 *   →
 *   (() => {
 *     switch (role) { … }
 *   })()
 */
export function wrapInIife(body: string): string {
  // Trim only the outer blank lines / trailing whitespace; preserve the
  // author's internal indentation so the wrapped body reads naturally.
  const trimmed = body.replace(/^\s*\n/, "").replace(/\s+$/, "");
  const indented = trimmed
    .split("\n")
    .map((line) => (line === "" ? "" : `  ${line}`))
    .join("\n");
  return `(() => {\n${indented}\n})()`;
}

function keywordFor(node: ts.Statement): StatementKeyword {
  if (ts.isSwitchStatement(node)) return "switch";
  if (ts.isReturnStatement(node)) return "return";
  if (ts.isIfStatement(node)) return "if";
  if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
    return "for";
  }
  if (ts.isWhileStatement(node)) return "while";
  if (ts.isDoStatement(node)) return "do";
  if (ts.isThrowStatement(node)) return "throw";
  if (ts.isTryStatement(node)) return "try";
  if (ts.isVariableStatement(node)) {
    const flags = node.declarationList.flags;
    if (flags & ts.NodeFlags.Const) return "const";
    if (flags & ts.NodeFlags.Let) return "let";
    return "var";
  }
  return "statement";
}

function buildMessage(keyword: StatementKeyword): string {
  const subject =
    keyword === "statement"
      ? "This is a statement, not an expression"
      : `\`${keyword}\` is a statement, not an expression`;
  return `${subject} — wrap it in a zero-arg IIFE: \`(() => { … })()\``;
}
