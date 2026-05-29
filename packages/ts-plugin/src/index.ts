import type * as ts from "typescript/lib/tsserverlibrary";
import { compile, type Diagnostic as CelDiagnostic } from "@mike-north/celscript-compiler";

interface PluginInit {
  readonly typescript: typeof ts;
}

const DIAGNOSTIC_SOURCE = "celscript";
const CEL_CODE_BASE = 9000;

function init({ typescript: tsModule }: PluginInit): ts.server.PluginModule {
  function create(info: ts.server.PluginCreateInfo): ts.LanguageService {
    const proxy = Object.create(null) as ts.LanguageService;
    const ls = info.languageService;
    // Proxy every LanguageService method through to the underlying service so
    // we only need to override the handful we customize. The cast widens each
    // method to a generic shape so we can call/assign them uniformly.
    type AnyFn = (...args: unknown[]) => unknown;
    const proxyAny = proxy as unknown as Record<string, AnyFn>;
    const lsAny = ls as unknown as Record<string, AnyFn>;
    for (const key of Object.keys(ls)) {
      const original = lsAny[key];
      if (typeof original !== "function") continue;
      proxyAny[key] = (...args) => original.apply(ls, args);
    }

    proxy.getSemanticDiagnostics = (fileName: string): ts.Diagnostic[] => {
      const prior = ls.getSemanticDiagnostics(fileName);
      const sf = ls.getProgram()?.getSourceFile(fileName);
      if (!sf) return prior;
      const result = compile(sf.text, { fileName });
      const extra: ts.Diagnostic[] = result.diagnostics
        .filter((d) => d.severity === "error")
        .map((d) => celToTsDiagnostic(tsModule, sf, d));
      return [...prior, ...extra];
    };

    proxy.getQuickInfoAtPosition = (
      fileName: string,
      position: number
    ): ts.QuickInfo | undefined => {
      const sf = ls.getProgram()?.getSourceFile(fileName);
      if (sf) {
        const result = compile(sf.text, { fileName });
        for (const zone of result.zones) {
          if (position >= zone.zoneRange.start && position <= zone.zoneRange.end) {
            const cel = zone.cel ?? "<compile error>";
            return {
              kind: tsModule.ScriptElementKind.label,
              kindModifiers: "",
              textSpan: {
                start: zone.zoneRange.start,
                length: zone.zoneRange.end - zone.zoneRange.start,
              },
              displayParts: [{ text: `CEL: ${cel}`, kind: "text" }],
              documentation: [],
              tags: [],
            };
          }
        }
      }
      return ls.getQuickInfoAtPosition(fileName, position);
    };

    return proxy;
  }

  return { create };
}

function celToTsDiagnostic(
  tsModule: typeof ts,
  sf: ts.SourceFile,
  diag: CelDiagnostic
): ts.Diagnostic {
  return {
    category: tsModule.DiagnosticCategory.Error,
    code: CEL_CODE_BASE + Number.parseInt(diag.code.replace(/^CEL/, ""), 10),
    file: sf,
    start: diag.range.start,
    length: diag.range.end - diag.range.start,
    // Inherent JavaScript↔CEL divergences carry a `helpUri`; append it so the
    // editor hover/problem entry links to the explanation and recommended
    // pattern. Most diagnostics have no `helpUri` and render unchanged.
    messageText: diag.helpUri
      ? `[${diag.code}] ${diag.message} See ${diag.helpUri}`
      : `[${diag.code}] ${diag.message}`,
    source: DIAGNOSTIC_SOURCE,
  };
}

export = init;
