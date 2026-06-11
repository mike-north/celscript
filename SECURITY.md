# Security

## Threat model

### What celscript is

celscript is a **static translator**: it walks a typed TypeScript AST and emits a [Google CEL](https://github.com/google/cel-spec) string. At compile time it does not evaluate any expression, execute any user-supplied code, or perform network I/O. The only things that happen during `compile(source)` are:

1. The TypeScript compiler parses and type-checks the source string (the same process as running `tsc` on a `.ts` file).
2. The celscript emitter walks the resulting AST and produces a CEL string.

### The `.eval()` JS evaluator

`@mike-north/celscript-core` attaches a `.eval(ctx)` method to every `expr(...)` expression. This method calls the **original arrow function** you wrote — it executes your own code in your own process. It exists exclusively for **authoring-time testing**: quickly verifying that your expression behaves as expected before compiling and shipping the CEL string.

`.eval()` is **not safe for evaluating untrusted third-party snippets in-process**. It has no sandboxing, no resource limits, and no access controls beyond whatever JavaScript provides. If you use it to evaluate code written by untrusted users, those users have full access to your Node.js process.

### Production evaluation

Production expression evaluation happens in your **CEL runtime host** (e.g. [cel-go](https://github.com/google/cel-go), cel-java, cel-cpp), not in JavaScript. CEL is non-Turing-complete (no unbounded loops, no recursion outside the foldable shapes celscript supports), has no I/O, no file system access, no network access, and no side effects. Resource exhaustion (cost limits, step limits) is enforced by the host runtime's built-in cost model — set appropriate limits for your deployment.

### Compiling attacker-controlled source

Compiling attacker-controlled TypeScript source is equivalent to running `tsc` on it. The TypeScript compiler is not designed to be used as a sandboxed parser for untrusted input — it allocates memory proportional to the complexity of the input and can be made to consume significant CPU and memory with adversarially crafted large inputs. If your deployment involves compiling source supplied by untrusted parties, you should:

- Run the compiler in an isolated process with appropriate resource limits (e.g. `ulimit`, container cgroups, Worker threads with memory limits).
- Impose your own input size limits before calling `compile()`.

### Emitted CEL cost

The cost and complexity of the emitted CEL is bounded by the structure of the source expression — no higher than a compile-time-known multiple of the input. celscript does not emit CEL that loops or recurses outside the shapes the CEL spec's cost model accounts for. Your CEL host's per-evaluation cost limit is the appropriate backstop for runaway expressions.

## Scope of security guarantees

celscript provides:

- **Value equivalence** between the TypeScript source and the compiled CEL (for well-typed inputs). Divergences are surfaced as compile-time diagnostics.
- **Static rejection** of TypeScript forms that are known to produce non-equivalent CEL behavior.

celscript does **not** provide:

- A sandbox for untrusted TypeScript or CEL input.
- Runtime security enforcement of any kind.
- Protection against denial-of-service via adversarially crafted compile inputs (see above).

## Reporting a vulnerability

Please report security vulnerabilities via [GitHub Security Advisories](https://github.com/mike-north/celscript/security/advisories/new) on the `mike-north/celscript` repository. Do not open a public issue for security vulnerabilities.

Include:
- A description of the vulnerability.
- Steps to reproduce.
- The version(s) affected.
- Any suggested mitigations.

We aim to acknowledge reports within 72 hours and to publish a fix or mitigation within 14 days for confirmed vulnerabilities.
