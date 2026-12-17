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
}

function declaredResultTypes(zone: CelZone, checker: ts.TypeChecker): DeclaredResultType[] {
  const nodes: ts.TypeNode[] = [];
  const typeArgument = zone.markerCall.typeArguments?.[1];
  if (typeArgument) nodes.push(typeArgument);
  if (zone.arrow.type) nodes.push(zone.arrow.type);
  return nodes.map((node) => ({
    type: checker.getTypeFromTypeNode(node),
    text: node.getText(),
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
  // Branded arithmetic checks by its CEL result, not TypeScript's `number`.
  const brand = brandedArithmeticRelationalFamily(unwrapped, checker);
  if (brand !== null) {
    if (isOpaqueType(declared)) return true;
    return celResultFamilies(checker, declared, new Set())?.has(brand) ?? false;
  }
  return checker.isTypeAssignableTo(checker.getTypeAtLocation(unwrapped), declared);
}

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
