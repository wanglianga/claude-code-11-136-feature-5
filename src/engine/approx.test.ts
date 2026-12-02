// 近似输入解释引擎测试：
// 题目指定用例、码点单位、无限语言的精确最优、k 与资源预算的区分、
// 编辑脚本的独立回放与双引擎整串复验、真实求值轨迹。
import { describe, expect, it } from 'vitest';
import { applyEditScript, approximate, compile } from './index';
import { runBacktrack } from './backtrack';
import { runNfa } from './nfaSim';
import { toCodePoints } from './utf';
import type { ApproxResult } from './approx';

function approx(pattern: string, input: string, k = 2, maxWork?: number): ApproxResult {
  const c = compile(pattern);
  if (!c.ok || !c.compiled) {
    throw new Error(`测试前置：表达式编译失败 ${pattern}：${c.error?.message}`);
  }
  return approximate(c.compiled, input, k, maxWork === undefined ? undefined : { maxWork });
}

const BIG_BUDGET = { maxEvents: 5_000_000, maxExpansions: 5_000_000 };

describe('题目指定的四个近似用例', () => {
  it('ab+c 对 ac：最少代价 1，补一个 b → abc（插入位置 1）', () => {
    const r = approx('ab+c', 'ac', 1);
    expect(r.status).toBe('found');
    expect(r.distance).toBe(1);
    expect(r.corrected).toBe('abc');
    expect(r.script).toHaveLength(1);
    const step = r.script[0];
    expect(step.kind).toBe('insert');
    expect(step.newCp).toBe(0x62); // b
    expect(step.origPos).toBe(1); // 插在 a 之后、c 之前
    expect(step.applyPos).toBe(1);
    expect(step.guardLabel).toBe('b');
    // 交付前独立核验全部通过
    expect(r.verification?.ok).toBe(true);
    expect(r.verification?.scriptCost).toBe(1);
    expect(r.verification?.costConsistent).toBe(true);
    expect(r.verification?.nfaMatch).toBe(true);
    // 通用回放函数独立重放
    const replay = applyEditScript('ac', r.script);
    expect(replay.ok).toBe(true);
    expect(replay.text).toBe('abc');
    // 另一路引擎（回溯机）对修正串整串匹配，交叉复验
    const c = compile('ab+c')!.compiled!;
    expect(runBacktrack(c.nfa, 'abc', BIG_BUDGET).verdict).toBe('match');
  });

  it('ab+c 对 abxc：最少代价 1，删 x → abc（删除原文码点位置 2）', () => {
    const r = approx('ab+c', 'abxc', 1);
    expect(r.status).toBe('found');
    expect(r.distance).toBe(1);
    expect(r.corrected).toBe('abc');
    expect(r.script).toHaveLength(1);
    const step = r.script[0];
    expect(step.kind).toBe('delete');
    expect(step.oldCp).toBe(0x78); // x
    expect(step.origPos).toBe(2);
    expect(step.applyPos).toBe(2);
    const replay = applyEditScript('abxc', r.script);
    expect(replay.ok).toBe(true);
    expect(replay.text).toBe('abc');
    expect(r.verification?.ok).toBe(true);
    const c = compile('ab+c')!.compiled!;
    expect(runNfa(c.nfa, 'abc', BIG_BUDGET).verdict).toBe('match');
    expect(runBacktrack(c.nfa, 'abc', BIG_BUDGET).verdict).toBe('match');
  });

  it('空串对 a*：代价 0，无需编辑，修正串仍为空', () => {
    const r = approx('a*', '', 0);
    expect(r.status).toBe('found');
    expect(r.distance).toBe(0);
    expect(r.corrected).toBe('');
    expect(r.script).toEqual([]);
    expect(r.alignment.every((op) => op.kind === 'epsilon')).toBe(true);
    expect(r.verification?.ok).toBe(true);
    expect(applyEditScript('', r.script).text).toBe('');
  });

  it('表情 😀 对点号 .：一个码点直接匹配，代价 0，不拆成两个单位', () => {
    expect(toCodePoints('😀')).toHaveLength(1); // 辅助平面字符是 1 个码点 / 2 个 UTF-16 码元
    const r = approx('.', '😀', 0);
    expect(r.status).toBe('found');
    expect(r.distance).toBe(0);
    expect(r.inputLength).toBe(1);
    expect(r.corrected).toBe('😀');
    expect(r.script).toEqual([]);
    expect(r.verification?.ok).toBe(true);
    // 点号的独立匹配结论
    const c = compile('.')!.compiled!;
    expect(runNfa(c.nfa, '😀', BIG_BUDGET).verdict).toBe('match');
  });
});

describe('码点级编辑单位与替换', () => {
  it('a 对 😀：替换该表情码点为 a，代价 1（不把表情当两个字符）', () => {
    const r = approx('a', '😀', 1);
    expect(r.status).toBe('found');
    expect(r.distance).toBe(1);
    expect(r.corrected).toBe('a');
    expect(r.script[0]).toMatchObject({ kind: 'replace', oldCp: 0x1f600, newCp: 0x61, origPos: 0 });
    expect(applyEditScript('😀', r.script).text).toBe('a');
    expect(r.verification?.ok).toBe(true);
  });

  it('😀 对 a：替换 a 为表情码点 U+1F600，修正串含完整表情', () => {
    const r = approx('😀', 'a', 1);
    expect(r.status).toBe('found');
    expect(r.distance).toBe(1);
    expect(r.corrected).toBe('😀');
    expect(r.script[0].newCp).toBe(0x1f600);
    const replay = applyEditScript('a', r.script);
    expect(replay.ok).toBe(true);
    expect(toCodePoints(replay.text!)).toHaveLength(1);
    expect(r.verification?.ok).toBe(true);
  });

  it('字符集合 [😀-😎]+ 对 😀a😎：唯一越界码点 a 可删或替换，均为代价 1 的等价最优', () => {
    const r = approx('[😀-😎]+', '😀a😎', 1);
    expect(r.status).toBe('found');
    expect(r.distance).toBe(1);
    expect(r.script).toHaveLength(1);
    expect(r.script[0].origPos).toBe(1); // 动作必须作用在中间的 a 上
    expect(r.verification?.ok).toBe(true);
    const c = compile('[😀-😎]+')!.compiled!;
    expect(runNfa(c.nfa, r.corrected!, BIG_BUDGET).verdict).toBe('match');
    const replay = applyEditScript('😀a😎', r.script);
    expect(replay.ok).toBe(true);
    expect(replay.text).toBe(r.corrected);
    // 等价最优脚本可任选：删掉 a → 😀😎；或把 a 换成范围内码点 → 😀<代表>😎
    if (r.script[0].kind === 'delete') {
      expect(r.script[0].oldCp).toBe(0x61);
      expect(r.corrected).toBe('😀😎');
    } else {
      expect(r.script[0].kind).toBe('replace');
      expect(r.script[0].oldCp).toBe(0x61);
      expect(r.corrected).toBe('😀😀😎'); // 代表码点取范围下界 😀 U+1F600
    }
  });

  it('长共同正确前缀 + 末尾缺必需字符：abcdefgh 对 abcdefg 补 h，轨迹含真实代价更新', () => {
    const r = approx('abcdefgh', 'abcdefg', 1);
    expect(r.status).toBe('found');
    expect(r.distance).toBe(1);
    expect(r.corrected).toBe('abcdefgh');
    expect(r.script).toHaveLength(1);
    expect(r.script[0]).toMatchObject({ kind: 'insert', newCp: 0x68, origPos: 7 });
    // 轨迹来自真实求值：8 个输入层（7 个码点 + 末层），每层代价网格列数 = 状态数
    expect(r.trace.layers).toHaveLength(8);
    expect(r.trace.layers.every((l) => l.costs.length === r.nfaStateCount)).toBe(true);
    expect(r.trace.goalCost).toBe(1);
    expect(r.trace.expansions).toBeGreaterThan(0);
    expect(r.trace.peakQueue).toBeGreaterThan(0);
    // 存在“插入 h 使某状态代价 2→1 / null→1”的真实更新记录
    expect(
      r.trace.updates.some((u) => u.via === 'insert' && u.cp === 0x68 && u.newCost === 1),
    ).toBe(true);
    expect(r.verification?.ok).toBe(true);
  });
});

describe('无限正则语言的精确最优（不靠枚举示例）', () => {
  it('a* 对 bbb：精确最少代价为 3（删空或替换为 aaa），k=2 时排除全部 k 内候选', () => {
    const bounded = approx('a*', 'bbb', 2);
    expect(bounded.status).toBe('exceeded-k');
    expect(bounded.distance).toBe(3); // 精确值仍由完整乘积图求出
    expect(bounded.corrected).toBeNull();
    expect(bounded.script).toEqual([]);
    expect(bounded.trace.budgetHit).toBe(false);
    // 代价网格最后一层接受态代价为 3
    expect(bounded.trace.layers[3].costs[compile('a*')!.compiled!.nfa.accept]).toBe(3);

    const allowed = approx('a*', 'bbb', 3);
    expect(allowed.status).toBe('found');
    expect(allowed.distance).toBe(3);
    expect(allowed.corrected).not.toBeNull();
    expect(allowed.script).toHaveLength(3);
    expect(allowed.verification?.ok).toBe(true);
    // 修正串确实属于无限语言 a*（独立整串匹配）
    const c = compile('a*')!.compiled!;
    expect(runNfa(c.nfa, allowed.corrected!, BIG_BUDGET).verdict).toBe('match');
    expect(runBacktrack(c.nfa, allowed.corrected!, BIG_BUDGET).verdict).toBe('match');
    // 回放脚本得到同一修正串
    expect(applyEditScript('bbb', allowed.script).text).toBe(allowed.corrected);
  });

  it('点号星号语言是任意码点串：abcdef 对 .* 代价 0，原样交付', () => {
    const r = approx('.*', 'abcdef', 6);
    expect(r.status).toBe('found');
    expect(r.distance).toBe(0);
    expect(r.corrected).toBe('abcdef');
    expect(r.script).toEqual([]);
  });

  it('单个点号只匹配一个码点：ab 对 . 的最少编辑为 1（删一个）', () => {
    const r = approx('.', 'ab', 1);
    expect(r.status).toBe('found');
    expect(r.distance).toBe(1);
    expect(r.verification?.ok).toBe(true);
    const c = compile('.')!.compiled!;
    expect(runNfa(c.nfa, r.corrected!, BIG_BUDGET).verdict).toBe('match');
  });

  it('(a|aa)*b 对 aaaa：d=1，交付的最优脚本经双引擎复验属于该语言', () => {
    const r = approx('(a|aa)*b', 'aaaa', 1);
    expect(r.status).toBe('found');
    expect(r.distance).toBe(1);
    expect(r.script).toHaveLength(1);
    expect(r.verification?.ok).toBe(true);
    const c = compile('(a|aa)*b')!.compiled!;
    expect(runNfa(c.nfa, r.corrected!, BIG_BUDGET).verdict).toBe('match');
    expect(runBacktrack(c.nfa, r.corrected!, BIG_BUDGET).verdict).toBe('match');
    expect(applyEditScript('aaaa', r.script).text).toBe(r.corrected);
  });

  it('空表达式语言只有空串：a 对 ε 代价 1（删除）', () => {
    const r = approx('', 'a', 1);
    expect(r.status).toBe('found');
    expect(r.distance).toBe(1);
    expect(r.corrected).toBe('');
    expect(r.script[0].kind).toBe('delete');
    expect(applyEditScript('a', r.script).text).toBe('');
    expect(r.verification?.ok).toBe(true);
  });
});

describe('k 上限与计算资源预算严格区分', () => {
  it('k=0 时 ab+c/ac 的 d=1 判定为超出编辑上限，而非交付', () => {
    const r = approx('ab+c', 'ac', 0);
    expect(r.status).toBe('exceeded-k');
    expect(r.distance).toBe(1);
    expect(r.note).toContain('k=0');
    expect(r.corrected).toBeNull();
  });

  it('资源预算耗尽返回 budget（尚未完成），即使 k 很大也不能说成超出 k', () => {
    const r = approx('ab+c', 'abxc', 100, 1);
    expect(r.status).toBe('budget');
    expect(r.trace.budgetHit).toBe(true);
    expect(r.trace.relaxations).toBeGreaterThan(1);
    expect(r.corrected).toBeNull();
    expect(r.verification).toBeNull();
    expect(r.note).toContain('资源预算');
    expect(r.note).toContain('尚未完成');
  });

  it('同一请求给足资源时正常求出最优，证明小预算分支确实是资源截断', () => {
    const tight = approx('ab+c', 'abxc', 1, 2);
    expect(tight.status).toBe('budget');
    const full = approx('ab+c', 'abxc', 1, 1_000_000);
    expect(full.status).toBe('found');
    expect(full.distance).toBe(1);
  });

  it('长输入在默认资源预算内可完整求值：300 个 b 对 a* 精确 d=300', () => {
    const r = approx('a*', 'b'.repeat(300), 5);
    expect(r.status).toBe('exceeded-k');
    expect(r.distance).toBe(300);
    expect(r.trace.budgetHit).toBe(false);
    expect(r.trace.relaxations).toBeLessThan(1_000_000);
  });

  it('k 被规整为非负整数（负数/小数/NaN 不产生异常）', () => {
    const r1 = approx('a*', '', -3 as unknown as number);
    expect(r1.k).toBe(0);
    expect(r1.status).toBe('found');
    const r2 = approx('a*', 'bb', 1.9);
    expect(r2.k).toBe(1); // Math.trunc(1.9)=1；d=2 > 1
    expect(r2.status).toBe('exceeded-k');
    expect(r2.distance).toBe(2);
  });
});

describe('脚本回放与轨迹的可核验性', () => {
  it('回放函数对越界位置与缺字符步骤报错', () => {
    const badPos = applyEditScript('abc', [{ kind: 'delete', applyPos: 9, newCp: null }]);
    expect(badPos.ok).toBe(false);
    const badInsert = applyEditScript('abc', [{ kind: 'insert', applyPos: 1, newCp: undefined as unknown as number }]);
    expect(badInsert.ok).toBe(false);
    // 正常混合脚本：插入 + 删除 + 替换按 applyPos 顺序可作用（位置随当前串变化）
    const out = applyEditScript('abcd', [
      { kind: 'insert', applyPos: 0, newCp: 0x58 }, // Xabcd
      { kind: 'delete', applyPos: 4, newCp: null }, // Xabc：删除当前末尾 d（索引 4）
      { kind: 'replace', applyPos: 0, newCp: 0x59 }, // X->Y => Yabc
    ]);
    expect(out.ok).toBe(true);
    expect(out.text).toBe('Yabc');
  });

  it('同一请求两次求值结果一致（确定性，无随机/时间依赖）', () => {
    const a = approx('ab+c', 'abxc', 1);
    const b = approx('ab+c', 'abxc', 1);
    expect(b.corrected).toEqual(a.corrected);
    expect(b.script).toEqual(a.script);
    expect(b.distance).toEqual(a.distance);
    expect(b.trace.updates.map((u) => `${u.layer}:${u.state}:${u.newCost}:${u.via}`)).toEqual(
      a.trace.updates.map((u) => `${u.layer}:${u.state}:${u.newCost}:${u.via}`),
    );
  });

  it('轨迹更新序号连续且每次代价下降都有旧值→新值', () => {
    const r = approx('ab+c', 'ac', 1);
    r.trace.updates.forEach((u, i) => {
      expect(u.seq).toBe(i);
      expect(u.newCost).toBeGreaterThanOrEqual(0);
      if (u.oldCost !== null) expect(u.newCost).toBeLessThan(u.oldCost);
    });
    // 峰值候选与展开量为真实正数
    expect(r.trace.peakQueue).toBeGreaterThanOrEqual(1);
    expect(r.trace.expansions).toBeGreaterThanOrEqual(r.trace.layers.length);
  });
});
