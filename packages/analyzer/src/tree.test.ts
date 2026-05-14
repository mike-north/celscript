import { describe, expect, it } from "vitest";
import { analyze, type DecisionNode } from "./index.js";

function tree(source: string): DecisionNode {
  const result = analyze(
    `import { expr } from "@celscript/core";\nexport default expr((ctx) => ${source});`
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

describe("analyze — macro callbacks are opaque leaves", () => {
  it("does not descend into .some() callback", () => {
    const t = tree("ctx.roles.some(r => r === 'admin') ? 1 : 2");
    expect(t.kind).toBe("branch");
    if (t.kind !== "branch") return;
    // The callback body is collapsed into the condition label as raw source.
    expect(t.condition).toContain("roles.some");
  });
});

function treeFromBlock(body: string): DecisionNode {
  const result = analyze(
    `import { expr } from "@celscript/core";\nexport default expr((ctx) => {\n${body}\n});`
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

describe("analyze — leading const declarations don't block visualization", () => {
  it("walks past const decls to find the trailing return", () => {
    const t = treeFromBlock(
      `const isAdmin = ctx.role === "admin";\n` +
        `return isAdmin ? true : ctx.fallback;`
    );
    expect(t.kind).toBe("branch");
    if (t.kind !== "branch") return;
    expect(t.condition).toBe("isAdmin");
  });
  it("walks past const decls to find a trailing switch", () => {
    const t = treeFromBlock(
      `const target = "admin";\n` +
        `switch (ctx.role) {\n` +
        `  case "admin": return true;\n` +
        `  default: return false;\n` +
        `}`
    );
    expect(t.kind).toBe("branch");
    if (t.kind !== "branch") return;
    expect(t.condition).toBe('role === "admin"');
  });
});
