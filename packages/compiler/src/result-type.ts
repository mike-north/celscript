import ts from "typescript";
import { createDiagnostic, DIAGNOSTIC_CODES, type Diagnostic } from "./diagnostics.js";
import type { CelZone } from "./extract.js";
import { isOpaqueType, unwrapParens } from "./recognizers.js";
import {
  brandedArithmeticRelationalFamily,
  celResultFamilies,
} from "./visit/type-semantics.js";

/**
 * Check every value a zone can return against its declared result type.
 * See spec/10-subset.md § Declared result type.
 *
 * The compiler checks this itself instead of forwarding TypeScript's TS2322:
 * TypeScript types branded arithmetic (`Timestamp - Timestamp`) as `number`,
 * but CEL evaluates it to a `duration`, and the check must follow CEL (P1).
 */
export function resultTypeDiagnosticsForZone(
  zone: CelZone,
  checker: ts.TypeChecker,
): Diagnostic[] {
  const declared = declaredResultTypes(zone, checker);
  if (declared.length === 0) return [];

  const diagnostics: Diagnostic[] = [];
  for (const { type, text, node } of declared) {
    if (isErrorType(type)) {
      diagnostics.push(
        createDiagnostic(
          DIAGNOSTIC_CODES.RESULT_TYPE_MISMATCH,
          `The declared result type \`${text}\` does not resolve to a type, so the result cannot be checked. ` +
            "Declare or import it, or use `unknown`.",
          { start: node.getStart(), end: node.getEnd() },
          "error",
        ),
      );
    }
  }
  if (diagnostics.length > 0) return diagnostics;
  for (const returned of returnedExpressions(zone.body)) {
    for (const { type, text } of declared) {
      if (returnedValueMatches(returned, type, checker)) continue;
      const actual = returnedTypeText(returned, checker);
      diagnostics.push(
        createDiagnostic(
          DIAGNOSTIC_CODES.RESULT_TYPE_MISMATCH,
          `This returns \`${actual}\`, but the snippet declares its result type as \`${text}\`. ` +
            "Change the declared result type, or return a value of that type.",
          { start: returned.getStart(), end: returned.getEnd() },
          "error",
        ),
      );
    }
  }
  return diagnostics;
}

interface DeclaredResultType {
  readonly type: ts.Type;
  readonly text: string;
  readonly node: ts.TypeNode;
}

/** TypeScript's error type: what an unresolved type name checks as. */
function isErrorType(type: ts.Type): boolean {
  return (
    (type.flags & ts.TypeFlags.Any) !== 0 &&
    (type as ts.Type & { intrinsicName?: string }).intrinsicName === "error"
  );
}

function declaredResultTypes(zone: CelZone, checker: ts.TypeChecker): DeclaredResultType[] {
  const nodes: ts.TypeNode[] = [];
  const typeArgument = zone.markerCall.typeArguments?.[1];
  if (typeArgument) nodes.push(typeArgument);
  if (zone.arrow.type) nodes.push(zone.arrow.type);
  return nodes.map((node) => ({
    type: checker.getTypeFromTypeNode(node),
    text: node.getText(),
    node,
  }));
}

/**
 * The snippet's own return values: a concise body, or each `return` of a
 * block body. Returns inside nested functions (callbacks, IIFEs) belong to
 * those functions, not to the snippet.
 */
function returnedExpressions(body: ts.Node): ts.Expression[] {
  if (!ts.isBlock(body)) return [body as ts.Expression];
  const found: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) {
      if (node.expression) found.push(node.expression);
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return found;
}

function returnedValueMatches(
  expr: ts.Expression,
  declared: ts.Type,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
): boolean {
  const unwrapped = unwrapParens(expr);
  if (ts.isConditionalExpression(unwrapped)) {
    return (
      returnedValueMatches(unwrapped.whenTrue, declared, checker, seen) &&
      returnedValueMatches(unwrapped.whenFalse, declared, checker, seen)
    );
  }
  const initializer = unannotatedConstInitializer(unwrapped, checker);
  if (initializer && !seen.has(initializer)) {
    seen.add(initializer);
    return returnedValueMatches(initializer, declared, checker, seen);
  }
  if (isOpaqueType(declared)) return true;
  const declaredFamilies = celResultFamilies(checker, declared, new Set());
  // Branded arithmetic checks by its CEL result, not TypeScript's
  // `number`/`string`.
  const brand = brandedArithmeticRelationalFamily(unwrapped, checker);
  if (brand !== null) return declaredFamilies?.has(brand) ?? false;
  const returnedType = checker.getTypeAtLocation(unwrapped);
  if (!checker.isTypeAssignableTo(returnedType, declared)) return false;
  // A branded value is a `string` to TypeScript but a timestamp, duration
  // or bytes value in CEL, so it only satisfies a declared type that
  // admits that CEL type.
  const returnedFamilies = celResultFamilies(checker, returnedType, new Set());
  if (returnedFamilies === null || declaredFamilies === null) return true;
  for (const family of BRANDED_FAMILIES) {
    if (returnedFamilies.has(family) && !declaredFamilies.has(family)) return false;
  }
  return true;
}

const BRANDED_FAMILIES = ["timestamp", "duration", "bytes"] as const;

const BRAND_TYPE_NAMES = {
  timestamp: "Timestamp",
  duration: "Duration",
  bytes: "Bytes",
} as const;

function returnedTypeText(
  expr: ts.Expression,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
): string {
  const unwrapped = unwrapParens(expr);
  if (ts.isConditionalExpression(unwrapped)) {
    const arms = [
      returnedTypeText(unwrapped.whenTrue, checker, seen),
      returnedTypeText(unwrapped.whenFalse, checker, seen),
    ];
    return [...new Set(arms)].join(" | ");
  }
  const initializer = unannotatedConstInitializer(unwrapped, checker);
  if (initializer && !seen.has(initializer)) {
    seen.add(initializer);
    return returnedTypeText(initializer, checker, seen);
  }
  const brand = brandedArithmeticRelationalFamily(unwrapped, checker);
  if (brand !== null) return BRAND_TYPE_NAMES[brand];
  return checker.typeToString(checker.getTypeAtLocation(expr));
}

/**
 * For a reference to a `const` with no type annotation, the initializer it
 * names. TypeScript widens `const x = t1 - t2` to `number`, so the check
 * follows the binding to see the branded arithmetic CEL evaluates.
 */
function unannotatedConstInitializer(
  expr: ts.Expression,
  checker: ts.TypeChecker,
): ts.Expression | undefined {
  if (!ts.isIdentifier(expr)) return undefined;
  const declaration = checker.getSymbolAtLocation(expr)?.valueDeclaration;
  if (
    !declaration ||
    !ts.isVariableDeclaration(declaration) ||
    !ts.isIdentifier(declaration.name) ||
    declaration.type ||
    !declaration.initializer ||
    !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)
  ) {
    return undefined;
  }
  return declaration.initializer;
}
