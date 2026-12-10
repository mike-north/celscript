/** Presence-aware lowering for declared optional map fields.
 *
 * An omitted field reads as `undefined` in JavaScript but raises in CEL.
 * Callers must branch on presence at the operation that consumes the value.
 */
import ts from "typescript";
import { type Fragment, compose, wrap } from "../sourcemap.js";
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

/** `undefined` in a union is the flow signal that a declared key may be absent. */
function includesUndefined(type: ts.Type): boolean {
  return type.isUnion()
    ? type.types.some(includesUndefined)
    : (type.flags & ts.TypeFlags.Undefined) !== 0;
}

/** A declared optional property needs a guard until flow analysis proves presence. */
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
  // An optional declaration can omit `undefined` when exact optional property
  // types are enabled. Only remove the presence guard when the declaration
  // itself includes `undefined` and flow analysis removes it at this read.
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
  const declaredType = declaration
    ? ctx.checker.getTypeOfSymbolAtLocation(symbol, declaration)
    : null;
  const flowType = ctx.checker.getTypeAtLocation(node);
  if (declaredType && includesUndefined(declaredType) && !includesUndefined(flowType)) {
    return null;
  }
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
  return presenceOnReceiver(field, emit(field.receiver, ctx));
}

/** A chain can substitute a bound receiver while retaining the same static field name. */
export function presenceOnReceiver(field: OptionalField, receiver: Fragment): Fragment {
  return isValidCelIdentifier(field.name)
    ? wrap(compose("has(", receiver, ".", field.name, ")"), locOf(field.access), { synthetic: true })
    : wrap(compose(JSON.stringify(field.name), " in ", receiver), locOf(field.access), { synthetic: true });
}

/** Negation must group membership because CEL parses a bare `!"key" in map` as `(!"key") in map`. */
export function absenceOf(field: OptionalField, ctx: EmitContext): Fragment {
  return absenceOnReceiver(field, emit(field.receiver, ctx));
}

/** Test absence against the receiver actually emitted by a fused chain. */
export function absenceOnReceiver(field: OptionalField, receiver: Fragment): Fragment {
  const presence = presenceOnReceiver(field, receiver);
  return isValidCelIdentifier(field.name)
    ? compose("!", presence)
    : compose("!(", presence, ")");
}

/** Read text is used only inside a branch where presence has been established. */
export function guardedRead(field: OptionalField, ctx: EmitContext): Fragment {
  ctx.optionalReadDepth = (ctx.optionalReadDepth ?? 0) + 1;
  try { return emit(field.access, ctx); }
  finally { ctx.optionalReadDepth = (ctx.optionalReadDepth ?? 1) - 1; }
}
