// 近似输入解释面板：把引擎求出的“最少码点编辑 + 最优脚本 + 真实轨迹”
// 变成可检查、可联动、可采用的界面。所有结论都来自 ApproxResult，
// 不产生任何无法复验的“显示层建议”。
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { approximate, compile, DEFAULT_APPROX_K } from '../engine/index';
import type { CompiledRegex } from '../engine/index';
import type { ApproxResult, CostUpdate, EditStep, Span } from '../engine/index';
import { cpLabel, toCodePoints } from '../engine/utf';

interface ApproxPanelProps {
  compiled: CompiledRegex | null;
  /** 主实验当前表达式原文（可能与本次计算快照不同 → 旧结论作废）。 */
  pattern: string;
  /** 主实验当前输入原文。 */
  input: string;
  onPatternChange: (v: string) => void;
  onInputChange: (v: string) => void;
  /** 联动左侧表达式编辑器 / NFA / AST 的源码区间高亮。 */
  onHoverSpan: (span: Span | null) => void;
  onNotify: (msg: string) => void;
}

interface ApproxExample {
  id: string;
  /** 按钮上的简短标识，显式标注该示例自己的原输入。 */
  chip: string;
  pattern: string;
  input: string;
  k: number;
  expect: string;
}

// 内置示例同时是题目口径的回归演示；每个芯片都带原输入标注。
const EXAMPLES: ApproxExample[] = [
  { id: 'ab-insert', chip: 'ab+c ← 原文 ac', pattern: 'ab+c', input: 'ac', k: 1, expect: '补一个 b → abc（d=1）' },
  { id: 'ab-delete', chip: 'ab+c ← 原文 abxc', pattern: 'ab+c', input: 'abxc', k: 1, expect: '删 x → abc（d=1）' },
  { id: 'star-empty', chip: 'a* ← 原文空串', pattern: 'a*', input: '', k: 0, expect: '空串属于 a*（d=0）' },
  { id: 'dot-emoji', chip: '. ← 原文 😀', pattern: '.', input: '😀', k: 0, expect: '表情是一个码点（d=0）' },
  { id: 'long-prefix', chip: 'abcdefgh ← 原文 abcdefg', pattern: 'abcdefgh', input: 'abcdefg', k: 1, expect: '长公共前缀，末尾补 h（d=1）' },
  { id: 'star-bbb', chip: 'a* ← 原文 bbb', pattern: 'a*', input: 'bbb', k: 2, expect: '无限语言：精确 d=3 > k=2' },
];

interface RunSnapshot {
  pattern: string;
  input: string;
  k: number;
  result: ApproxResult;
}

const VIA_LABEL: Record<string, string> = {
  start: '起点',
  epsilon: 'ε 零长',
  insert: '插入',
  keep: '保留',
  replace: '替换',
  delete: '删除',
};

const UPDATE_LOG_CAP = 80;

export function ApproxPanel({
  compiled,
  pattern,
  input,
  onPatternChange,
  onInputChange,
  onHoverSpan,
  onNotify,
}: ApproxPanelProps) {
  const [kDraft, setKDraft] = useState<number>(DEFAULT_APPROX_K);
  const [run, setRun] = useState<RunSnapshot | null>(null);
  const [focusStepId, setFocusStepId] = useState<number | null>(null);
  const [focusUpdateSeq, setFocusUpdateSeq] = useState<number | null>(null);
  const [confirmUse, setConfirmUse] = useState(false);
  const [showAllUpdates, setShowAllUpdates] = useState(false);
  const didInit = useRef(false);

  const runCompute = (p: string, s: string, kk: number, c: CompiledRegex | null) => {
    if (!c) return;
    const result = approximate(c, s, kk);
    setRun({ pattern: p, input: s, k: kk, result });
    setFocusStepId(null);
    setFocusUpdateSeq(null);
    setConfirmUse(false);
    setShowAllUpdates(false);
  };

  // 打开页签即按主实验当前参数真实计算一次；之后只由按钮/示例驱动。
  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;
    runCompute(pattern, input, kDraft, compiled);
    // 仅在挂载时执行一次，参数变化走显式“计算”与示例载入。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 快照参数与主实验当前参数任一不同 → 旧最优性说明作废。
  const stale = run !== null && (run.pattern !== pattern || run.input !== input || run.k !== kDraft);
  const result = run?.result ?? null;

  const handleComputeClick = () => runCompute(pattern, input, kDraft, compiled);

  const handleExample = (ex: ApproxExample) => {
    // 同步主实验的表达式与原文（左侧编辑器/输入框随之更新），并用显式参数立即计算。
    onPatternChange(ex.pattern);
    onInputChange(ex.input);
    setKDraft(ex.k);
    const c = compile(ex.pattern);
    if (c.ok && c.compiled) runCompute(ex.pattern, ex.input, ex.k, c.compiled);
  };

  const focusedStep = result?.script.find((s) => s.id === focusStepId) ?? null;
  const focusedUpdate = result?.trace.updates.find((u) => u.seq === focusUpdateSeq) ?? null;
  const focusSpan: Span | null = focusedStep?.span ?? focusedUpdate?.span ?? null;
  const focusSourceText = focusSpan && run ? run.pattern.slice(focusSpan.start, focusSpan.end) : null;

  const selectStep = (step: EditStep) => {
    setFocusStepId(step.id);
    setFocusUpdateSeq(null);
    onHoverSpan(step.span);
  };

  const selectUpdate = (u: CostUpdate) => {
    setFocusUpdateSeq(u.seq);
    setFocusStepId(null);
    onHoverSpan(u.span);
  };

  const confirmUseAsInput = () => {
    if (!run?.result.corrected) return;
    const next = run.result.corrected;
    onInputChange(next); // 确认后才覆盖主输入；本面板快照保留原输入标注并进入作废态。
    setConfirmUse(false);
    onNotify(`已把修正串 ${next === '' ? 'ε（空串）' : JSON.stringify(next)} 设为新的实验输入；旧近似结论已按新原文作废，可重新计算`);
  };

  // 原文码点与脚本锚点映射（删除/替换锚定原码点；插入锚定在某原码点之前）。
  const origPoints = useMemo(() => (run ? toCodePoints(run.input) : []), [run]);
  const stepAnchors = useMemo(() => {
    const atCp = new Map<number, EditStep>();
    const insertsBefore = new Map<number, EditStep[]>();
    result?.script.forEach((s) => {
      if (s.kind === 'insert') {
        const arr = insertsBefore.get(s.origPos) ?? [];
        arr.push(s);
        insertsBefore.set(s.origPos, arr);
      } else {
        atCp.set(s.origPos, s);
      }
    });
    return { atCp, insertsBefore };
  }, [result]);

  // 修正串 token：由对齐路径投影出目标字符，并挂回对应脚本步骤 id。
  const targetTokens = useMemo(() => {
    if (!result) return [] as { cp: number; stepId: number | null; kind: string }[];
    const tokens: { cp: number; stepId: number | null; kind: string }[] = [];
    let si = 0;
    for (const op of result.alignment) {
      if (op.kind === 'keep') {
        tokens.push({ cp: op.cp ?? 0, stepId: null, kind: 'keep' });
      } else if (op.kind === 'insert' || op.kind === 'replace') {
        const step = result.script[si];
        si += 1;
        tokens.push({ cp: op.cp ?? 0, stepId: step?.id ?? null, kind: op.kind });
      } else if (op.kind === 'delete') {
        si += 1;
      }
    }
    return tokens;
  }, [result]);

  const updatesShown = showAllUpdates ? result?.trace.updates ?? [] : (result?.trace.updates.slice(0, UPDATE_LOG_CAP) ?? []);
  const linkageReady = result?.status === 'found' && result.corrected !== null && result.verification?.ok === true;

  const hoverStep = (span: Span | null) => () => onHoverSpan(span);

  return (
    <section className="panel approx-panel" aria-label="近似输入解释面板">
      <h2>近似输入解释：被拒输入最少改几个码点能通过？</h2>
      <p className="hint-text">
        在「输入位置 × NFA 状态」乘积图上求码点编辑最短路：插入 / 删除 / 替换各代价 1、相同码点为 0，
        不把交换算一次、不把表情拆成两个单位；正则语言即使无限也不枚举生成示例。
        仅当精确最少值 ≤ k，且脚本回放、代价核算与独立整串复验全部通过时才交付修正串。
      </p>

      <div className="approx-controls">
        <label className="approx-k-label">
          编辑上限 k（非负整数）
          <input
            className="approx-k-input"
            type="number"
            min={0}
            step={1}
            value={kDraft}
            aria-label="近似编辑上限 k"
            onChange={(e) => setKDraft(Math.max(0, Math.trunc(Number(e.target.value) || 0)))}
          />
        </label>
        <button className="primary approx-compute" onClick={handleComputeClick} disabled={!compiled}>
          计算近似修正
        </button>
        {stale && <span className="approx-stale-flag">参数已变更 · 旧结论已作废</span>}
      </div>

      <div className="approx-examples" aria-label="近似示例（芯片标注各自原输入）">
        {EXAMPLES.map((ex) => (
          <button key={ex.id} className="chip approx-example" onClick={() => handleExample(ex)} title={ex.expect}>
            <b className="approx-ex-pattern mono">{ex.pattern === '' ? 'ε' : ex.pattern}</b>
            <span className="approx-ex-input">原输入：{ex.input === '' ? '∅（空串）' : `“${ex.input}”`}</span>
            <span className="approx-ex-expect">{ex.expect}</span>
          </button>
        ))}
      </div>

      {!compiled && (
        <div className="placeholder approx-no-compile">
          <p className="error-text">表达式未通过解析，近似解释需要合法的基础表达式。</p>
          <p className="hint-text">请先修正左侧表达式编辑器中的语法错误；本面板不会对非法表达式产出任何“建议”。</p>
        </div>
      )}

      {!run && compiled && <p className="hint-text">点击「计算近似修正」，或选择上方内置示例开始。</p>}

      {run && result && (
        <div className={`approx-result ${stale ? 'is-stale' : ''}`}>
          {stale && (
            <div className="approx-stale-banner" role="alert">
              ⚠ 当前表达式 / 原文 / k 已与本次计算快照不同（快照：表达式{' '}
              <code>{run.pattern === '' ? 'ε' : run.pattern}</code>、原输入{' '}
              <code>{run.input === '' ? '∅' : run.input}</code>、k={run.k}）。旧的最优性说明
              <b> 已作废</b>，下方内容仅作带原输入标注的历史记录；请按当前参数重新计算。
            </div>
          )}

          <div className={`approx-status status-${result.status}`} role="status">
            {result.status === 'found' && (
              <>
                ✅ 最优解释：最少码点编辑数 <b className="mono">d={result.distance}</b> ≤ k={result.k}，
                交付 {result.script.length} 步等价最优脚本（每步可回放，结果已独立整串复验）。
              </>
            )}
            {result.status === 'exceeded-k' && (
              <>
                ⛔ 超出编辑上限：精确最少码点编辑数 <b className="mono">d={result.distance}</b> &gt; k={result.k}。
                乘积图已按 (输入位置 × NFA 状态) 穷尽松弛，k 以内的全部候选均已排除。
              </>
            )}
            {result.status === 'budget' && (
              <>
                ⏳ 计算资源耗尽：<b>尚未完成</b>（已松弛 {result.trace.relaxations}/{result.trace.workBudget} 条乘积图边）。
                这是计算资源预算，与编辑上限 k={result.k} 是两类预算，不能据此判定“超出 k”。
              </>
            )}
          </div>
          <p className="hint-text approx-note">{result.note}</p>

          {linkageReady && (
            <>
              <div className="approx-linkage">
                {/* 原文车道 */}
                <div className="approx-lane">
                  <div className="approx-lane-label">
                    原文（快照原输入 {run.input === '' ? '∅ 空串' : `“${run.input}”`}，{origPoints.length} 码点）· 点击码点联动动作与表达式
                  </div>
                  <div className="approx-cp-row">
                    {origPoints.map((p, i) => (
                      <Fragment key={`orig-${i}`}>
                        {(stepAnchors.insertsBefore.get(i) ?? []).map((s) => (
                          <button
                            key={`ins-before-${i}-${s.id}`}
                            className={`approx-cp approx-ins ${focusStepId === s.id ? 'is-focus' : ''}`}
                            onClick={() => selectStep(s)}
                            onMouseEnter={hoverStep(s.span)}
                            onMouseLeave={() => onHoverSpan(null)}
                            title={`在原码点位置 ${i} 前插入 ${cpLabel(s.newCp ?? 0)}`}
                            aria-label={`插入 ${cpLabel(s.newCp ?? 0)} 于位置 ${i} 前`}
                          >
                            <span className="approx-cp-glyph">+{cpLabel(s.newCp ?? 0)}</span>
                            <span className="approx-cp-idx">插@{i}</span>
                          </button>
                        ))}
                        {(() => {
                          const anchor = stepAnchors.atCp.get(i);
                          return (
                            <button
                              className={`approx-cp ${anchor ? `marked mark-${anchor.kind}` : ''} ${
                                focusStepId === anchor?.id ? 'is-focus' : ''
                              } ${p.lone ? 'lone' : ''}`}
                              onClick={() => anchor && selectStep(anchor)}
                              onMouseEnter={anchor ? hoverStep(anchor.span) : undefined}
                              onMouseLeave={() => onHoverSpan(null)}
                              title={`原文码点 ${cpLabel(p.cp)}（码点位置 ${i}）${anchor ? `；对应动作：${anchor.kind}` : ''}`}
                              aria-label={`原文第 ${i + 1} 个码点 ${cpLabel(p.cp)}`}
                            >
                              <span className="approx-cp-glyph">{p.lone ? '�' : cpLabel(p.cp)}</span>
                              <span className="approx-cp-idx">{i}</span>
                            </button>
                          );
                        })()}
                      </Fragment>
                    ))}
                    {(stepAnchors.insertsBefore.get(origPoints.length) ?? []).map((s) => (
                      <button
                        key={`ins-end-${s.id}`}
                        className={`approx-cp approx-ins ${focusStepId === s.id ? 'is-focus' : ''}`}
                        onClick={() => selectStep(s)}
                        onMouseEnter={hoverStep(s.span)}
                        onMouseLeave={() => onHoverSpan(null)}
                        title={`在原文末尾（位置 ${origPoints.length}）插入 ${cpLabel(s.newCp ?? 0)}`}
                        aria-label={`末尾插入 ${cpLabel(s.newCp ?? 0)}`}
                      >
                        <span className="approx-cp-glyph">+{cpLabel(s.newCp ?? 0)}</span>
                        <span className="approx-cp-idx">插@{origPoints.length}</span>
                      </button>
                    ))}
                    {origPoints.length === 0 && (
                      <span className="approx-empty-lane mono">ε（原文为空串）</span>
                    )}
                  </div>
                </div>

                {/* 编辑动作车道 */}
                <div className="approx-lane">
                  <div className="approx-lane-label">编辑动作脚本（{result.script.length} 步；代价合计 {result.verification?.scriptCost ?? result.script.length}，每步都可回放作用）</div>
                  {result.script.length === 0 ? (
                    <p className="hint-text">无需编辑：原文本身已属于该表达式语言（d=0），修正串就是原文。</p>
                  ) : (
                    <ol className="approx-steps">
                      {result.script.map((s) => (
                        <li key={s.id}>
                          <button
                            className={`approx-step-row step-${s.kind} ${focusStepId === s.id ? 'selected' : ''}`}
                            onClick={() => selectStep(s)}
                            onMouseEnter={hoverStep(s.span)}
                            onMouseLeave={() => onHoverSpan(null)}
                            aria-pressed={focusStepId === s.id}
                          >
                            <span className={`step-kind-badge kind-${s.kind}`}>
                              {s.kind === 'insert' ? '插入' : s.kind === 'delete' ? '删除' : '替换'}
                            </span>
                            <span className="step-text">{s.detail}</span>
                            <span className="step-pos mono">原位置 {s.origPos} / 回放位置 {s.applyPos}</span>
                            {s.guardLabel && <span className="step-guard mono">表达式边 “{s.guardLabel}”</span>}
                          </button>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>

                {/* 修正串车道 */}
                <div className="approx-lane">
                  <div className="approx-lane-label">
                    修正串（{result.corrected === null ? 0 : [...result.corrected].length} 码点）· 经 Thompson 模拟机整串匹配复验
                  </div>
                  <div className="approx-cp-row corrected-row">
                    {targetTokens.map((t, i) => (
                      <button
                        key={`tok-${i}`}
                        className={`approx-cp approx-tok tok-${t.kind} ${t.stepId !== null && focusStepId === t.stepId ? 'is-focus' : ''}`}
                        onClick={() => {
                          const s = result.script.find((x) => x.id === t.stepId);
                          if (s) selectStep(s);
                        }}
                        title={`修正串码点 ${cpLabel(t.cp)}（位置 ${i}）`}
                        aria-label={`修正串第 ${i + 1} 个码点 ${cpLabel(t.cp)}`}
                      >
                        <span className="approx-cp-glyph">{cpLabel(t.cp)}</span>
                        <span className="approx-cp-idx">{i}</span>
                      </button>
                    ))}
                    {targetTokens.length === 0 && <span className="approx-empty-lane mono">ε（修正串为空串）</span>}
                  </div>
                </div>

                {/* 表达式位置联动状态 */}
                <div className="approx-span-link">
                  <span className="approx-lane-label">表达式位置：</span>
                  {focusSpan && focusSourceText !== null ? (
                    <span className="approx-span-detail">
                      <code className="approx-span-code">{focusSourceText === '' ? '（空区间）' : focusSourceText}</code>
                      <span className="hint-text">
                        源码区间 [{focusSpan.start}, {focusSpan.end})；左侧表达式编辑器已高亮该片段，
                        切到「Thompson 自动机」页签可见对应状态/边高亮。
                      </span>
                      <button onClick={() => onHoverSpan(focusSpan)}>重新高亮表达式</button>
                    </span>
                  ) : (
                    <span className="hint-text">点击任一编辑动作、原文/修正串码点或下方代价更新行，即可联动高亮表达式源码与 NFA 位置。</span>
                  )}
                </div>

                {/* 确认后采用为新输入 */}
                <div className="approx-use-row">
                  {!confirmUse ? (
                    <button className="primary approx-use-btn" onClick={() => setConfirmUse(true)}>
                      把修正串「{result.corrected === '' ? 'ε 空串' : result.corrected}」设为新的基础实验输入
                    </button>
                  ) : (
                    <div className="approx-confirm" role="dialog" aria-label="确认替换输入">
                      <p>
                        确认用修正串 <code>{result.corrected === '' ? 'ε（空串）' : result.corrected}</code> 替换左侧当前输入文本吗？
                      </p>
                      <p className="hint-text">确认前不会覆盖原文；本次结果仍标注其原输入「{run.input === '' ? '∅' : run.input}」，替换后旧最优性说明作废，需重新计算。</p>
                      <div className="step-controls">
                        <button className="primary" onClick={confirmUseAsInput}>确认替换</button>
                        <button onClick={() => setConfirmUse(false)}>取消</button>
                      </div>
                    </div>
                  )}
                </div>

                {result.verification && (
                  <div className="approx-verify">
                    <div className={`verify-head ${result.verification.ok ? 'ok' : 'bad'}`}>
                      {result.verification.ok ? '✓ 交付前独立核验全部通过' : '✕ 核验未通过，已拒绝交付'}
                    </div>
                    <ul>
                      {result.verification.checks.map((c, i) => (
                        <li key={i}>{c}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </>
          )}

          {/* 真实求值轨迹：指标 + 分层代价网格 + 更新流水 */}
          <div className="approx-trace">
            <h3>所选方法的真实求值轨迹（{result.trace.method}）</h3>
            <div className="metrics approx-metrics">
              <div><span>精确最少代价 d</span><b>{result.distance ?? '—'}</b></div>
              <div><span>展开顶点数</span><b>{result.trace.expansions}</b></div>
              <div><span>松弛边数 / 工作预算</span><b>{result.trace.relaxations}/{result.trace.workBudget}</b></div>
              <div><span>峰值候选队列</span><b>{result.trace.peakQueue}</b></div>
              <div><span>代价更新条数</span><b>{result.trace.updates.length}</b></div>
              <div><span>输入码点 / NFA 状态</span><b>{result.inputLength}/{result.nfaStateCount}</b></div>
            </div>

            <div className="approx-grid-wrap">
              <table className="approx-grid" aria-label="分层最小代价网格">
                <thead>
                  <tr>
                    <th className="grid-corner">层 i（已处理码点）</th>
                    <th>本层消费</th>
                    {Array.from({ length: result.nfaStateCount }, (_, q) => (
                      <th key={q} className={q === result.acceptState ? 'col-accept' : ''}>
                        #{q}{q === result.acceptState ? ' 接受' : ''}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.trace.layers.map((l) => (
                    <tr key={l.pos} className={l.pos === result.inputLength ? 'row-goal-layer' : ''}>
                      <td className="mono grid-rowhead">
                        {l.pos}
                        {l.pos === result.inputLength ? '（终点层）' : ''}
                      </td>
                      <td className="mono">{l.inputLabel ?? '—'}</td>
                      {l.costs.map((c, q) => (
                        <td
                          key={q}
                          className={`num grid-cell ${c === null ? 'cell-null' : ''} ${
                            l.pos === result.inputLength && q === result.acceptState ? 'cell-goal' : ''
                          } ${q === result.acceptState ? 'col-accept' : ''}`}
                        >
                          {c === null ? '·' : c}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="hint-text">
              单元格为该输入层下每个 NFA 状态的最小代价（· 表示不可达）；终点层接受态高亮格即精确最少 d。
              各层队列峰值：{result.trace.layers.map((l) => `L${l.pos}=${l.peakQueue}`).join('、')}；
              各层定型展开：{result.trace.layers.map((l) => `L${l.pos}=${l.settled}`).join('、')}。
            </p>

            <div className="approx-updates-head">
              <h4>代价更新流水（每次最小代价被更优值覆盖，点击可联动表达式）</h4>
              {result.trace.updates.length > UPDATE_LOG_CAP && (
                <button onClick={() => setShowAllUpdates((v) => !v)}>
                  {showAllUpdates ? '收起更新流水' : `展开全部 ${result.trace.updates.length} 条`}
                </button>
              )}
            </div>
            <div className="approx-update-log">
              {updatesShown.map((u) => (
                <button
                  key={u.seq}
                  className={`approx-update-row via-${u.via} ${focusUpdateSeq === u.seq ? 'selected' : ''}`}
                  onClick={() => selectUpdate(u)}
                  title={u.detail}
                >
                  <span className="up-seq mono">#{u.seq}</span>
                  <span className="up-layer mono">L{u.layer}</span>
                  <span className="up-state mono">q{u.state}</span>
                  <span className={`up-via via-badge via-${u.via}`}>{VIA_LABEL[u.via] ?? u.via}</span>
                  <span className="up-cost mono">{u.oldCost === null ? '∅' : u.oldCost}→{u.newCost}</span>
                  <span className="up-detail">{u.detail}</span>
                </button>
              ))}
              {result.trace.updates.length === 0 && <p className="hint-text">无代价更新记录。</p>}
            </div>
          </div>

          <div className="explain-box approx-method-box">
            <h3>为什么这是“最优”，而不是“枚举几条示例后最近的那个”</h3>
            <ol>
              <li>
                乘积图顶点只有 (输入码点位置 i) × (NFA 状态 q) 共 (n+1)·|Q| 个；每条 NFA 字符边生成
                保留(0) / 替换(1) / 插入(1) 三类对齐边，ε 边权 0，删除边权 1，图是有限的。
              </li>
              <li>
                逐输入位置分层、层内用 0/1 权 Dijkstra 松弛 ε 与插入路径；完整松弛后目标顶点
                (n, 接受态) 的最短代价就是原文到语言中<b>任意</b>字符串的最少码点编辑数。
                <code>a*</code>、<code>.*</code> 等无限语言不需要、也不会靠枚举生成串来定最近。
              </li>
              <li>
                前驱链重建一条等价最优脚本（等价最优可任选）；脚本经通用回放逐作用、代价独立核算，
                再用与本 DP 不同实现的 Thompson 集合模拟机对修正串做整串匹配，全部通过才交付。
              </li>
              <li>
                k 是交付阈值：d&gt;k 才报“超出编辑上限”（k 内候选已穷尽排除）；maxWork 是计算资源预算，
                先耗尽只报“尚未完成”。改表达式、原文或 k 后本快照立即标废，旧例子始终保留其原输入标注。
              </li>
            </ol>
          </div>
        </div>
      )}
    </section>
  );
}
