// 近似输入解释：把被拒原文改成正则语言中任意字符串的最少【码点】编辑数。
//
// 单位与代价（题目口径）：
//   - 以 Unicode 码点为单位（一个表情是 1 个单位，不拆成两个 UTF-16 码元）；
//   - 插入 / 删除 / 替换各代价 1，相同字符对齐代价 0；
//   - 不把交换算成一次编辑。
//
// 算法：在“输入位置 i × NFA 状态 q”的有限乘积图上求最短路（逐输入位置分层，
// 层内用 0/1 权 Dijkstra 松弛 ε 零长边与插入边）。正则语言即使无限
// （a*、.* 等），乘积图顶点数也只有 (n+1)·|Q|，边由 NFA 出边有限生成，
// 因此这里是对“语言中任意字符串”的精确最优，而不是枚举几条生成示例后的最近者。
//
// 两类预算严格分开：
//   - k：编辑代价上限。只有精确最少值 d <= k 才交付修正串与脚本；d > k 时
//     说明乘积图已穷尽、k 以内候选全部排除（超出编辑上限）。
//   - maxWork：计算资源预算（松弛边检查数）。先耗尽则状态为 budget（尚未完成），
//     绝不把资源截断包装成“超出 k”。
//
// 交付前独立核验：用通用回放函数重放脚本、重算脚本代价，并用与本 DP 不同实现的
// Thompson 集合模拟机对修正串做整串匹配；任一不过都不交付。

import { runNfa } from './nfaSim';
import type { MatchBudget, MatchVerdict, Nfa, Span } from './types';
import { cpLabel, toCodePoints } from './utf';

/** 近似解释的结论状态。 */
export type ApproxStatus = 'found' | 'exceeded-k' | 'budget';

/** 乘积图上一条对齐边的种类（也是编辑脚本的来源）。 */
export type AlignKind = 'start' | 'epsilon' | 'keep' | 'insert' | 'delete' | 'replace';

/** 重建出的一条对齐边：描述原文码点与 NFA 字符边如何对齐。 */
export interface AlignmentOp {
  kind: Exclude<AlignKind, 'start'>;
  /** 该边所在的输入层 i（已处理的原文码点数）；消费边从层 i 进入 i+1。 */
  srcPos: number;
  /** 目标侧码点（keep/insert/replace 的新字符）；epsilon/delete 为 null。 */
  cp: number | null;
  /** 原文侧码点（keep/delete/replace 的原字符）；insert/epsilon 为 null。 */
  oldCp: number | null;
  /** 触发该对齐的 NFA 字符边标签（ε/删除为 null）。 */
  guardLabel: string | null;
  /** 关联的表达式源码区间，供编辑器/NFA/AST 联动。 */
  span: Span | null;
  fromState: number;
  toState: number;
  /** 该边在编辑距离中的权：keep/epsilon 为 0，insert/delete/replace 为 1。 */
  weight: number;
  /** 面向用户的真实求值说明。 */
  detail: string;
}

/** 一条可执行的编辑动作（只含真正改变字符串的 insert/delete/replace）。 */
export interface EditStep {
  id: number;
  kind: 'insert' | 'delete' | 'replace';
  /** 锚点在【原文】码点序列中的下标（0 起）：
   *  delete/replace 为被作用码点下标；insert 为“插在该下标码点之前”的位置。 */
  origPos: number;
  /** 重放时在【当前码点串】中的下标（由重建路径按顺序模拟确定，每步均可作用）。 */
  applyPos: number;
  /** 原字符码点（delete/replace）。 */
  oldCp: number | null;
  /** 新字符码点（insert/replace）。 */
  newCp: number | null;
  /** 关联表达式边标签与源码区间。 */
  guardLabel: string | null;
  span: Span | null;
  detail: string;
}

/** 一次代价下降（dist 被更优值覆盖）的真实记录，供界面展示“代价更新”。 */
export interface CostUpdate {
  seq: number;
  layer: number;
  state: number;
  oldCost: number | null;
  newCost: number;
  via: AlignKind;
  detail: string;
  span: Span | null;
  cp: number | null;
}

/** 一个输入位置层的计算快照（真实求值产出的代价网格行）。 */
export interface LayerTrace {
  /** 输入层 i：已处理 i 个原文码点。 */
  pos: number;
  /** 进入下一层时消费的原文码点标签；最后一层为 null。 */
  inputLabel: string | null;
  /** 层内松弛完成后，每个 NFA 状态的最小代价；null 表示该状态在本层不可达。 */
  costs: (number | null)[];
  /** 本层 Dijkstra 真正定型（非过期弹出）的顶点数——展开量。 */
  settled: number;
  /** 本层优先队列峰值长度——峰值候选。 */
  peakQueue: number;
  /** 本层产生的代价更新条数。 */
  updates: number;
}

/** 所选方法的工作轨迹：全部数字均来自本次真实求值。 */
export interface ApproxTrace {
  method: 'product-layer-dijkstra';
  updates: CostUpdate[];
  layers: LayerTrace[];
  /** 全部分层中定型弹出的乘积顶点总数。 */
  expansions: number;
  /** 检查过的乘积图边数（= 资源工作单元计数）。 */
  relaxations: number;
  /** 优先队列在整个搜索中的最大长度（峰值候选数）。 */
  peakQueue: number;
  workBudget: number;
  budgetHit: boolean;
  /** 目标顶点 (n, accept) 的精确代价；资源截断时可能为 null。 */
  goalCost: number | null;
}

/** 交付前的独立核验结果。 */
export interface ApproxVerification {
  /** 用通用回放函数重放脚本是否得到修正串。 */
  replayOk: boolean;
  replayError: string | null;
  /** 脚本动作数（每个动作代价 1）。 */
  scriptCost: number;
  /** 重建对齐路径的边权和。 */
  pathCost: number;
  /** DP 报告的最少代价。 */
  distance: number;
  costConsistent: boolean;
  /** 独立 Thompson 模拟机对修正串的整串匹配结论。 */
  nfaVerdict: MatchVerdict | 'not-run';
  nfaMatch: boolean;
  /** 三项核验全部通过才允许交付。 */
  ok: boolean;
  checks: string[];
}

export interface ApproxResult {
  status: ApproxStatus;
  /** 请求的编辑上限 k（已规整为非负整数）。 */
  k: number;
  /** 原文码点数。 */
  inputLength: number;
  nfaStateCount: number;
  /** 编译 NFA 的起点/接受态 id，供轨迹网格定位目标列/行。 */
  startState: number;
  acceptState: number;
  /** 精确最少码点编辑数；资源耗尽且未到目标时为 null。 */
  distance: number | null;
  /** 最优修正串（仅 status='found' 且核验通过）。 */
  corrected: string | null;
  /** 逐步编辑脚本（仅 found）。 */
  script: EditStep[];
  /** 完整对齐路径（含 keep/epsilon），用于联动展示（仅 found）。 */
  alignment: AlignmentOp[];
  verification: ApproxVerification | null;
  trace: ApproxTrace;
  /** 面向用户的结论说明。 */
  note: string;
}

export interface ApproxOptions {
  /** 编辑上限；缺省 2。 */
  k?: number;
  /** 资源预算：最多检查的乘积图边数；缺省 DEFAULT_APPROX_MAX_WORK。 */
  maxWork?: number;
  /** 独立整串复核的引擎预算（修正串通常很短，给足即可）。 */
  verifyBudget?: MatchBudget;
}

export const DEFAULT_APPROX_K = 2;
export const DEFAULT_APPROX_MAX_WORK = 1_000_000;
const VERIFY_BUDGET: MatchBudget = { maxEvents: 2_000_000, maxExpansions: 2_000_000 };

/** 规整 k：非负整数；非法值按 0 处理（调用方 UI 另有 min=0 约束）。 */
export function normalizeK(k: number | undefined): number {
  if (k === undefined || !Number.isFinite(k)) return 0;
  return Math.max(0, Math.trunc(k));
}

// ---------- 通用编辑脚本回放（独立于重建过程，供核验与 UI/测试复用） ----------

export interface ReplayOutcome {
  ok: boolean;
  text: string;
  error?: string;
}

/**
 * 把编辑脚本逐作用到【原文码点序列】上。
 * 每步的 applyPos 是该步执行时在当前码点串中的下标；函数不做位置猜测，
 * 越界或替换/删除位置无字符即报错——这保证“每一步都能作用到原文演化出的串”。
 */
export function applyEditScript(original: string, steps: ReadonlyArray<Pick<EditStep, 'kind' | 'applyPos' | 'newCp'>>): ReplayOutcome {
  const arr = [...toCodePoints(original).map((p) => p.cp)];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.applyPos < 0 || s.applyPos > arr.length) {
      return { ok: false, text: String.fromCodePoint(...arr), error: `第 ${i + 1} 步位置 ${s.applyPos} 越界（当前长度 ${arr.length}）` };
    }
    if (s.kind === 'insert') {
      if (s.newCp === null || s.newCp === undefined) {
        return { ok: false, text: String.fromCodePoint(...arr), error: `第 ${i + 1} 步插入缺少字符码点` };
      }
      arr.splice(s.applyPos, 0, s.newCp);
    } else if (s.kind === 'delete') {
      if (s.applyPos >= arr.length) {
        return { ok: false, text: String.fromCodePoint(...arr), error: `第 ${i + 1} 步删除位置 ${s.applyPos} 无字符` };
      }
      arr.splice(s.applyPos, 1);
    } else {
      // replace
      if (s.applyPos >= arr.length) {
        return { ok: false, text: String.fromCodePoint(...arr), error: `第 ${i + 1} 步替换位置 ${s.applyPos} 无字符` };
      }
      if (s.newCp === null || s.newCp === undefined) {
        return { ok: false, text: String.fromCodePoint(...arr), error: `第 ${i + 1} 步替换缺少新字符码点` };
      }
      arr.splice(s.applyPos, 1, s.newCp);
    }
  }
  try {
    return { ok: true, text: String.fromCodePoint(...arr) };
  } catch (e) {
    return { ok: false, text: '', error: '码点拼接失败：' + String(e) };
  }
}

// ---------- 极小二叉堆（按代价、状态 id 排序） ----------

interface HeapNode {
  c: number;
  q: number;
}

function heapLess(a: HeapNode, b: HeapNode): boolean {
  return a.c < b.c || (a.c === b.c && a.q < b.q);
}

class MinHeap {
  private a: HeapNode[] = [];
  get size(): number {
    return this.a.length;
  }
  push(node: HeapNode): void {
    const a = this.a;
    a.push(node);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapLess(a[i], a[p])) {
        [a[i], a[p]] = [a[p], a[i]];
        i = p;
      } else break;
    }
  }
  pop(): HeapNode | undefined {
    const a = this.a;
    if (a.length === 0) return undefined;
    const top = a[0];
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      const n = a.length;
      let i = 0;
      for (;;) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let m = i;
        if (l < n && heapLess(a[l], a[m])) m = l;
        if (r < n && heapLess(a[r], a[m])) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        i = m;
      }
    }
    return top;
  }
}

interface Pred {
  pl: number;
  ps: number;
  op: AlignmentOp;
}

/**
 * 计算原文到 NFA 语言的最少码点编辑数，并在 <= k 时重建最优脚本。
 * 纯函数式核心（不依赖 React/DOM），可独立测试。
 */
export function approximateEdit(nfa: Nfa, input: string, kInput: number | undefined, options: ApproxOptions = {}): ApproxResult {
  const k = normalizeK(kInput ?? options.k ?? DEFAULT_APPROX_K);
  const maxWork = options.maxWork ?? DEFAULT_APPROX_MAX_WORK;
  const verifyBudget = options.verifyBudget ?? VERIFY_BUDGET;

  const points = toCodePoints(input);
  const n = points.length;
  const m = nfa.states.length;

  const updates: CostUpdate[] = [];
  const layers: LayerTrace[] = [];
  let updateSeq = 0;
  let expansions = 0;
  let relaxations = 0;
  let peakQueue = 0;
  let budgetHit = false;

  // dist[layer][state]：到达乘积顶点 (layer, state) 的最小代价。
  const dist: (number | null)[][] = Array.from({ length: n + 1 }, () => new Array<number | null>(m).fill(null));
  const prev: (Pred | null)[][] = Array.from({ length: n + 1 }, () => new Array<Pred | null>(m).fill(null));

  const pushUpdate = (
    layer: number,
    state: number,
    oldCost: number | null,
    newCost: number,
    via: AlignKind,
    detail: string,
    span: Span | null,
    cp: number | null,
  ): void => {
    updates.push({ seq: updateSeq++, layer, state, oldCost, newCost, via, detail, span, cp });
  };

  /** 尝试把 (layer, state) 的代价松弛为 nd；更优时记录前驱与更新轨迹。 */
  const relaxTo = (layer: number, state: number, nd: number, pred: Pred | null, via: AlignKind, detail: string, span: Span | null, cp: number | null): boolean => {
    const old = dist[layer][state];
    if (old !== null && nd >= old) return false;
    dist[layer][state] = nd;
    prev[layer][state] = pred;
    pushUpdate(layer, state, old, nd, via, detail, span, cp);
    return true;
  };

  const workTick = (): boolean => {
    relaxations += 1;
    if (relaxations > maxWork) {
      budgetHit = true;
      return false;
    }
    return true;
  };

  // 起点顶点 (0, nfa.start) 代价 0。
  relaxTo(
    0,
    nfa.start,
    0,
    null,
    'start',
    `产品图起点：原文位置 0、NFA 状态 #${nfa.start}，初始代价 0`,
    nfa.states[nfa.start]?.origin ?? null,
    null,
  );

  // 逐输入层计算。layer i 表示已处理 i 个原文码点。
  outer: for (let i = 0; i <= n; i++) {
    // ---- 层内最短路：ε 边权 0、插入字符边权 1（均不推进原文位置） ----
    const heap = new MinHeap();
    for (let q = 0; q < m; q++) {
      if (dist[i][q] !== null) heap.push({ c: dist[i][q] as number, q });
    }
    peakQueue = Math.max(peakQueue, heap.size);
    let layerPeak = heap.size;
    const updatesBeforeLayer = updates.length;
    let layerSettled = 0;

    while (heap.size > 0) {
      const node = heap.pop()!;
      if (node.c !== dist[i][node.q]) continue; // 过期堆项
      layerSettled += 1;
      expansions += 1;

      for (const edge of nfa.states[node.q].transitions) {
        if (!workTick()) break;
        if (edge.guard === null) {
          // 零长 ε 迁移：代价不变。
          const nd = node.c;
          const op: AlignmentOp = {
            kind: 'epsilon',
            srcPos: i,
            cp: null,
            oldCp: null,
            guardLabel: null,
            span: nfa.states[edge.to]?.origin ?? null,
            fromState: node.q,
            toState: edge.to,
            weight: 0,
            detail: `ε 零长边 #${node.q}→#${edge.to}，代价保持 ${nd}`,
          };
          if (relaxTo(i, edge.to, nd, { pl: i, ps: node.q, op }, 'epsilon', op.detail, op.span, null)) {
            heap.push({ c: nd, q: edge.to });
            layerPeak = Math.max(layerPeak, heap.size);
            peakQueue = Math.max(peakQueue, heap.size);
          }
        } else {
          // 插入：沿字符边把一个语言字符加入修正串，原文位置不动，代价 +1。
          const g = edge.guard;
          const cp = g.sampleCp;
          const nd = node.c + 1;
          const op: AlignmentOp = {
            kind: 'insert',
            srcPos: i,
            cp,
            oldCp: null,
            guardLabel: g.label,
            span: g.span,
            fromState: node.q,
            toState: edge.to,
            weight: 1,
            detail: `插入语言字符 ${cpLabel(cp)}（走字符边 "${g.label}"）#${node.q}→#${edge.to}，代价 ${node.c}→${nd}`,
          };
          if (relaxTo(i, edge.to, nd, { pl: i, ps: node.q, op }, 'insert', op.detail, g.span, cp)) {
            heap.push({ c: nd, q: edge.to });
            layerPeak = Math.max(layerPeak, heap.size);
            peakQueue = Math.max(peakQueue, heap.size);
          }
        }
      }
      if (budgetHit) break;
    }

    layers.push({
      pos: i,
      inputLabel: i < n ? (points[i].lone ? '孤立代理' : cpLabel(points[i].cp)) : null,
      costs: dist[i].slice(),
      settled: layerSettled,
      peakQueue: layerPeak,
      updates: updates.length - updatesBeforeLayer,
    });

    if (budgetHit) break outer;

    // ---- 消费边：处理原文第 i 个码点，进入层 i+1 ----
    if (i < n) {
      const src = points[i];
      for (let q = 0; q < m; q++) {
        const dc = dist[i][q];
        if (dc === null) continue;

        // 删除：原文码点不与任何语言字符对齐，状态不变、位置 +1，代价 +1。
        if (!workTick()) break;
        {
          const nd = dc + 1;
          const oldCp = src.cp;
          const op: AlignmentOp = {
            kind: 'delete',
            srcPos: i,
            cp: null,
            oldCp,
            guardLabel: null,
            span: nfa.states[q]?.origin ?? null,
            fromState: q,
            toState: q,
            weight: 1,
            detail: `删除原文码点 ${src.lone ? '孤立代理' : cpLabel(oldCp)}（原文位置 ${i}），状态 #${q} 不变，代价 ${dc}→${nd}`,
          };
          relaxTo(i + 1, q, nd, { pl: i, ps: q, op }, 'delete', op.detail, op.span, oldCp);
        }
        if (budgetHit) break;

        for (const edge of nfa.states[q].transitions) {
          if (!workTick()) break;
          if (edge.guard === null) continue; // ε 边已在本层内处理
          const g = edge.guard;
          const accepted = !src.lone && g.test(src.cp);
          if (accepted) {
            // 相同字符对齐（保留）：代价 0。
            const nd = dc;
            const op: AlignmentOp = {
              kind: 'keep',
              srcPos: i,
              cp: src.cp,
              oldCp: src.cp,
              guardLabel: g.label,
              span: g.span,
              fromState: q,
              toState: edge.to,
              weight: 0,
              detail: `原文码点 ${cpLabel(src.cp)} 与字符边 "${g.label}" 相同，保留并消费 #${q}→#${edge.to}，代价保持 ${nd}`,
            };
            relaxTo(i + 1, edge.to, nd, { pl: i, ps: q, op }, 'keep', op.detail, g.span, src.cp);
          } else {
            // 替换：该边不接受原码点；用边的代表码点替换，代价 1。
            // 此时代表码点必不等于原码点（若相等则 test 必为 true）。
            const cp = g.sampleCp;
            const nd = dc + 1;
            const op: AlignmentOp = {
              kind: 'replace',
              srcPos: i,
              cp,
              oldCp: src.cp,
              guardLabel: g.label,
              span: g.span,
              fromState: q,
              toState: edge.to,
              weight: 1,
              detail: `原文码点 ${src.lone ? '孤立代理' : cpLabel(src.cp)} 不被边 "${g.label}" 接受，替换为 ${cpLabel(cp)} #${q}→#${edge.to}，代价 ${dc}→${nd}`,
            };
            // 前驱是边的离开顶点 (i, q)；误写成 edge.to 会让重建路径自指/跨边。
            relaxTo(i + 1, edge.to, nd, { pl: i, ps: q, op }, 'replace', op.detail, g.span, cp);
          }
        }
        if (budgetHit) break;
      }
    }
  }

  const trace: ApproxTrace = {
    method: 'product-layer-dijkstra',
    updates,
    layers,
    expansions,
    relaxations,
    peakQueue,
    workBudget: maxWork,
    budgetHit,
    goalCost: dist[n][nfa.accept],
  };

  // 资源预算先耗尽：未完成，不能给 k 结论。
  if (budgetHit) {
    return {
      status: 'budget',
      k,
      inputLength: n,
      nfaStateCount: m,
      startState: nfa.start,
      acceptState: nfa.accept,
      distance: trace.goalCost,
      corrected: null,
      script: [],
      alignment: [],
      verification: null,
      trace,
      note: `近似搜索的资源预算（最多检查 ${maxWork} 条乘积图边）已耗尽（实际检查 ${relaxations} 条），计算尚未完成；这与编辑上限 k=${k} 是两类预算，不能据此判定超出 k。`,
    };
  }

  const goal = dist[n][nfa.accept];
  if (goal === null) {
    // 理论不可达：删除全部原文后可沿 NFA 插入一条最短语言串，乘积图必然可达。
    return {
      status: 'budget',
      k,
      inputLength: n,
      nfaStateCount: m,
      startState: nfa.start,
      acceptState: nfa.accept,
      distance: null,
      corrected: null,
      script: [],
      alignment: [],
      verification: null,
      trace,
      note: '乘积图已穷尽但未到达接受顶点，搜索未完成（内部异常）。',
    };
  }

  // 精确最优值已求出：只在 <= k 时交付。
  if (goal > k) {
    return {
      status: 'exceeded-k',
      k,
      inputLength: n,
      nfaStateCount: m,
      startState: nfa.start,
      acceptState: nfa.accept,
      distance: goal,
      corrected: null,
      script: [],
      alignment: [],
      verification: null,
      trace,
      note: `最少码点编辑数为 ${goal}，大于编辑上限 k=${k}：乘积图已按 (输入位置 × NFA 状态) 穷尽松弛，所有代价 ≤ ${k} 的候选均已排除；正则语言虽无限，最短路不依赖枚举生成串。`,
    };
  }

  // ---- 前驱重建：从目标顶点沿 pred 回溯到 (0, start) ----
  const chain: AlignmentOp[] = [];
  let cl = n;
  let cq = nfa.accept;
  const seen = new Set<string>();
  let reconstructError: string | null = null;
  while (cl !== 0 || cq !== nfa.start) {
    const key = `${cl}:${cq}`;
    if (seen.has(key)) {
      reconstructError = `前驱链在顶点 (${cl},#${cq}) 出现环`;
      break;
    }
    seen.add(key);
    const p = prev[cl][cq];
    if (!p) {
      reconstructError = `顶点 (${cl},#${cq}) 缺少前驱，无法重建脚本`;
      break;
    }
    chain.push(p.op);
    cl = p.pl;
    cq = p.ps;
    if (seen.size > (n + 1) * m + 16) {
      reconstructError = '前驱链长度超过乘积顶点数，疑似环';
      break;
    }
  }
  if (reconstructError) {
    return {
      status: 'budget',
      k,
      inputLength: n,
      nfaStateCount: m,
      startState: nfa.start,
      acceptState: nfa.accept,
      distance: goal,
      corrected: null,
      script: [],
      alignment: [],
      verification: null,
      trace,
      note: '最优路径重建失败：' + reconstructError,
    };
  }
  const pathOps = chain.reverse();

  // ---- 按对齐路径顺序生成编辑脚本，同时用单遍对齐扫描确定每步在当前串中的位置 ----
  // cur 是工作码点串中“下一个原文锚点”的位置：插入落在 cur 并使 cur 前进；
  // 保留/替换消费一个原码点并使 cur 前进；删除后字符前移、cur 不动。
  const arr: number[] = points.map((p) => p.cp);
  const script: EditStep[] = [];
  let stepId = 0;
  let cur = 0;
  for (const op of pathOps) {
    if (op.kind === 'epsilon') continue;
    if (op.kind === 'insert') {
      const applyPos = cur;
      const cp = op.cp as number;
      script.push({
        id: stepId++,
        kind: 'insert',
        origPos: op.srcPos,
        applyPos,
        oldCp: null,
        newCp: cp,
        guardLabel: op.guardLabel,
        span: op.span,
        detail: op.detail,
      });
      arr.splice(applyPos, 0, cp);
      cur += 1;
    } else if (op.kind === 'keep') {
      // 对齐到的原文码点应位于 cur。
      cur += 1;
    } else if (op.kind === 'replace') {
      const applyPos = cur;
      const cp = op.cp as number;
      script.push({
        id: stepId++,
        kind: 'replace',
        origPos: op.srcPos,
        applyPos,
        oldCp: op.oldCp,
        newCp: cp,
        guardLabel: op.guardLabel,
        span: op.span,
        detail: op.detail,
      });
      arr.splice(applyPos, 1, cp);
      cur += 1;
    } else if (op.kind === 'delete') {
      const applyPos = cur;
      script.push({
        id: stepId++,
        kind: 'delete',
        origPos: op.srcPos,
        applyPos,
        oldCp: op.oldCp,
        newCp: null,
        guardLabel: null,
        span: op.span,
        detail: op.detail,
      });
      arr.splice(applyPos, 1);
      // 删除后后续字符前移，cur 不前进。
    }
  }

  let corrected: string;
  try {
    corrected = String.fromCodePoint(...arr);
  } catch (e) {
    return {
      status: 'budget',
      k,
      inputLength: n,
      nfaStateCount: m,
      startState: nfa.start,
      acceptState: nfa.accept,
      distance: goal,
      corrected: null,
      script: [],
      alignment: pathOps,
      verification: null,
      trace,
      note: '修正串码点拼接失败：' + String(e),
    };
  }

  // ---- 独立核验 1：通用回放函数重放脚本 ----
  const replay = applyEditScript(input, script);

  // ---- 独立核验 2：代价一致性 ----
  const pathCost = pathOps.reduce((s, op) => s + op.weight, 0);
  const scriptCost = script.length; // 每个 insert/delete/replace 代价恰为 1
  const costConsistent = pathCost === goal && scriptCost === goal && scriptCost === pathCost;

  // ---- 独立核验 3：不同实现的 Thompson 集合模拟机对修正串整串匹配 ----
  const matchRes = runNfa(nfa, corrected, verifyBudget);
  const nfaMatch = matchRes.verdict === 'match';

  const checks: string[] = [];
  checks.push(replay.ok ? `脚本回放得到修正串（${scriptCost} 步）` : `脚本回放失败：${replay.error}`);
  checks.push(costConsistent ? `脚本代价 ${scriptCost} = 路径权和 ${pathCost} = 最少代价 ${goal}` : `代价不一致：脚本 ${scriptCost} / 路径 ${pathCost} / DP ${goal}`);
  checks.push(nfaMatch ? 'Thompson 模拟机整串匹配修正串：通过' : `Thompson 模拟机整串匹配：${matchRes.verdict}${matchRes.budgetNote ? '（' + matchRes.budgetNote + '）' : ''}`);

  const verification: ApproxVerification = {
    replayOk: replay.ok && replay.text === corrected,
    replayError: replay.ok ? null : replay.error ?? '回放结果与重建修正串不一致',
    scriptCost,
    pathCost,
    distance: goal,
    costConsistent,
    nfaVerdict: matchRes.verdict,
    nfaMatch,
    ok: replay.ok && replay.text === corrected && costConsistent && nfaMatch,
    checks,
  };

  if (!verification.ok) {
    // 核验不过绝不交付“只改显示文本”的建议。
    return {
      status: 'budget',
      k,
      inputLength: n,
      nfaStateCount: m,
      startState: nfa.start,
      acceptState: nfa.accept,
      distance: goal,
      corrected: null,
      script: [],
      alignment: pathOps,
      verification,
      trace,
      note: '最优路径已求出，但交付前独立核验未全部通过，已拒绝交付修正脚本：' + checks.join('；'),
    };
  }

  return {
    status: 'found',
    k,
    inputLength: n,
    nfaStateCount: m,
    startState: nfa.start,
    acceptState: nfa.accept,
    distance: goal,
    corrected,
    script,
    alignment: pathOps,
    verification,
    trace,
    note: `最少码点编辑数 d=${goal} ≤ k=${k}：已交付一条等价最优修正串与 ${scriptCost} 步编辑脚本；脚本回放、代价核算与独立整串匹配均核验通过。`,
  };
}
