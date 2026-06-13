import { expectAssignable, expectNotAssignable, expectType } from "tsd";
import type {
  ClauseNode,
  ComparisonClause,
  ExplanationResult,
  OpaqueClause,
  PhraseNode,
  SimplificationMarker,
} from "../src/index.js";

// positive: a well-formed comparison clause is a ClauseNode
declare const cmp: ComparisonClause;
expectAssignable<ClauseNode>(cmp);
expectType<"comparison">(cmp.kind);

// discriminated-union narrowing works
declare const clause: ClauseNode;
if (clause.kind === "opaque") {
  expectType<string>(clause.reason);
  expectType<OpaqueClause>(clause);
}

// negative: a phrase is NOT a clause and vice versa
declare const phrase: PhraseNode;
expectNotAssignable<ClauseNode>(phrase);
expectNotAssignable<PhraseNode>(clause);

// negative: arbitrary strings are not markers
expectNotAssignable<SimplificationMarker>("made-up-marker" as const);
expectAssignable<SimplificationMarker>("fallback-collapsed" as const);

// result invariants
declare const result: ExplanationResult;
expectType<ClauseNode>(result.root);
expectType<number>(result.coverage.opaqueClauses);

// readonly: tree is immutable
// @ts-expect-error — nodes are deeply readonly
cmp.negated = true;
