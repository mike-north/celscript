/**
 * Shared recognizer predicates — the type-dispatch decisions the emitter
 * uses (spec/20-lowering.md § 20.4 .includes dispatch, § 20.3 Object.keys,
 * § Time and bytes). Exported so the explain walker classifies receivers
 * identically to the emitter.
 *
 * @see spec/20-lowering.md
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  createZoneProgram,
  isAssignableToString,
  isBrandedType,
  isOpaqueType,
  typeAllowsBooleanCondition,
  typeHasKnownListSemantics,
  typeHasObjectKeysReceiverSemantics,
  typeHasStringLengthSemantics,
} from "./index.js";

function zoneWith(contextType: string, body: string) {
  const src = `import { expr, type Timestamp } from "@mike-north/celscript-core";\ntype Context = ${contextType};\nexport default expr<Context>((ctx) => ${body});`;
  const zp = createZoneProgram(src);
  if (zp.zones.length !== 1) throw new Error("expected one zone");
  return zp;
}

/** Finds the first expression node whose source text matches exactly. */
function findExpr(
  zp: ReturnType<typeof zoneWith>,
  text: string,
): ts.Expression {
  let found: ts.Expression | undefined;
  const visit = (n: ts.Node): void => {
    if (
      !found &&
      (ts.isPropertyAccessExpression(n) ||
        ts.isIdentifier(n) ||
        ts.isCallExpression(n)) &&
      n.getText() === text
    ) {
      found = n;
    }
    n.forEachChild(visit);
  };
  visit(zp.sourceFile);
  if (!found) throw new Error(`expression not found: ${text}`);
  return found;
}

describe("recognizers", () => {
  // spec/20-lowering.md § 20.4 — .includes dispatch: string receiver
  describe("isAssignableToString / typeHasKnownListSemantics (string receiver)", () => {
    it("string field: isAssignableToString is true", () => {
      const zp = zoneWith(
        "{ name: string }",
        'ctx.name.includes("a")',
      );
      const nameNode = findExpr(zp, "ctx.name");
      const t = zp.checker.getTypeAtLocation(nameNode);
      expect(isAssignableToString(t)).toBe(true);
    });

    it("string field: typeHasKnownListSemantics is false", () => {
      const zp = zoneWith(
        "{ name: string }",
        'ctx.name.includes("a")',
      );
      const nameNode = findExpr(zp, "ctx.name");
      expect(typeHasKnownListSemantics(zp.checker, nameNode)).toBe(false);
    });
  });

  // spec/20-lowering.md § 20.4 — .includes dispatch: array receiver
  describe("typeHasKnownListSemantics / isAssignableToString (array receiver)", () => {
    it("readonly string[] field: typeHasKnownListSemantics is true", () => {
      const zp = zoneWith(
        '{ roles: readonly string[] }',
        'ctx.roles.includes("a")',
      );
      const rolesNode = findExpr(zp, "ctx.roles");
      expect(typeHasKnownListSemantics(zp.checker, rolesNode)).toBe(true);
    });

    it("readonly string[] field: isAssignableToString is false", () => {
      const zp = zoneWith(
        '{ roles: readonly string[] }',
        'ctx.roles.includes("a")',
      );
      const rolesNode = findExpr(zp, "ctx.roles");
      const t = zp.checker.getTypeAtLocation(rolesNode);
      expect(isAssignableToString(t)).toBe(false);
    });
  });

  // spec/20-lowering.md § 20.3 — Object.keys map receiver
  describe("typeHasObjectKeysReceiverSemantics (map receiver)", () => {
    it("Record<string, boolean> field: typeHasObjectKeysReceiverSemantics is true", () => {
      const zp = zoneWith(
        '{ flags: Record<string, boolean> }',
        'Object.keys(ctx.flags).includes("x")',
      );
      const flagsNode = findExpr(zp, "ctx.flags");
      expect(typeHasObjectKeysReceiverSemantics(zp.checker, flagsNode)).toBe(
        true,
      );
    });
  });

  // spec/20-lowering.md § Time and bytes — branded Timestamp type
  describe("isBrandedType (Timestamp)", () => {
    it("Timestamp field: isBrandedType('Timestamp') is true", () => {
      const zp = zoneWith(
        "{ when: Timestamp }",
        "ctx.when < ctx.when",
      );
      const whenNode = findExpr(zp, "ctx.when");
      const t = zp.checker.getTypeAtLocation(whenNode);
      expect(isBrandedType(t, "Timestamp")).toBe(true);
    });
  });

  // isOpaqueType: unknown fields
  describe("isOpaqueType (unknown field)", () => {
    it("unknown field: isOpaqueType is true", () => {
      // ctx.x === ctx.y uses unknown fields — we only need the checker to
      // resolve the type, not for the expression to compile cleanly to CEL.
      const zp = zoneWith(
        "{ x: unknown; y: unknown }",
        "ctx.x === ctx.y",
      );
      const xNode = findExpr(zp, "ctx.x");
      const t = zp.checker.getTypeAtLocation(xNode);
      expect(isOpaqueType(t)).toBe(true);
    });
  });

  // spec/20-lowering.md § Time and bytes — isBrandedType negative cases
  describe("isBrandedType negative cases", () => {
    // A plain string field is NOT a branded Timestamp.
    it("plain string field: isBrandedType('Timestamp') is false", () => {
      const zp = zoneWith(
        "{ s: string }",
        "ctx.s === ctx.s",
      );
      const sNode = findExpr(zp, "ctx.s");
      const t = zp.checker.getTypeAtLocation(sNode);
      expect(isBrandedType(t, "Timestamp")).toBe(false);
    });

    // A union with even one non-branded branch disqualifies the whole type.
    // spec/20-lowering.md § Time and bytes: "every branch must be the branded type"
    it("Timestamp | string union: isBrandedType('Timestamp') is false", () => {
      // Use a helper type alias in the source to form the union.
      const src = [
        `import { expr, type Timestamp } from "@mike-north/celscript-core";`,
        `type Mixed = Timestamp | string;`,
        `type Context = { when: Mixed };`,
        `export default expr<Context>((ctx) => ctx.when === ctx.when);`,
      ].join("\n");
      const zp = createZoneProgram(src);
      const whenNode = findExpr(zp, "ctx.when");
      const t = zp.checker.getTypeAtLocation(whenNode);
      expect(isBrandedType(t, "Timestamp")).toBe(false);
    });
  });

  // spec/20-lowering.md § 20.2 Operators — typeAllowsBooleanCondition
  describe("typeAllowsBooleanCondition", () => {
    it("boolean field: typeAllowsBooleanCondition is true", () => {
      const zp = zoneWith(
        "{ a: boolean }",
        "ctx.a === true",
      );
      const aNode = findExpr(zp, "ctx.a");
      expect(typeAllowsBooleanCondition(zp.checker, aNode)).toBe(true);
    });

    it("number field: typeAllowsBooleanCondition is false", () => {
      const zp = zoneWith(
        "{ n: number }",
        "ctx.n === 0",
      );
      const nNode = findExpr(zp, "ctx.n");
      expect(typeAllowsBooleanCondition(zp.checker, nNode)).toBe(false);
    });
  });

  // spec/20-lowering.md § 20.4 Method calls — typeHasStringLengthSemantics
  describe("typeHasStringLengthSemantics", () => {
    it("string field receiver: typeHasStringLengthSemantics is true", () => {
      const zp = zoneWith(
        "{ s: string }",
        "ctx.s.length === 0",
      );
      const sNode = findExpr(zp, "ctx.s");
      expect(typeHasStringLengthSemantics(zp.checker, sNode)).toBe(true);
    });

    it("string[] field receiver: typeHasStringLengthSemantics is false", () => {
      const zp = zoneWith(
        "{ r: string[] }",
        "ctx.r.length === 0",
      );
      const rNode = findExpr(zp, "ctx.r");
      expect(typeHasStringLengthSemantics(zp.checker, rNode)).toBe(false);
    });
  });
});
