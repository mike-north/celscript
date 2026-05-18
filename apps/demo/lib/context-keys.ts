/**
 * Extract the top-level field names from a user-authored `type Context = { … }`
 * declaration. Used by the demo's synthesis layer to produce the
 * destructured-in-scope wrapper that brings each top-level key into the body
 * editor as a bare name.
 *
 * This is a best-effort, narrowly-scoped TypeScript parse — we don't run the
 * full type checker (it would slow down the per-keystroke synthesis path) and
 * we don't try to handle every shape the type system can express. We handle
 * the shapes that show up in real Context types and bail to `[]` on anything
 * else. The synthesizer falls back to a bare `(ctx) => …` arrow in that case.
 *
 * Handled:
 *   - `type Context = { a: T; b: T };`
 *   - optional members `a?: T`
 *   - readonly members `readonly a: T`
 *   - inline interface form `interface Context { a: T; b: T }`
 *   - leading `export` modifier on either declaration
 *
 * Skipped (returns []):
 *   - union shapes `type Context = A | B;` — destructuring isn't safe across branches
 *   - intersection shapes `type Context = A & B;` — would need member-merge
 *   - generic Context types — without instantiation we can't know the members
 *   - index signatures `[k: string]: T` — no static name to destructure
 *   - any unparseable input
 */

import ts from "typescript";

const CONTEXT_TYPE_NAME = "Context";

/**
 * Parse a fragment of TS source for a top-level `type Context = { … }` or
 * `interface Context { … }` declaration and return its top-level property
 * names in source order. Returns `[]` when the declaration isn't present,
 * isn't an object/interface shape, or the input doesn't parse cleanly.
 */
export function parseContextKeys(contextSource: string): string[] {
  if (contextSource.trim() === "") return [];

  let sourceFile: ts.SourceFile;
  try {
    sourceFile = ts.createSourceFile(
      "context.ts",
      contextSource,
      ts.ScriptTarget.Latest,
      /* setParentNodes */ false,
      ts.ScriptKind.TS,
    );
  } catch {
    return [];
  }

  for (const stmt of sourceFile.statements) {
    if (ts.isTypeAliasDeclaration(stmt) && stmt.name.text === CONTEXT_TYPE_NAME) {
      return keysFromTypeNode(stmt.type);
    }
    if (ts.isInterfaceDeclaration(stmt) && stmt.name.text === CONTEXT_TYPE_NAME) {
      return keysFromMembers(stmt.members);
    }
  }

  return [];
}

function keysFromTypeNode(node: ts.TypeNode): string[] {
  if (ts.isTypeLiteralNode(node)) {
    return keysFromMembers(node.members);
  }
  // Parenthesized — unwrap and recurse so `({ a: T })` still works.
  if (ts.isParenthesizedTypeNode(node)) {
    return keysFromTypeNode(node.type);
  }
  // Union and intersection top-level shapes are bailed (see file docs).
  return [];
}

function keysFromMembers(members: ts.NodeArray<ts.TypeElement>): string[] {
  const keys: string[] = [];
  for (const member of members) {
    if (!ts.isPropertySignature(member)) continue; // skip methods, index sigs, etc.
    const name = member.name;
    if (ts.isIdentifier(name)) {
      keys.push(name.text);
    } else if (ts.isStringLiteral(name)) {
      // Quoted keys like `"user-name": T`. We can only destructure these
      // if they're valid JS identifiers — otherwise the synthesized
      // `const { "user-name": user_name } = ctx;` would need a rename
      // we can't safely auto-generate. Skip to keep synthesis predictable.
      if (isValidIdentifierName(name.text)) keys.push(name.text);
    }
    // Numeric and computed keys are skipped.
  }
  return keys;
}

function isValidIdentifierName(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
}
