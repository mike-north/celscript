import { describe, expect, it } from "vitest";
import { analyze, type DecisionNode } from "./index.js";

function tree(source: string): DecisionNode {
  const result = analyze(
    `import { expr } from "@mike-north/celscript-core";\nexport default expr((ctx) => ${source});`
  );
  if (!result.tree) throw new Error("no zone found");
  return result.tree;
}

describe("analyze — leaves", () => {
  it("a non-branching expression is a single leaf", () => {
    const t = tree("ctx.user.role");
    expect(t.kind).toBe("leaf");
    if (t.kind === "leaf") {
      expect(t.expression).toBe("user.role");
    }
  });
});

describe("analyze — ternaries", () => {
  it("a single ternary is a single branch with two leaves", () => {
    const t = tree("ctx.a ? 1 : 2");
    expect(t.kind).toBe("branch");
    if (t.kind !== "branch") return;
    expect(t.condition).toBe("a");
    expect(t.whenTrue.kind).toBe("leaf");
    expect(t.whenFalse.kind).toBe("leaf");
  });
  it("nested ternaries nest as branches", () => {
    const t = tree("ctx.a ? (ctx.b ? 1 : 2) : 3");
    expect(t.kind).toBe("branch");
    if (t.kind !== "branch") return;
    expect(t.whenTrue.kind).toBe("branch");
    expect(t.whenFalse.kind).toBe("leaf");
  });
});

describe("analyze — short-circuit operators", () => {
  it("&& produces a branch with literal-false on the right", () => {
    const t = tree("ctx.a && ctx.b");
    expect(t.kind).toBe("branch");
    if (t.kind !== "branch") return;
    expect(t.condition).toBe("a");
    expect(t.whenTrue.kind).toBe("leaf");
    expect(t.whenFalse.kind).toBe("leaf");
    if (t.whenFalse.kind === "leaf") {
      expect(t.whenFalse.expression).toBe("false");
    }
  });
  it("|| produces a branch with literal-true on the left", () => {
    const t = tree("ctx.a || ctx.b");
    expect(t.kind).toBe("branch");
    if (t.kind !== "branch") return;
    if (t.whenTrue.kind === "leaf") {
      expect(t.whenTrue.expression).toBe("true");
    }
  });
});

describe("analyze — macro callbacks expand into quantifier nodes", () => {
  it("`.some(r => r === 'admin')` becomes a quantifier with a leaf body", () => {
    const t = tree("ctx.roles.some(r => r === 'admin')");
    expect(t.kind).toBe("quantifier");
    if (t.kind !== "quantifier") return;
    expect(t.macro).toBe("some");
    expect(t.iterable).toBe("roles");
    expect(t.param).toBe("r");
    expect(t.body.kind).toBe("leaf");
    if (t.body.kind !== "leaf") return;
    expect(t.body.expression).toBe("r === 'admin'");
  });
  it("`.every(r => r.x === \"a\" || r.y === \"b\")` exposes the inner `||` branching", () => {
    const t = tree(
      `ctx.resources.every(r => r.visibility === "public" || r.owner === ctx.user.id)`
    );
    expect(t.kind).toBe("quantifier");
    if (t.kind !== "quantifier") return;
    expect(t.macro).toBe("every");
    expect(t.iterable).toBe("resources");
    expect(t.body.kind).toBe("branch");
    if (t.body.kind !== "branch") return;
    expect(t.body.condition).toBe('r.visibility === "public"');
    // The right-hand side of `||` becomes a leaf with ctx-stripped form.
    expect(t.body.whenFalse.kind).toBe("leaf");
    if (t.body.whenFalse.kind !== "leaf") return;
    expect(t.body.whenFalse.expression).toBe("r.owner === user.id");
  });
  it("nests quantifiers with branches that contain them", () => {
    // Outer ternary, then a `.some` macro on the true side.
    const t = tree(
      `ctx.admin ? ctx.roles.some(r => r === "admin") : false`
    );
    expect(t.kind).toBe("branch");
    if (t.kind !== "branch") return;
    expect(t.whenTrue.kind).toBe("quantifier");
  });
  it("strips ctx prefix from outer references inside the callback body", () => {
    // `ctx.user.id` inside the callback should render as `user.id`, not `ctx.user.id`.
    const t = tree(
      `ctx.resources.some(r => r.owner === ctx.user.id)`
    );
    expect(t.kind).toBe("quantifier");
    if (t.kind !== "quantifier") return;
    expect(t.body.kind).toBe("leaf");
    if (t.body.kind !== "leaf") return;
    expect(t.body.expression).toBe("r.owner === user.id");
  });
});

function treeFromBlock(body: string): DecisionNode {
  const result = analyze(
    `import { expr } from "@mike-north/celscript-core";\nexport default expr((ctx) => {\n${body}\n});`
  );
  if (!result.tree) throw new Error("no zone found");
  return result.tree;
}

describe("analyze — switch with literal labels", () => {
  it("builds a left-leaning branch chain on `discr === label` checks", () => {
    const t = treeFromBlock(
      `switch (ctx.role) {\n` +
        `  case "admin": return true;\n` +
        `  case "guest": return false;\n` +
        `  default: return ctx.fallback;\n` +
        `}`
    );
    expect(t.kind).toBe("branch");
    if (t.kind !== "branch") return;
    expect(t.condition).toBe('role === "admin"');
    expect(t.whenTrue.kind).toBe("leaf");
    expect(t.whenFalse.kind).toBe("branch");
    if (t.whenFalse.kind !== "branch") return;
    expect(t.whenFalse.condition).toBe('role === "guest"');
    expect(t.whenFalse.whenFalse.kind).toBe("leaf");
    if (t.whenFalse.whenFalse.kind === "leaf") {
      expect(t.whenFalse.whenFalse.expression).toBe("fallback");
    }
  });
});

describe("analyze — switch with fallthrough (#2)", () => {
  it("ORs the per-label tests into a single branch condition", () => {
    // `case "admin": case "editor": return true;` collapses to one
    // branch whose condition is `(role === "admin" || role === "editor")`.
    const t = treeFromBlock(
      `switch (ctx.role) {\n` +
        `  case "admin":\n` +
        `  case "editor":\n` +
        `    return true;\n` +
        `  case "guest": return false;\n` +
        `  default: return ctx.fallback;\n` +
        `}`,
    );
    expect(t.kind).toBe("branch");
    if (t.kind !== "branch") return;
    expect(t.condition).toBe('(role === "admin" || role === "editor")');
    expect(t.whenFalse.kind).toBe("branch");
    if (t.whenFalse.kind !== "branch") return;
    // Single-label arms are unchanged — no paren wrap.
    expect(t.whenFalse.condition).toBe('role === "guest"');
  });

  it("renders an opaque leaf when a `case` falls through into `default`", () => {
    // Matches the compiler's CEL015 rejection — the visualization stays
    // meaningful (and clearly broken) without crashing.
    const t = treeFromBlock(
      `switch (ctx.role) {\n` +
        `  case "admin":\n` +
        `  default: return true;\n` +
        `}`,
    );
    expect(t.kind).toBe("leaf");
    if (t.kind === "leaf") {
      expect(t.expression).toContain("fallthrough");
    }
  });
});

describe("analyze — switch (true) rule chain", () => {
  it("builds a branch per case predicate (no `discr === ...` wrap)", () => {
    const t = treeFromBlock(
      `switch (true) {\n` +
        `  case ctx.user.role === "admin": return true;\n` +
        `  case ctx.action.type === "read": return !ctx.action.sensitive;\n` +
        `  default: return false;\n` +
        `}`
    );
    expect(t.kind).toBe("branch");
    if (t.kind !== "branch") return;
    expect(t.condition).toBe('user.role === "admin"');
    expect(t.whenFalse.kind).toBe("branch");
    if (t.whenFalse.kind !== "branch") return;
    expect(t.whenFalse.condition).toBe('action.type === "read"');
  });
});

describe("analyze — leading const declarations expand into binding scopes", () => {
  it("wraps a trailing return in a binding scope", () => {
    const t = treeFromBlock(
      `const isAdmin = ctx.role === "admin";\n` +
        `return isAdmin ? true : ctx.fallback;`
    );
    expect(t.kind).toBe("binding");
    if (t.kind !== "binding") return;
    expect(t.name).toBe("isAdmin");
    expect(t.value).toBe('role === "admin"');
    expect(t.body.kind).toBe("branch");
    if (t.body.kind !== "branch") return;
    expect(t.body.condition).toBe("isAdmin");
  });
  it("wraps a trailing switch in a binding scope", () => {
    const t = treeFromBlock(
      `const target = "admin";\n` +
        `switch (ctx.role) {\n` +
        `  case "admin": return true;\n` +
        `  default: return false;\n` +
        `}`
    );
    expect(t.kind).toBe("binding");
    if (t.kind !== "binding") return;
    expect(t.name).toBe("target");
    expect(t.body.kind).toBe("branch");
  });
});

describe("analyze — IIFE expands into a binding scope", () => {
  it("single-param IIFE produces one binding wrapping the body", () => {
    const t = tree("((avg) => avg >= ctx.threshold && avg < 100)(ctx.sum / ctx.count)");
    expect(t.kind).toBe("binding");
    if (t.kind !== "binding") return;
    expect(t.name).toBe("avg");
    expect(t.value).toBe("sum / count");
    expect(t.body.kind).toBe("branch");
    if (t.body.kind !== "branch") return;
    // `&&` reads as a branch with the right side under the true edge.
    expect(t.body.condition).toBe("avg >= threshold");
  });
  it("multi-param IIFE nests one binding per pair", () => {
    const t = tree("((a, b) => a > b)(ctx.x, ctx.y)");
    expect(t.kind).toBe("binding");
    if (t.kind !== "binding") return;
    expect(t.name).toBe("a");
    expect(t.value).toBe("x");
    expect(t.body.kind).toBe("binding");
    if (t.body.kind !== "binding") return;
    expect(t.body.name).toBe("b");
    expect(t.body.body.kind).toBe("leaf");
  });
});

describe("analyze — destructuring const declarations (demo synthesized-zone shape)", () => {
  // The demo's synthesizeZone always opens block bodies with
  // `const { user, req, … } = ctx;` so authors write bare names. The
  // analyzer must see through that shell (regression: every typed demo
  // snippet rendered "No zone to visualize").

  function analyzeBlock(block: string): ReturnType<typeof analyze> {
    return analyze(
      `import { expr } from "@mike-north/celscript-core";\nexport default expr((ctx) => {\n${block}\n});`,
    );
  }

  it("treats a context destructure as transparent aliases (no binding nodes)", () => {
    const r = analyzeBlock(
      `  const { user, roles } = ctx;\n  return user.role === "admin" || user.age >= 18;`,
    );
    expect(r.zoneCount).toBe(1);
    expect(r.tree?.kind).toBe("branch");
    if (r.tree?.kind !== "branch") return;
    expect(r.tree.condition).toBe('user.role === "admin"');
  });

  it("expands a non-context object destructure into binding scopes", () => {
    const r = analyzeBlock(
      `  const { role } = ctx.user;\n  return role === "a" ? 1 : 2;`,
    );
    expect(r.tree?.kind).toBe("binding");
    if (r.tree?.kind !== "binding") return;
    expect(r.tree.name).toBe("role");
    expect(r.tree.value).toBe("user.role");
    expect(r.tree.body.kind).toBe("branch");
  });

  it("renders rename and default in the binding value", () => {
    const r = analyzeBlock(
      `  const { role: r = "guest" } = ctx.user;\n  return r === "a" ? 1 : 2;`,
    );
    expect(r.tree?.kind).toBe("binding");
    if (r.tree?.kind !== "binding") return;
    expect(r.tree.name).toBe("r");
    expect(r.tree.value).toBe('user.role ?? "guest"');
  });

  it("expands an array destructure into indexed binding scopes", () => {
    const r = analyzeBlock(
      `  const [first, , third] = ctx.items;\n  return first === third ? 1 : 2;`,
    );
    expect(r.tree?.kind).toBe("binding");
    if (r.tree?.kind !== "binding") return;
    expect(r.tree.name).toBe("first");
    expect(r.tree.value).toBe("items[0]");
    expect(r.tree.body.kind).toBe("binding");
    if (r.tree.body.kind !== "binding") return;
    expect(r.tree.body.name).toBe("third");
    expect(r.tree.body.value).toBe("items[2]");
  });

  it("still bails (no tree) on rest patterns", () => {
    const r = analyzeBlock(
      `  const { a, ...rest } = ctx.obj;\n  return a === 1 ? 1 : 2;`,
    );
    expect(r.tree).toBeNull();
  });
});

describe("analyze — non-identifier destructure keys render with bracket access", () => {
  // `const { "weird-key": v } = ctx.obj` previously rendered the binding
  // value as `obj.weird-key`, which reads as subtraction. Non-identifier
  // keys must render with bracket access, matching the compiler's member
  // and key handling.
  it("renders string-literal keys that are not identifiers as obj[\"key\"]", () => {
    const r = analyze(
      `import { expr } from "@mike-north/celscript-core";\nexport default expr((ctx) => {\n  const { "weird-key": v } = ctx.obj;\n  return v === "a" ? 1 : 2;\n});`,
    );
    expect(r.tree?.kind).toBe("binding");
    if (r.tree?.kind !== "binding") return;
    expect(r.tree.name).toBe("v");
    expect(r.tree.value).toBe('obj["weird-key"]');
  });

  it("renders identifier keys with dot access (unchanged)", () => {
    const r = analyze(
      `import { expr } from "@mike-north/celscript-core";\nexport default expr((ctx) => {\n  const { role: v } = ctx.obj;\n  return v === "a" ? 1 : 2;\n});`,
    );
    expect(r.tree?.kind).toBe("binding");
    if (r.tree?.kind !== "binding") return;
    expect(r.tree.value).toBe("obj.role");
  });
});

describe("analyze — statements inside zero-arg IIFEs (expression-mode bridge)", () => {
  // `(() => { switch … })()` is the JS-native spelling of a statement in
  // expression position; the playground's converted examples use it. The
  // IIFE body must support what zone block bodies support: leading consts
  // (including destructuring) and a trailing return OR switch.
  it("extracts the decision tree from a switch inside a zero-arg IIFE", () => {
    const t = tree(
      `(() => {
        switch (ctx.role) {
          case "admin": return 1;
          case "guest": return 2;
          default: return 3;
        }
      })()`,
    );
    expect(t.kind).toBe("branch");
    if (t.kind !== "branch") return;
    expect(t.condition).toBe('role === "admin"');
    expect(t.whenFalse.kind).toBe("branch");
  });

  it("handles leading consts before the switch in an IIFE", () => {
    const t = tree(
      `(() => {
        const r = ctx.role;
        switch (r) {
          case "a": return 1;
          default: return 2;
        }
      })()`,
    );
    expect(t.kind).toBe("binding");
    if (t.kind !== "binding") return;
    expect(t.name).toBe("r");
    expect(t.body.kind).toBe("branch");
  });

  it("handles destructured consts in an IIFE body", () => {
    const t = tree(
      `(() => {
        const { role } = ctx.user;
        return role === "a" ? 1 : 2;
      })()`,
    );
    expect(t.kind).toBe("binding");
    if (t.kind !== "binding") return;
    expect(t.name).toBe("role");
    expect(t.value).toBe("user.role");
    expect(t.body.kind).toBe("branch");
  });
});
