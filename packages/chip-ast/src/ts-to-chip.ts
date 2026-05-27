/**
 * `tsToChipAst` — parse a TypeScript body string into a `ChipNode` tree.
 *
 * The function takes the user-typed body text — the same string the demo's
 * `synthesizeZone` later wraps — and produces a structurally-equivalent
 * chip-AST. The result is run through `computeIds` so every node carries a
 * stable path-derived id.
 *
 * Design notes:
 *
 * - **Syntactic only.** No `ts.Program`, no checker. The chip view is a
 *   display layer; semantic distinctions (binding resolution, function
 *   provenance) are out of scope. Heuristics fill the gap — they're
 *   documented at each call site.
 * - **Dispatch mirrors `packages/compiler/src/visit.ts`.** When the compiler
 *   accepts a construct, this function emits the equivalent chip kind.
 *   When the compiler rejects (e.g. `==`, `instanceof`), this function
 *   emits an `UnknownNode` carrying the verbatim slice — the renderer
 *   shows a placeholder so the author sees there's a chip there, not a
 *   gap.
 * - **Tier 3 vs Unknown.** Tier 3 constructs (switch / for-of / for-in /
 *   IIFE / typeof narrowing) emit dedicated Tier 3 nodes — the renderer
 *   collapses them into placeholders. `UnknownNode` is reserved for
 *   *genuinely unparseable* input or unsupported tokens.
 * - **Path collapser.** `a?.b.c[i]` is parsed by TS as a left-leaning
 *   chain of `PropertyAccessExpression` / `ElementAccessExpression`
 *   nodes. The chip view wants a single `PathNode` whose `root` is the
 *   chain's bottom and whose `segments` are walked top-down. The
 *   collapser walks from the outer expression, collecting segments, and
 *   stops at the first non-member root.
 *
 * Two parse modes are auto-detected from the source:
 *
 * - **Expression mode** — the source parses as a single
 *   `ExpressionStatement`. The expression is returned directly.
 * - **Function-body mode** — the source parses as multiple statements
 *   (or a single non-expression statement). All statements are wrapped
 *   in a `BlockNode`.
 *
 * Empty input emits a small placeholder `UnknownNode` so callers always
 * get a renderable tree.
 */

import ts from "typescript";
import { computeIds } from "./ids.js";
import {
  type ArrPatNode,
  type ArrayNode,
  type ArrowNode,
  type BinaryOperator,
  type BindingNode,
  type BinopNode,
  type BlockNode,
  type BoolNode,
  type BuiltinCallNode,
  type BuiltinFlavor,
  type CallNode,
  type ChipNode,
  type ConstNode,
  type CtxNode,
  type ForInNode,
  type ForOfNode,
  type IdentNode,
  type IifeNode,
  type IndexSegment,
  type LocalBindingNode,
  type MacroNode,
  type MemberSegment,
  type MethodNode,
  type NullNode,
  type NumberNode,
  type ObjPatNode,
  type ObjPatPropNode,
  type ObjPropNode,
  type ObjectNode,
  type ParamNode,
  type ParenNode,
  type PathNode,
  type PathSegment,
  type ReturnNode,
  type StringNode,
  type SwitchCase,
  type SwitchNode,
  type TemplateNode,
  type TernaryNode,
  type TsRange,
  type TypeofNarrowNode,
  type UnaryNode,
  type UnaryOperator,
  type UnknownNode,
} from "./types.js";

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Parse a body source string into a chip-AST.
 *
 * `source` is the user's body text — the expression or function-body
 * statements (NOT the wrapping `function () { … }`). For Expression mode,
 * pass something like `user.role === "admin"`. For Function-body mode,
 * pass something like `const { tier } = ctx.user; return label === "enterprise";`.
 *
 * The returned node has `id` fields assigned by `computeIds`.
 */
export function tsToChipAst(source: string): ChipNode {
  // Empty body → tiny placeholder so consumers never have to special-case.
  if (source.trim() === "") {
    return computeIds({
      id: "",
      kind: "unknown",
      source: "",
      reason: "empty body",
      range: { start: 0, end: 0 },
    });
  }

  // Parse with `setParentNodes: true` so we can walk back up the tree if
  // needed; downstream consumers may want parent pointers in PR 7 too.
  const sf = ts.createSourceFile(
    "__body__.ts",
    source,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
    ts.ScriptKind.TS,
  );

  const ctx: ConvertCtx = { sf, source };

  const [onlyStatement] = sf.statements;
  let root: ChipNode;
  if (onlyStatement === undefined) {
    // The parser tolerated the source but produced no statements (e.g. a
    // stray `;`). Emit an unknown so the renderer surfaces *something*.
    root = makeUnknown(source, "no parseable statement", sourceRange(0, source.length));
  } else if (
    sf.statements.length === 1 &&
    ts.isExpressionStatement(onlyStatement)
  ) {
    // Expression mode: single `ExpressionStatement`. Unwrap to the inner
    // expression so the chip strip doesn't show an extra semicolon chip.
    root = convertExpression(onlyStatement.expression, ctx);
  } else {
    // Function-body mode: wrap the statement list in a BlockNode.
    const statements = sf.statements.map((s) => convertStatement(s, ctx));
    root = {
      id: "",
      kind: "block",
      statements,
      range: sourceRange(0, source.length),
    } satisfies BlockNode;
  }

  return computeIds(root);
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

interface ConvertCtx {
  readonly sf: ts.SourceFile;
  readonly source: string;
}

function sourceRange(start: number, end: number): TsRange {
  return { start, end };
}

/**
 * TS ranges: prefer `getStart(sf)` (advances past leading trivia/comments)
 * to the raw `pos` (which points at the start of trivia). `getEnd()` is
 * always the past-the-end offset.
 */
function rangeOf(node: ts.Node, sf: ts.SourceFile): TsRange {
  return { start: node.getStart(sf), end: node.getEnd() };
}

/**
 * Construct an `UnknownNode` carrying the verbatim source slice. The slice
 * is computed from the originating range so `chipAstToTs` (PR 7) can stitch
 * it back unchanged.
 */
function makeUnknown(source: string, reason: string, range: TsRange): UnknownNode {
  return {
    id: "",
    kind: "unknown",
    source,
    reason,
    range,
  };
}

function unknownFromNode(node: ts.Node, reason: string, ctx: ConvertCtx): UnknownNode {
  const range = rangeOf(node, ctx.sf);
  return makeUnknown(ctx.source.slice(range.start, range.end), reason, range);
}

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

/**
 * Convert a top-level statement. Block-level statements that the compiler
 * accepts are:
 *
 *  - `const` variable declaration with at most one declarator
 *  - `return` statement
 *  - Expression statement (rare in function-body mode, but a bare expression
 *    line is still legal TS)
 *  - Tier 3 control flow: `SwitchStatement`, `ForOfStatement`, `ForInStatement`
 *  - `Block` (`{ … }`) — flattened into a nested BlockNode
 *  - `IfStatement` — currently unknown (the compiler's only `if` support is
 *    the if-return pattern lifted into `.exists`/`.all`, which lives inside
 *    a `ForOfStatement`; standalone `if` lifts haven't shipped yet)
 *
 * Anything else becomes an `UnknownNode`.
 */
function convertStatement(stmt: ts.Statement, ctx: ConvertCtx): ChipNode {
  if (ts.isVariableStatement(stmt)) {
    return convertVariableStatement(stmt, ctx);
  }
  if (ts.isReturnStatement(stmt)) {
    return convertReturnStatement(stmt, ctx);
  }
  if (ts.isExpressionStatement(stmt)) {
    return convertExpression(stmt.expression, ctx);
  }
  if (ts.isSwitchStatement(stmt)) {
    return convertSwitchStatement(stmt, ctx);
  }
  if (ts.isForOfStatement(stmt)) {
    return convertForOfStatement(stmt, ctx);
  }
  if (ts.isForInStatement(stmt)) {
    return convertForInStatement(stmt, ctx);
  }
  if (ts.isBlock(stmt)) {
    const statements = stmt.statements.map((s) => convertStatement(s, ctx));
    return {
      id: "",
      kind: "block",
      statements,
      range: rangeOf(stmt, ctx.sf),
    } satisfies BlockNode;
  }
  return unknownFromNode(stmt, `unsupported statement: ${ts.SyntaxKind[stmt.kind]}`, ctx);
}

function convertReturnStatement(stmt: ts.ReturnStatement, ctx: ConvertCtx): ReturnNode {
  return {
    id: "",
    kind: "return",
    range: rangeOf(stmt, ctx.sf),
    argument:
      stmt.expression === undefined
        ? undefined
        : convertExpression(stmt.expression, ctx),
  };
}

/**
 * Convert a `const` declaration. Only single-declarator `const`s are
 * supported — multi-declarator (`const a = 1, b = 2;`) and `let`/`var`
 * become unknowns because the compiler rejects them too.
 */
function convertVariableStatement(stmt: ts.VariableStatement, ctx: ConvertCtx): ChipNode {
  const isConst = (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0;
  if (!isConst) {
    return unknownFromNode(
      stmt,
      "only `const` declarations are supported",
      ctx,
    );
  }
  const decls = stmt.declarationList.declarations;
  if (decls.length !== 1) {
    return unknownFromNode(
      stmt,
      "multi-declarator `const` is not supported",
      ctx,
    );
  }
  const [decl] = decls;
  if (decl === undefined) {
    // Defensive — `decls.length === 1` guarantees this slot exists.
    return unknownFromNode(stmt, "`const` declaration has no declarator", ctx);
  }
  if (decl.initializer === undefined) {
    return unknownFromNode(stmt, "`const` declaration requires an initializer", ctx);
  }

  const range = rangeOf(stmt, ctx.sf);
  const initializer = convertExpression(decl.initializer, ctx);

  if (ts.isIdentifier(decl.name)) {
    const binding: BindingNode = {
      id: "",
      kind: "binding",
      text: decl.name.text,
      range: rangeOf(decl.name, ctx.sf),
    };
    return {
      id: "",
      kind: "const",
      name: decl.name.text,
      binding,
      initializer,
      range,
    } satisfies ConstNode;
  }

  if (ts.isObjectBindingPattern(decl.name)) {
    const pattern = convertObjectBindingPattern(decl.name, ctx);
    if (pattern === null) {
      return unknownFromNode(
        stmt,
        "object destructuring pattern uses defaults or nested patterns (not yet representable in chip-AST)",
        ctx,
      );
    }
    return {
      id: "",
      kind: "const",
      name: synthesizeBindingName("pattern", decl, ctx),
      binding: pattern,
      initializer,
      range,
    } satisfies ConstNode;
  }

  if (ts.isArrayBindingPattern(decl.name)) {
    const pattern = convertArrayBindingPattern(decl.name, ctx);
    if (pattern === null) {
      return unknownFromNode(
        stmt,
        "array destructuring pattern uses defaults or nested patterns (not yet representable in chip-AST)",
        ctx,
      );
    }
    return {
      id: "",
      kind: "const",
      name: synthesizeBindingName("arr-pattern", decl, ctx),
      binding: pattern,
      initializer,
      range,
    } satisfies ConstNode;
  }

  return unknownFromNode(stmt, "unsupported `const` binding shape", ctx);
}

/**
 * Generate a synthetic name for a destructuring `const`'s key in the
 * block-decl table. The compiler's chip-id system addresses block decls
 * by name to keep ids stable across reorderings; for patterns there's no
 * single bound name, so we use a positional fallback. The exact spelling
 * isn't load-bearing — only its uniqueness within the block matters.
 */
function synthesizeBindingName(
  prefix: string,
  decl: ts.VariableDeclaration,
  ctx: ConvertCtx,
): string {
  // Use the start offset so the name is stable for a given source position
  // and unique across patterns at different offsets.
  const range = rangeOf(decl, ctx.sf);
  return `${prefix}@${String(range.start)}`;
}

/**
 * Convert an object-destructuring pattern. The current `ObjPatPropNode`
 * shape carries only `{key, alias}` — default values (`{ x = 1 }`) and
 * nested patterns aren't part of Tier 1's chip vocabulary. Returns `null`
 * when the pattern uses an unsupported element shape, so callers can emit
 * the whole `const` as an Unknown that round-trips verbatim via
 * `chipAstToTs` (PR 7).
 */
function convertObjectBindingPattern(
  pattern: ts.ObjectBindingPattern,
  ctx: ConvertCtx,
): ObjPatNode | null {
  const properties: ObjPatPropNode[] = [];
  for (const el of pattern.elements) {
    // Defaults (`{ a = 1 }`) and nested patterns (`{ a: { b } }`) aren't
    // representable in the current `ObjPatPropNode` shape. Bail out so
    // the whole const stays Unknown and round-trips verbatim.
    if (el.initializer !== undefined) return null;
    if (!ts.isIdentifier(el.name)) return null;
    // `propertyName` is set when the source spelled `{ key: alias }`. When
    // omitted, `name` plays both roles.
    const keyNode = el.propertyName ?? el.name;
    const key = bindingNameText(keyNode);
    const aliasText = bindingNameText(el.name);
    const alias = el.propertyName === undefined ? undefined : aliasText;
    properties.push({
      id: "",
      kind: "objPatProp",
      key,
      alias,
      range: rangeOf(el, ctx.sf),
    });
  }
  return {
    id: "",
    kind: "objPat",
    properties,
    range: rangeOf(pattern, ctx.sf),
  };
}

/**
 * Convert an array-destructuring pattern. Same defaults-and-nesting
 * limitations as the object form. Returns null when an element has a
 * default (`[a = 0]`) or a nested pattern (`[[a, b]]`), so the caller
 * emits the whole `const` as Unknown to preserve the source verbatim.
 */
function convertArrayBindingPattern(
  pattern: ts.ArrayBindingPattern,
  ctx: ConvertCtx,
): ArrPatNode | null {
  const elements: (LocalBindingNode | null)[] = [];
  for (const el of pattern.elements) {
    if (ts.isOmittedExpression(el)) {
      elements.push(null);
      continue;
    }
    // Defaults and nested patterns aren't representable in the current
    // `ArrPatNode` shape (elements are `LocalBindingNode | null`). Bail
    // out so the whole const stays Unknown and round-trips verbatim.
    if (el.initializer !== undefined) return null;
    if (!ts.isIdentifier(el.name)) return null;
    elements.push({
      id: "",
      kind: "localBinding",
      text: el.name.text,
      range: rangeOf(el.name, ctx.sf),
    });
  }
  return {
    id: "",
    kind: "arrPat",
    elements,
    range: rangeOf(pattern, ctx.sf),
  };
}

function bindingNameText(name: ts.PropertyName | ts.BindingName): string {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name)) return name.text;
  if (ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    // Computed keys are rare in destructuring; surface the expression
    // text so the chip view shows something recognizable.
    return name.expression.getText();
  }
  // Binding patterns nested inside the key position (unusual) — fall back
  // to the literal source slice.
  return name.getText();
}

// ---------------------------------------------------------------------------
// Tier 3 control flow
// ---------------------------------------------------------------------------

function convertSwitchStatement(stmt: ts.SwitchStatement, ctx: ConvertCtx): SwitchNode {
  const cases: SwitchCase[] = stmt.caseBlock.clauses.map((clause) => {
    const test = ts.isCaseClause(clause)
      ? convertExpression(clause.expression, ctx)
      : undefined;
    const consequent = clause.statements.map((s) => convertStatement(s, ctx));
    return {
      id: "",
      kind: "switchCase",
      test,
      consequent,
      range: rangeOf(clause, ctx.sf),
    };
  });
  return {
    id: "",
    kind: "switch",
    tier: 3,
    discriminant: convertExpression(stmt.expression, ctx),
    cases,
    range: rangeOf(stmt, ctx.sf),
  };
}

function convertForOfStatement(stmt: ts.ForOfStatement, ctx: ConvertCtx): ForOfNode | UnknownNode {
  const binding = extractLoopBinding(stmt.initializer, ctx);
  if (binding === null) {
    return unknownFromNode(stmt, "for-of requires `const <ident> of …`", ctx);
  }
  const body = ts.isBlock(stmt.statement)
    ? {
        id: "",
        kind: "block" as const,
        statements: stmt.statement.statements.map((s) => convertStatement(s, ctx)),
        range: rangeOf(stmt.statement, ctx.sf),
      }
    : ({
        id: "",
        kind: "block" as const,
        statements: [convertStatement(stmt.statement, ctx)],
        range: rangeOf(stmt.statement, ctx.sf),
      } satisfies BlockNode);
  return {
    id: "",
    kind: "forOf",
    tier: 3,
    binding,
    iterable: convertExpression(stmt.expression, ctx),
    body,
    range: rangeOf(stmt, ctx.sf),
  };
}

function convertForInStatement(stmt: ts.ForInStatement, ctx: ConvertCtx): ForInNode | UnknownNode {
  const binding = extractLoopBinding(stmt.initializer, ctx);
  if (binding === null) {
    return unknownFromNode(stmt, "for-in requires `const <ident> in …`", ctx);
  }
  const body = ts.isBlock(stmt.statement)
    ? ({
        id: "",
        kind: "block" as const,
        statements: stmt.statement.statements.map((s) => convertStatement(s, ctx)),
        range: rangeOf(stmt.statement, ctx.sf),
      } satisfies BlockNode)
    : ({
        id: "",
        kind: "block" as const,
        statements: [convertStatement(stmt.statement, ctx)],
        range: rangeOf(stmt.statement, ctx.sf),
      } satisfies BlockNode);
  return {
    id: "",
    kind: "forIn",
    tier: 3,
    binding,
    object: convertExpression(stmt.expression, ctx),
    body,
    range: rangeOf(stmt, ctx.sf),
  };
}

/**
 * Extract a single-identifier loop variable from a `for (const x of/in …)`
 * initializer. Returns `null` if the initializer isn't in that shape
 * (multi-declarator, `let`/`var`, destructuring pattern). Tier 3
 * placeholder rendering is the same regardless, but the chip representation
 * needs at least one bound name to show.
 */
function extractLoopBinding(
  init: ts.ForInitializer,
  ctx: ConvertCtx,
): LocalBindingNode | null {
  if (!ts.isVariableDeclarationList(init)) return null;
  if ((init.flags & ts.NodeFlags.Const) === 0) return null;
  if (init.declarations.length !== 1) return null;
  const [decl] = init.declarations;
  if (decl === undefined) return null;
  if (!ts.isIdentifier(decl.name)) return null;
  return {
    id: "",
    kind: "localBinding",
    text: decl.name.text,
    range: rangeOf(decl.name, ctx.sf),
  };
}

// ---------------------------------------------------------------------------
// Expression dispatch
// ---------------------------------------------------------------------------

/**
 * Names of the array/map macro methods. When a method call has a single
 * arrow-function argument and the method name is one of these, the chip
 * view treats it as a `MacroNode`. Plain method calls (no arrow callback)
 * stay as `MethodNode`. Mirrors `packages/compiler/src/builtins.ts`'s
 * `ARRAY_MACRO_MAP` exactly — extra CEL-native names like `exists`,
 * `all`, `exists_one`, `find`, `reduce` are NOT recognized by the
 * compiler, so we don't recognize them here either. Authors who use
 * them would otherwise see a confusing macro chip in the strip even
 * though the compiler will reject the call.
 */
const MACRO_METHOD_NAMES = new Set(["some", "every", "filter", "map"]);

/**
 * Identifier names that, when called bare, are `builtinCall` chips of the
 * `brand` flavor. Matches `BRANDED_CONSTRUCTOR_NAMES` in the compiler.
 */
const BRAND_CONSTRUCTOR_NAMES = new Set(["timestamp", "duration", "bytes"]);

/**
 * JS-style cast identifiers that the compiler maps via `TYPE_CAST_MAP`
 * (`packages/compiler/src/visit.ts`). Only `String` / `Number` /
 * `Boolean` are accepted as capitalized JS-constructor calls — `Int`
 * and `Uint` are NOT in the compiler's set and would be reported as
 * unbound identifiers. The lowercase CEL casts (`int`, `double`,
 * `uint`) live in {@link LOWERCASE_CAST_NAMES} below — they're
 * whitelisted as builtins so they reach the same `cast` chip flavor.
 */
const CAST_NAMES = new Set(["String", "Number", "Boolean"]);

/**
 * Lowercase CEL cast identifiers from the compiler's
 * `WHITELISTED_BUILTINS` set (`packages/compiler/src/builtins.ts`).
 * These are bare function calls (`int(x)`, `double(x)`, `uint(x)`)
 * that lower directly to the CEL cast of the same name.
 */
const LOWERCASE_CAST_NAMES = new Set(["int", "double", "uint"]);

function convertExpression(node: ts.Expression, ctx: ConvertCtx): ChipNode {
  // Strip type-only wrappers — the chip view treats `expr as T`, `<T>expr`,
  // and `expr satisfies T` as transparent (the compiler does too).
  if (
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    return convertExpression(node.expression, ctx);
  }

  if (ts.isParenthesizedExpression(node)) {
    return {
      id: "",
      kind: "paren",
      groupId: groupIdFor(node),
      child: convertExpression(node.expression, ctx),
      range: rangeOf(node, ctx.sf),
    } satisfies ParenNode;
  }

  // Literals
  if (ts.isStringLiteral(node)) {
    return {
      id: "",
      kind: "string",
      value: node.text,
      range: rangeOf(node, ctx.sf),
    } satisfies StringNode;
  }
  if (ts.isNoSubstitutionTemplateLiteral(node)) {
    return {
      id: "",
      kind: "template",
      value: node.text,
      range: rangeOf(node, ctx.sf),
    } satisfies TemplateNode;
  }
  if (ts.isNumericLiteral(node)) {
    return {
      id: "",
      kind: "number",
      value: Number(node.text),
      raw: node.text,
      range: rangeOf(node, ctx.sf),
    } satisfies NumberNode;
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) {
    return {
      id: "",
      kind: "bool",
      value: true,
      range: rangeOf(node, ctx.sf),
    } satisfies BoolNode;
  }
  if (node.kind === ts.SyntaxKind.FalseKeyword) {
    return {
      id: "",
      kind: "bool",
      value: false,
      range: rangeOf(node, ctx.sf),
    } satisfies BoolNode;
  }
  if (node.kind === ts.SyntaxKind.NullKeyword) {
    return {
      id: "",
      kind: "null",
      range: rangeOf(node, ctx.sf),
    } satisfies NullNode;
  }

  // Identifiers
  if (ts.isIdentifier(node)) {
    return convertIdentifier(node, ctx);
  }

  // Member / index access — runs through the path collapser, since the chip
  // view wants the whole chain as one `PathNode`.
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    return convertPathLike(node, ctx);
  }

  // Unary
  if (ts.isPrefixUnaryExpression(node)) {
    return convertPrefixUnary(node, ctx);
  }
  if (ts.isTypeOfExpression(node)) {
    return {
      id: "",
      kind: "unary",
      op: "typeof",
      argument: convertExpression(node.expression, ctx),
      range: rangeOf(node, ctx.sf),
    } satisfies UnaryNode;
  }

  // Binary (`===`, `&&`, `+`, etc.) — typeof-narrow lifts to a Tier 3 chip
  // before falling through to the generic binop handler.
  if (ts.isBinaryExpression(node)) {
    const narrow = tryTypeofNarrow(node, ctx);
    if (narrow !== null) return narrow;
    return convertBinaryExpression(node, ctx);
  }

  if (ts.isConditionalExpression(node)) {
    return {
      id: "",
      kind: "ternary",
      test: convertExpression(node.condition, ctx),
      consequent: convertExpression(node.whenTrue, ctx),
      alternate: convertExpression(node.whenFalse, ctx),
      range: rangeOf(node, ctx.sf),
    } satisfies TernaryNode;
  }

  if (ts.isArrayLiteralExpression(node)) {
    // Spread elements aren't part of Tier 1 — emit unknowns for them so
    // the surrounding array still renders.
    const elements: ChipNode[] = node.elements.map((el) =>
      ts.isOmittedExpression(el)
        ? unknownFromNode(el, "array literal hole", ctx)
        : convertExpression(el, ctx),
    );
    return {
      id: "",
      kind: "array",
      groupId: groupIdFor(node),
      elements,
      range: rangeOf(node, ctx.sf),
    } satisfies ArrayNode;
  }

  if (ts.isObjectLiteralExpression(node)) {
    return convertObjectLiteral(node, ctx);
  }

  if (ts.isArrowFunction(node)) {
    return convertArrowExpression(node, ctx);
  }

  if (ts.isTemplateExpression(node)) {
    // Interpolated templates aren't supported by the compiler; surface as
    // unknown so the renderer shows the verbatim slice.
    return unknownFromNode(
      node,
      "interpolated template literals aren't supported",
      ctx,
    );
  }

  if (ts.isCallExpression(node)) {
    return convertCallExpression(node, ctx);
  }

  return unknownFromNode(
    node,
    `unsupported expression: ${ts.SyntaxKind[node.kind]}`,
    ctx,
  );
}

// ---------------------------------------------------------------------------
// Identifiers
// ---------------------------------------------------------------------------

/**
 * Map an identifier to one of: `ctx`, `binding`, or `ident`.
 *
 * Heuristic (documented per the plan):
 *
 * - `ctx` if the literal text is "ctx" — the demo wrapper always names the
 *   context parameter `ctx`, and every other identifier of that name would
 *   be quite unusual.
 * - `ident` if the name matches a known builtin / brand constructor / cast
 *   name (`Math`, `String`, `Number`, `timestamp`, etc.) — these are
 *   library references, not destructured context keys, and the chip
 *   view's coloring distinguishes them.
 * - `binding` for everything else. Top-level destructured context keys
 *   live here. Without semantic analysis we can't tell a top-level key
 *   from a locally-declared `const`, so we treat them uniformly — both
 *   render as the same "binding" chip and lower correctly in CEL preview.
 *
 * The compiler does the real resolution at emit time; here the chip view
 * just needs a visual category.
 */
function convertIdentifier(node: ts.Identifier, ctx: ConvertCtx): CtxNode | BindingNode | IdentNode {
  const range = rangeOf(node, ctx.sf);
  if (node.text === "ctx") {
    return { id: "", kind: "ctx", range };
  }
  // Library-like identifiers — known to the chip vocabulary as references
  // to whitelisted builtins or branded constructors. These render with
  // ident styling (separate color from a `binding`) so the strip surfaces
  // "this is a library call site" at a glance.
  //
  // `undefined` is deliberately NOT in this set even though it's a valid
  // JS expression — the compiler treats it as an unbound identifier
  // (CEL007), and styling it like a recognized library reference would
  // mislead the author into thinking it's supported.
  if (
    BRAND_CONSTRUCTOR_NAMES.has(node.text) ||
    CAST_NAMES.has(node.text) ||
    LOWERCASE_CAST_NAMES.has(node.text) ||
    node.text === "Math" ||
    node.text === "Object" ||
    node.text === "Array"
  ) {
    return { id: "", kind: "ident", text: node.text, range };
  }
  return { id: "", kind: "binding", text: node.text, range };
}

// ---------------------------------------------------------------------------
// Path collapser
// ---------------------------------------------------------------------------

type PathLike = ts.PropertyAccessExpression | ts.ElementAccessExpression;

function isPathLike(node: ts.Node): node is PathLike {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

/**
 * Collapse a left-leaning member/index chain into a flat `PathNode`.
 *
 * Walks the outer expression downward, peeling one segment at a time off
 * the LHS, until the LHS is no longer a member/index access. The remaining
 * LHS becomes the `root`. Segments are collected in reverse order (we walk
 * outer-to-inner, but the renderer wants inner-to-outer), so we reverse at
 * the end.
 *
 * Optional chaining: TS marks the `?` step with a `questionDotToken` on
 * the access expression. The segment carries `optional: true` when the
 * step itself is optional.
 *
 * The compiler treats `Math.X(...)` as a call expression (Math is the
 * callee's receiver). We don't special-case it here — `Math.abs` standalone
 * is just a path; when wrapped in a call, the call handler picks it up.
 */
function convertPathLike(node: PathLike, ctx: ConvertCtx): PathNode {
  // Walk down, collecting segments. The deepest non-pathlike expression
  // becomes the root.
  let current: ts.Expression = node;
  const collected: PathSegment[] = [];
  while (isPathLike(current)) {
    const optional = current.questionDotToken !== undefined;
    if (ts.isPropertyAccessExpression(current)) {
      collected.push({
        id: "",
        kind: "memberSeg",
        text: current.name.text,
        optional,
        range: rangeOf(current.name, ctx.sf),
      } satisfies MemberSegment);
    } else {
      collected.push({
        id: "",
        kind: "indexSeg",
        index: convertExpression(current.argumentExpression, ctx),
        optional,
        range: rangeOf(current.argumentExpression, ctx.sf),
      } satisfies IndexSegment);
    }
    current = current.expression;
  }
  collected.reverse();
  return {
    id: "",
    kind: "path",
    root: convertExpression(current, ctx),
    segments: collected,
    range: rangeOf(node, ctx.sf),
  };
}

// ---------------------------------------------------------------------------
// Unary / binary
// ---------------------------------------------------------------------------

function convertPrefixUnary(node: ts.PrefixUnaryExpression, ctx: ConvertCtx): UnaryNode | UnknownNode {
  const op = mapPrefixUnaryOperator(node.operator);
  if (op === null) {
    return unknownFromNode(
      node,
      `unsupported unary operator: ${ts.tokenToString(node.operator) ?? "?"}`,
      ctx,
    );
  }
  return {
    id: "",
    kind: "unary",
    op,
    argument: convertExpression(node.operand, ctx),
    range: rangeOf(node, ctx.sf),
  };
}

function mapPrefixUnaryOperator(op: ts.PrefixUnaryOperator): UnaryOperator | null {
  switch (op) {
    case ts.SyntaxKind.ExclamationToken:
      return "!";
    case ts.SyntaxKind.PlusToken:
      return "+";
    case ts.SyntaxKind.MinusToken:
      return "-";
    case ts.SyntaxKind.TildeToken:
      return "~";
    default:
      // `++` / `--` (PlusPlusToken / MinusMinusToken) and any future
      // additions aren't part of Tier 1.
      return null;
  }
}

function convertBinaryExpression(node: ts.BinaryExpression, ctx: ConvertCtx): BinopNode | UnknownNode {
  const op = mapBinaryOperator(node.operatorToken.kind);
  if (op === null) {
    return unknownFromNode(
      node,
      `unsupported binary operator: ${node.operatorToken.getText(ctx.sf)}`,
      ctx,
    );
  }
  return {
    id: "",
    kind: "binop",
    op,
    left: convertExpression(node.left, ctx),
    right: convertExpression(node.right, ctx),
    range: rangeOf(node, ctx.sf),
  };
}

function mapBinaryOperator(kind: ts.SyntaxKind): BinaryOperator | null {
  switch (kind) {
    case ts.SyntaxKind.PlusToken:
      return "+";
    case ts.SyntaxKind.MinusToken:
      return "-";
    case ts.SyntaxKind.AsteriskToken:
      return "*";
    case ts.SyntaxKind.SlashToken:
      return "/";
    case ts.SyntaxKind.PercentToken:
      return "%";
    case ts.SyntaxKind.LessThanToken:
      return "<";
    case ts.SyntaxKind.LessThanEqualsToken:
      return "<=";
    case ts.SyntaxKind.GreaterThanToken:
      return ">";
    case ts.SyntaxKind.GreaterThanEqualsToken:
      return ">=";
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
      return "===";
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      return "!==";
    case ts.SyntaxKind.AmpersandAmpersandToken:
      return "&&";
    case ts.SyntaxKind.BarBarToken:
      return "||";
    case ts.SyntaxKind.QuestionQuestionToken:
      return "??";
    case ts.SyntaxKind.AmpersandToken:
      return "&";
    case ts.SyntaxKind.BarToken:
      return "|";
    case ts.SyntaxKind.CaretToken:
      return "^";
    case ts.SyntaxKind.LessThanLessThanToken:
      return "<<";
    case ts.SyntaxKind.GreaterThanGreaterThanToken:
      return ">>";
    case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken:
      return ">>>";
    // `==` / `!=`, `instanceof`, `in`, assignments, `**`, etc. fall through
    // to unknown so the renderer shows a placeholder.
    default:
      return null;
  }
}

/**
 * Detect `typeof x === "T"` / `typeof x !== "T"` and lift to a Tier 3
 * `TypeofNarrowNode`. Returns null when the shape doesn't match (in which
 * case the caller falls back to the generic binop conversion, which would
 * emit a `binop` with a `typeof` unary as one operand — also valid, just
 * less specific).
 */
function tryTypeofNarrow(node: ts.BinaryExpression, ctx: ConvertCtx): TypeofNarrowNode | null {
  const kind = node.operatorToken.kind;
  if (
    kind !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
    kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken
  ) {
    return null;
  }
  // The `typeof` may appear on either side.
  const lhsTypeOf = ts.isTypeOfExpression(node.left) ? node.left : null;
  const rhsTypeOf = ts.isTypeOfExpression(node.right) ? node.right : null;
  const lhsLit = ts.isStringLiteral(node.left) ? node.left : null;
  const rhsLit = ts.isStringLiteral(node.right) ? node.right : null;

  let typeofExpr: ts.TypeOfExpression | null = null;
  let literal: ts.StringLiteral | null = null;
  if (lhsTypeOf !== null && rhsLit !== null) {
    typeofExpr = lhsTypeOf;
    literal = rhsLit;
  } else if (rhsTypeOf !== null && lhsLit !== null) {
    typeofExpr = rhsTypeOf;
    literal = lhsLit;
  } else {
    return null;
  }

  return {
    id: "",
    kind: "typeofNarrow",
    tier: 3,
    operand: convertExpression(typeofExpr.expression, ctx),
    typeName: literal.text,
    equal: kind === ts.SyntaxKind.EqualsEqualsEqualsToken,
    range: rangeOf(node, ctx.sf),
  };
}

// ---------------------------------------------------------------------------
// Arrow / IIFE / calls
// ---------------------------------------------------------------------------

function convertArrowExpression(node: ts.ArrowFunction, ctx: ConvertCtx): ArrowNode | UnknownNode {
  const params: ParamNode[] = [];
  for (const param of node.parameters) {
    if (!ts.isIdentifier(param.name)) {
      return unknownFromNode(
        node,
        "destructured arrow parameters aren't supported in chip view yet",
        ctx,
      );
    }
    if (param.dotDotDotToken !== undefined || param.initializer !== undefined) {
      return unknownFromNode(
        node,
        "rest/default arrow parameters aren't supported",
        ctx,
      );
    }
    params.push({
      id: "",
      kind: "param",
      text: param.name.text,
      range: rangeOf(param.name, ctx.sf),
    });
  }
  const body: ChipNode = ts.isBlock(node.body)
    ? ({
        id: "",
        kind: "block",
        statements: node.body.statements.map((s) => convertStatement(s, ctx)),
        range: rangeOf(node.body, ctx.sf),
      } satisfies BlockNode)
    : convertExpression(node.body, ctx);
  return {
    id: "",
    kind: "arrow",
    groupId: groupIdFor(node),
    params,
    body,
    range: rangeOf(node, ctx.sf),
  };
}

/**
 * Convert a call expression. Dispatch order:
 *
 *  1. **IIFE**: callee (after unwrapping parens) is an `ArrowFunction` →
 *     `IifeNode` (Tier 3 placeholder).
 *  2. **Method-shaped call**: callee is `PropertyAccessExpression`.
 *     - Receiver is a known brand (`Math`) → `BuiltinCallNode` (`math`).
 *     - Method is a macro and has a single arrow callback →
 *       `MacroNode`.
 *     - Otherwise → `MethodNode`.
 *  3. **Bare identifier callee**:
 *     - `timestamp` / `duration` / `bytes` → `BuiltinCallNode` (`brand`).
 *     - `String` / `Number` / `Boolean` / `Int` / `Uint` → `BuiltinCallNode` (`cast`).
 *     - Anything else → `CallNode`.
 *  4. **Anything else** (call on an expression that isn't an identifier
 *     or property access) → `CallNode` with the callee as-is.
 */
function convertCallExpression(node: ts.CallExpression, ctx: ConvertCtx): ChipNode {
  const range = rangeOf(node, ctx.sf);
  const callee = node.expression;

  // IIFE: `((p) => …)(args)` or `((p) => …)(args)` with surrounding parens.
  const unwrappedCallee = unwrapParens(callee);
  if (ts.isArrowFunction(unwrappedCallee)) {
    const arrow = convertArrowExpression(unwrappedCallee, ctx);
    // If the arrow itself couldn't be converted (unsupported params), the
    // surrounding IIFE inherits the unknown — there's nothing renderable.
    if (arrow.kind !== "arrow") {
      return unknownFromNode(node, "IIFE with unsupported arrow", ctx);
    }
    return {
      id: "",
      kind: "iife",
      tier: 3,
      groupId: groupIdFor(node),
      arrow,
      args: node.arguments.map((a) => convertExpression(a, ctx)),
      range,
    } satisfies IifeNode;
  }

  // Method-shaped: `receiver.name(args)`.
  if (ts.isPropertyAccessExpression(callee)) {
    return convertMethodCall(node, callee, ctx);
  }

  // `receiver[expr](args)` — also a method-like call. We emit a generic
  // CallNode here; the chip-AST doesn't model computed-property method
  // calls as a separate kind.
  if (ts.isElementAccessExpression(callee)) {
    return {
      id: "",
      kind: "call",
      groupId: groupIdFor(node),
      callee: convertExpression(callee, ctx),
      args: node.arguments.map((a) => convertExpression(a, ctx)),
      range,
    } satisfies CallNode;
  }

  // Bare identifier callees — brand constructors, casts, or free calls.
  if (ts.isIdentifier(callee)) {
    const flavor = identifierBuiltinFlavor(callee.text);
    if (flavor !== null) {
      return {
        id: "",
        kind: "builtinCall",
        groupId: groupIdFor(node),
        flavor,
        name: callee.text,
        args: node.arguments.map((a) => convertExpression(a, ctx)),
        range,
      } satisfies BuiltinCallNode;
    }
    return {
      id: "",
      kind: "call",
      groupId: groupIdFor(node),
      callee: convertExpression(callee, ctx),
      args: node.arguments.map((a) => convertExpression(a, ctx)),
      range,
    } satisfies CallNode;
  }

  // Generic call (e.g. the callee is itself a complex expression).
  return {
    id: "",
    kind: "call",
    groupId: groupIdFor(node),
    callee: convertExpression(callee, ctx),
    args: node.arguments.map((a) => convertExpression(a, ctx)),
    range,
  } satisfies CallNode;
}

/**
 * Convert a method-shaped call. Handles three special cases:
 *
 * - `Math.X(...)` → builtinCall (flavor: `math`). Mirrors the compiler's
 *   `Math.<method>` rewrite — the chip shows one chip named `Math.X`.
 * - Macro methods with a single arrow callback → `MacroNode`. The chip
 *   view fuses the callback into the method chip.
 * - Everything else → `MethodNode`. Includes plain `.includes(val)`,
 *   `.startsWith(...)`, etc.
 *
 * Optional chaining (`a?.method()`) is captured via the
 * `questionDotToken` on the callee.
 */
function convertMethodCall(
  call: ts.CallExpression,
  callee: ts.PropertyAccessExpression,
  ctx: ConvertCtx,
): ChipNode {
  const range = rangeOf(call, ctx.sf);
  const methodName = callee.name.text;
  const optional = callee.questionDotToken !== undefined;

  // `Math.X(...)` — match the compiler's special dispatch.
  if (ts.isIdentifier(callee.expression) && callee.expression.text === "Math") {
    return {
      id: "",
      kind: "builtinCall",
      groupId: groupIdFor(call),
      flavor: "math",
      name: `Math.${methodName}`,
      args: call.arguments.map((a) => convertExpression(a, ctx)),
      range,
    } satisfies BuiltinCallNode;
  }

  // Macro: method whose name is in the macro set AND whose sole argument
  // is an arrow function. The compiler requires the arrow shape; a chip
  // without an arrow falls back to MethodNode so the renderer still shows
  // something sensible.
  const [firstArg] = call.arguments;
  if (
    MACRO_METHOD_NAMES.has(methodName) &&
    call.arguments.length === 1 &&
    firstArg !== undefined &&
    ts.isArrowFunction(firstArg)
  ) {
    const arrow = convertArrowExpression(firstArg, ctx);
    if (arrow.kind === "arrow") {
      return {
        id: "",
        kind: "macro",
        groupId: groupIdFor(call),
        receiver: convertExpression(callee.expression, ctx),
        name: methodName,
        callback: arrow,
        range,
      } satisfies MacroNode;
    }
  }

  return {
    id: "",
    kind: "method",
    groupId: groupIdFor(call),
    receiver: convertExpression(callee.expression, ctx),
    name: methodName,
    optional,
    args: call.arguments.map((a) => convertExpression(a, ctx)),
    range,
  } satisfies MethodNode;
}

function identifierBuiltinFlavor(name: string): BuiltinFlavor | null {
  if (BRAND_CONSTRUCTOR_NAMES.has(name)) return "brand";
  // Capitalized JS-constructor casts and lowercase CEL casts both lower
  // to a CEL cast — render them as the same `cast` chip flavor so the
  // strip looks uniform regardless of which spelling the author used.
  if (CAST_NAMES.has(name) || LOWERCASE_CAST_NAMES.has(name)) return "cast";
  return null;
}

function unwrapParens(node: ts.Expression): ts.Expression {
  let current: ts.Expression = node;
  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

// ---------------------------------------------------------------------------
// Object literals
// ---------------------------------------------------------------------------

/**
 * Convert an object literal. Only `PropertyAssignment` (`{ key: value }`)
 * is fully modeled; shorthand and other forms fall back to property-
 * value pairs whose key text is the source slice and value is an unknown
 * carrying the source. This keeps round-trip safe for `chipAstToTs`.
 */
function convertObjectLiteral(node: ts.ObjectLiteralExpression, ctx: ConvertCtx): ObjectNode {
  const properties: ObjPropNode[] = [];
  for (const prop of node.properties) {
    if (ts.isPropertyAssignment(prop)) {
      properties.push({
        id: "",
        kind: "objProp",
        key: propertyNameText(prop.name),
        computed: ts.isComputedPropertyName(prop.name),
        value: convertExpression(prop.initializer, ctx),
        range: rangeOf(prop, ctx.sf),
      });
      continue;
    }
    if (ts.isShorthandPropertyAssignment(prop)) {
      // Shorthand: `{ x }` is equivalent to `{ x: x }`. Model the value
      // as a binding identifier so the chip view doesn't show a hole.
      // Documented heuristic: round-trip via chipAstToTs (PR 7) will
      // re-emit the long form `x: x`. That's a benign canonicalization
      // — the value is identical.
      const text = prop.name.text;
      properties.push({
        id: "",
        kind: "objProp",
        key: text,
        computed: false,
        value: {
          id: "",
          kind: "binding",
          text,
          range: rangeOf(prop.name, ctx.sf),
        },
        range: rangeOf(prop, ctx.sf),
      });
      continue;
    }
    // SpreadAssignment, MethodDeclaration, GetAccessor, SetAccessor —
    // model as a property whose value is an unknown carrying the verbatim
    // source. The key uses a synthetic name so it doesn't collide with
    // real keys.
    const range = rangeOf(prop, ctx.sf);
    properties.push({
      id: "",
      kind: "objProp",
      key: `__unknown_${String(range.start)}__`,
      computed: false,
      value: unknownFromNode(
        prop,
        `unsupported object-literal element: ${ts.SyntaxKind[prop.kind]}`,
        ctx,
      ),
      range,
    });
  }
  return {
    id: "",
    kind: "object",
    groupId: groupIdFor(node),
    properties,
    range: rangeOf(node, ctx.sf),
  };
}

function propertyNameText(name: ts.PropertyName): string {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name)) return name.text;
  if (ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) return name.expression.getText();
  // PrivateIdentifier — unusual in object literals; fall through to source.
  return name.getText();
}

// ---------------------------------------------------------------------------
// Group ids
// ---------------------------------------------------------------------------

/**
 * Construct a `groupId` for a structural-group node (paren, call, macro,
 * arrow, array, object, builtin, iife). The id needs to be unique within
 * the chip-AST for the renderer's hover-pair logic, and stable for a
 * given source position.
 *
 * We derive it from the originating node's source range, prefixed with
 * `"g"`. Position is unique within one parse because TS gives every node
 * distinct offsets; the prefix avoids confusion with chip-ids (which start
 * with `$`).
 */
function groupIdFor(node: ts.Node): string {
  return `g:${String(node.getStart())}:${String(node.getEnd())}`;
}
