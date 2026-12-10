/** Presence-aware lowering for declared optional map fields.
 *
 * An omitted field reads as `undefined` in JavaScript but raises in CEL.
 * Callers must branch on presence at the operation that consumes the value.
 */
import ts from "typescript";
import { type Fragment, compose, frag, wrap } from "../sourcemap.js";
import { DIAGNOSTIC_CODES } from "../diagnostics.js";
import type { EmitContext } from "./types.js";
import { diag, isContextParamReference, isValidCelIdentifier, locOf } from "./utils.js";
import { emit } from "./emit.js";

/** A static optional access and its CEL-safe presence predicate. */
export interface OptionalField {
  readonly access: ts.PropertyAccessExpression | ts.ElementAccessExpression;
  readonly receiver: ts.Expression;
  readonly name: string;
  readonly topLevel: boolean;
}

/** Only a declared optional property can be absent on a well-typed record. */
export function optionalField(expression: ts.Expression, ctx: EmitContext, allowChain = false): OptionalField | null {
  let node = expression;
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return null;
  // A chain needs receiver guards before its final field presence test.
  if (!allowChain && node.flags & ts.NodeFlags.OptionalChain) return null;
  const name = ts.isPropertyAccessExpression(node)
    ? node.name.text
    : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
  if (name === null) return null;
  const receiverType = ctx.checker.getNonNullableType(ctx.checker.getTypeAtLocation(node.expression));
  const symbol = ctx.checker.getPropertyOfType(receiverType, name);
  if (!symbol || !(symbol.flags & ts.SymbolFlags.Optional)) return null;
  return { access: node, receiver: node.expression, name, topLevel: isContextParamReference(node.expression, ctx) };
}

/** A top-level field has no CEL presence predicate, even when destructured. */
export function rejectTopLevelOptional(field: OptionalField, ctx: EmitContext): boolean {
  if (!field.topLevel) return false;
  ctx.diagnostics.push(diag(DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
    `Optional top-level context field \`${field.name}\` cannot be read safely: CEL has no has() test for a bare variable. Put it inside a required record or supply a defined value before evaluation.`, field.access));
  return true;
}

/** `has` accepts identifier selectors only; membership handles other keys. */
export function presenceOf(field: OptionalField, ctx: EmitContext): Fragment {
  const receiver = emit(field.receiver, ctx);
  return isValidCelIdentifier(field.name)
    ? wrap(compose("has(", receiver, ".", field.name, ")"), locOf(field.access), { synthetic: true })
    : wrap(compose(JSON.stringify(field.name), " in ", receiver), locOf(field.access), { synthetic: true });
}

/** Read text is used only inside a branch where presence has been established. */
export function guardedRead(field: OptionalField, ctx: EmitContext): Fragment {
  ctx.optionalReadDepth = (ctx.optionalReadDepth ?? 0) + 1;
  try { return emit(field.access, ctx); }
  finally { ctx.optionalReadDepth = (ctx.optionalReadDepth ?? 1) - 1; }
}

/** A synthetic CEL true/false branch for the absent-field result. */
export function branchOnPresence(field: OptionalField, present: Fragment, absent: string, ctx: EmitContext): Fragment {
  return wrap(compose(presenceOf(field, ctx), " ? ", present, " : ", frag(absent, locOf(field.access), { synthetic: true })), locOf(field.access), { synthetic: true });
}
