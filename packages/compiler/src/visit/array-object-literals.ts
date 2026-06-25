import ts from "typescript";
import {
  DIAGNOSTIC_CODES,
} from "../diagnostics.js";
import {
  type Fragment,
  EMPTY_FRAGMENT,
  compose,
  frag,
  wrap,
} from "../sourcemap.js";
import type {
  EmitContext,
} from "./types.js";
import {
  diag,
  locOf,
  requireCelRepresentableText,
} from "./utils.js";
import {
  typeHasListMethodSemanticsType,
  typeHasObjectSpreadSemanticsType,
} from "./type-semantics.js";
import {
  emit,
  interleaveJoin,
} from "./emit.js";

/**
 * Lower an array literal with optional spread elements.
 *
 * Walks elements and groups them into segments:
 *  - A run of non-spread elements becomes a `lit` segment, emitted as `[…]`
 *  - A spread of an array LITERAL is statically inlined into the surrounding
 *    `lit` segment (recursively, so `[1, ...[2, ...[3]]]` flattens cleanly)
 *  - A spread of a VARIABLE becomes its own `spread` segment, emitted as-is
 *
 * Segments are joined with CEL `+` (which concatenates lists). Multi-segment
 * results are parenthesised so the output composes safely with postfix
 * operators (`[…][0]`, `.method()`, etc.) without precedence surprises.
 */
export function emitArrayLiteral(node: ts.ArrayLiteralExpression, ctx: EmitContext): Fragment {
  type Segment = { kind: "lit"; items: Fragment[] } | { kind: "spread"; expr: Fragment };
  const segments: Segment[] = [];
  let litItems: Fragment[] = [];

  const flush = (): void => {
    if (litItems.length > 0) {
      segments.push({ kind: "lit", items: litItems });
      litItems = [];
    }
  };

  const walk = (elements: ts.NodeArray<ts.Expression>): boolean => {
    for (const el of elements) {
      if (ts.isSpreadElement(el)) {
        if (ts.isArrayLiteralExpression(el.expression)) {
          if (!walk(el.expression.elements)) return false;
        } else {
          if (!validateArraySpreadExpression(el, ctx)) return false;
          flush();
          segments.push({ kind: "spread", expr: emit(el.expression, ctx) });
        }
      } else {
        litItems.push(emit(el, ctx));
      }
    }
    return true;
  };

  if (!walk(node.elements)) return EMPTY_FRAGMENT;
  flush();

  if (segments.length === 0) return frag("[]", locOf(node));
  if (segments.length === 1) {
    const only = segments[0];
    if (!only) return frag("[]", locOf(node));
    if (only.kind === "lit") {
      return wrap(
        compose("[", interleaveJoin(only.items, ", "), "]"),
        locOf(node),
      );
    }
    return only.expr;
  }
  const segFrags = segments.map((s): Fragment =>
    s.kind === "lit"
      ? compose("[", interleaveJoin(s.items, ", "), "]")
      : s.expr,
  );
  return wrap(
    compose("(", interleaveJoin(segFrags, " + "), ")"),
    locOf(node),
  );
}

/**
 * Lower an object literal with optional spread (`...obj`) properties.
 *
 * Mirrors the array-literal logic: runs of `key: value` properties become
 * `lit` segments, spread of an object literal recurses, spread of a variable
 * becomes its own segment. CEL `+` merges maps with right-side-wins on
 * conflicting keys — same as JS object-spread semantics. Multi-segment
 * outputs are parenthesised for safe composition.
 */
export function emitObjectLiteral(node: ts.ObjectLiteralExpression, ctx: EmitContext): Fragment {
  type Segment = { kind: "lit"; entries: Fragment[] } | { kind: "spread"; expr: Fragment };
  const segments: Segment[] = [];
  let litEntries: Fragment[] = [];

  const flush = (): void => {
    if (litEntries.length > 0) {
      segments.push({ kind: "lit", entries: litEntries });
      litEntries = [];
    }
  };

  const walk = (properties: ts.NodeArray<ts.ObjectLiteralElementLike>): boolean => {
    for (const prop of properties) {
      if (ts.isSpreadAssignment(prop)) {
        if (ts.isObjectLiteralExpression(prop.expression)) {
          if (!walk(prop.expression.properties)) return false;
        } else {
          if (!validateObjectSpreadAssignment(prop, ctx)) return false;
          flush();
          segments.push({ kind: "spread", expr: emit(prop.expression, ctx) });
        }
      } else if (ts.isPropertyAssignment(prop)) {
        const key = emitObjectLiteralKey(prop.name, ctx);
        if (key !== null) {
          litEntries.push(compose(key, ": ", emit(prop.initializer, ctx)));
        }
      } else {
        ctx.diagnostics.push(
          diag(
            DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
            "Only `key: value` properties and `...spread` are allowed in object literals.",
            prop
          )
        );
      }
    }
    return true;
  };

  if (!walk(node.properties)) return EMPTY_FRAGMENT;
  flush();

  if (segments.length === 0) return frag("{}", locOf(node));
  if (segments.length === 1) {
    const only = segments[0];
    if (!only) return frag("{}", locOf(node));
    if (only.kind === "lit") {
      return wrap(
        compose("{", interleaveJoin(only.entries, ", "), "}"),
        locOf(node),
      );
    }
    return only.expr;
  }
  const segFrags = segments.map((s): Fragment =>
    s.kind === "lit"
      ? compose("{", interleaveJoin(s.entries, ", "), "}")
      : s.expr,
  );
  return wrap(
    compose("(", interleaveJoin(segFrags, " + "), ")"),
    locOf(node),
  );
}

export function validateArraySpreadExpression(el: ts.SpreadElement, ctx: EmitContext): boolean {
  const t = ctx.checker.getTypeAtLocation(el.expression);
  if (typeHasListMethodSemanticsType(ctx.checker, t, new Set())) return true;
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "Array spread requires a statically list-like receiver in celscript. JavaScript can spread other iterables such as strings, but CEL list concatenation only preserves array/list semantics.",
      el,
    ),
  );
  return false;
}

export function validateObjectSpreadAssignment(prop: ts.SpreadAssignment, ctx: EmitContext): boolean {
  const t = ctx.checker.getTypeAtLocation(prop.expression);
  if (typeHasObjectSpreadSemanticsType(ctx.checker, t, new Set())) return true;
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "Object spread requires a statically map/object-shaped receiver in celscript. JavaScript can spread arrays into numeric keys, but CEL map merge only preserves object/map spread semantics.",
      prop,
    ),
  );
  return false;
}

/**
 * Emit a CEL map key for a JS object-literal property assignment.
 *
 * JavaScript coerces identifier, string, and numeric object-literal property
 * names to strings; CEL map keys are typed values, so `1: v` must become the
 * string key `"1"`, not the int key `1`. Computed property names are rejected
 * because their runtime coercion has no static CEL map-literal equivalent.
 */
export function emitObjectLiteralKey(
  name: ts.PropertyName,
  ctx: EmitContext,
): Fragment | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
    if (name.text === "__proto__") {
      ctx.diagnostics.push(
        diag(
          DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
          "`__proto__` object-literal keys aren't supported. Non-computed `__proto__: value` has special JavaScript object-literal semantics that can mutate the prototype instead of creating a normal data property, while CEL map literals only create entries.",
          name,
        ),
      );
      return null;
    }
    if (!requireCelRepresentableText(name.text, name, ctx)) return null;
    return frag(JSON.stringify(name.text), locOf(name));
  }
  if (ts.isNumericLiteral(name)) {
    return frag(JSON.stringify(name.text), locOf(name));
  }
  ctx.diagnostics.push(
    diag(
      DIAGNOSTIC_CODES.DISALLOWED_SYNTAX,
      "Computed object-literal keys aren't supported — CEL map literal keys must be static.",
      name
    )
  );
  return null;
}
