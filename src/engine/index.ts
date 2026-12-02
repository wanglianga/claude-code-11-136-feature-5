// 引擎门面：一次编译（解析 + Thompson 构造），两路执行共享同一份 NFA。
// 更换表达式必须重新 compile；只换输入时复用编译产物，保证旧计算不会回填新实验。

import { runBacktrack } from './backtrack';
import { approximateEdit, type ApproxOptions, type ApproxResult } from './approx';
import { buildNfa } from './nfa';
import { runNfa } from './nfaSim';
import { parse, type ParseOutcome } from './parser';
import type {
  AstNode,
  EngineKind,
  MatchBudget,
  MatchResult,
  Nfa,
  ParseError,
} from './types';
import { DEFAULT_BUDGET } from './types';

export interface CompiledRegex {
  source: string;
  ast: AstNode;
  nfa: Nfa;
  /** 编译时间戳，UI 据此判断旧执行结果是否已失效。 */
  compiledAt: number;
}

export interface CompileOutcome {
  ok: boolean;
  compiled?: CompiledRegex;
  error?: ParseError;
}

export function compile(source: string): CompileOutcome {
  const parsed: ParseOutcome = parse(source);
  if (!parsed.ok || !parsed.ast) {
    return { ok: false, error: parsed.error };
  }
  const nfa: Nfa = buildNfa(parsed.ast);
  return { ok: true, compiled: { source, ast: parsed.ast, nfa, compiledAt: Date.now() } };
}

export function runMatch(
  compiled: CompiledRegex,
  input: string,
  engine: EngineKind,
  budget: MatchBudget = DEFAULT_BUDGET,
): MatchResult {
  return engine === 'backtrack'
    ? runBacktrack(compiled.nfa, input, budget)
    : runNfa(compiled.nfa, input, budget);
}

/** 仅取布尔结论（match / 非 match），供两路等价性对照与测试使用。 */
export function accepts(compiled: CompiledRegex, input: string, engine: EngineKind): boolean {
  return runMatch(compiled, input, engine).verdict === 'match';
}

/**
 * 近似输入解释：计算原文到该表达式语言的最少码点编辑数，
 * 在 k 内交付最优修正串与逐步脚本（含独立核验与真实求值轨迹）。
 */
export function approximate(
  compiled: CompiledRegex,
  input: string,
  k: number,
  options?: ApproxOptions,
): ApproxResult {
  return approximateEdit(compiled.nfa, input, k, options);
}

export * from './types';
export { parse } from './parser';
export { toCodePoints, cpLabel, cpPosToUtf16, utf16ToCpPos, boundaryMarkers } from './utf';
export {
  approximateEdit,
  applyEditScript,
  normalizeK,
  DEFAULT_APPROX_K,
  DEFAULT_APPROX_MAX_WORK,
} from './approx';
export type {
  ApproxStatus,
  ApproxResult,
  ApproxOptions,
  ApproxTrace,
  ApproxVerification,
  CostUpdate,
  LayerTrace,
  AlignmentOp,
  EditStep,
  AlignKind,
  ReplayOutcome,
} from './approx';
