// @vitest-environment jsdom
// 近似输入解释面板的真实 DOM 集成测试：
// 页签入口、内置示例真实求值、原文/动作/修正串/表达式联动、
// 确认后才覆盖输入、参数变更作废旧结论、k 阈值结论。
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from './App';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  Element.prototype.scrollIntoView = function () {};
});

afterEach(() => {
  act(() => container.remove());
});

const flush = () => new Promise((r) => setTimeout(r, 0));

async function mount() {
  await act(async () => {
    createRoot(container).render(<App />);
    await flush();
  });
}

const buttonByText = (text: string, root: ParentNode = container): HTMLButtonElement => {
  const btn = [...root.querySelectorAll('button')].find((b) =>
    b.textContent?.includes(text),
  ) as HTMLButtonElement | undefined;
  if (!btn) throw new Error(`找不到按钮：${text}`);
  return btn;
};

const click = async (el: HTMLElement) => {
  await act(async () => {
    el.click();
    await flush();
  });
};

const setNumberInput = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    await flush();
  });
};

const setTextarea = async (ta: HTMLTextAreaElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(ta, value);
    ta.dispatchEvent(new window.Event('input', { bubbles: true }));
    await flush();
  });
};

function approxPanel(): HTMLElement {
  const el = container.querySelector('.approx-panel');
  if (!el) throw new Error('近似面板未渲染');
  return el as HTMLElement;
}

function exampleChip(labelPart: string): HTMLButtonElement {
  const chips = [...approxPanel().querySelectorAll<HTMLButtonElement>('.approx-example')];
  const chip = chips.find((b) => b.textContent?.includes(labelPart));
  if (!chip) throw new Error(`找不到示例芯片：${labelPart}；现有：${chips.map((c) => c.textContent).join(' | ')}`);
  return chip;
}

describe('ApproxPanel 真实 DOM 交互', () => {
  it('从拒绝结论的入口打开页签：默认实验自动求值，轨迹网格与更新流水来自真实计算', async () => {
    await mount();
    // 默认 (a|aa)*b / aaaa 为拒绝，左侧出现近似解释入口
    const entry = container.querySelector('.approx-entry-btn') as HTMLButtonElement;
    expect(entry).toBeTruthy();
    await click(entry);
    const panel = approxPanel();
    expect(panel.textContent).toContain('近似输入解释');
    // 挂载即按默认参数算出 d=1 的最优解释
    const status = panel.querySelector('.approx-status') as HTMLElement;
    expect(status.classList.contains('status-found')).toBe(true);
    expect(status.textContent).toMatch(/d=1/);
    // 轨迹网格：层数 = 输入码点+1 = 5；列数 = 1 行头 + 消费列 + 12 个 NFA 状态
    const gridRows = panel.querySelectorAll('.approx-grid tbody tr');
    expect(gridRows).toHaveLength(5);
    expect(panel.querySelectorAll('.approx-update-row').length).toBeGreaterThan(0);
    expect(panel.querySelector('.cell-goal')).toBeTruthy();
    // 指标区有真实展开/峰值数字
    expect(panel.textContent).toMatch(/展开顶点数/);
    expect((panel.querySelector('.approx-metrics b') as HTMLElement).textContent).toBe('1'); // d=1
  });

  it('ab+c / ac 示例：补 b → abc，点动作联动高亮编辑器中的 b 片段', async () => {
    await mount();
    await click(buttonByText('近似输入解释'));
    await click(exampleChip('“ac”'));
    const panel = approxPanel();

    const status = panel.querySelector('.approx-status') as HTMLElement;
    expect(status.classList.contains('status-found')).toBe(true);
    expect(status.textContent).toMatch(/d=1/);
    expect(panel.textContent).toContain('abc');

    const stepRows = panel.querySelectorAll('.approx-step-row');
    expect(stepRows).toHaveLength(1);
    expect(stepRows[0].textContent).toContain('插入');
    expect(stepRows[0].textContent).toContain('b');

    // 修正串车道含 abc 三个码点 token，且插入的 b 带 tok-insert
    const correctedRow = panel.querySelector('.corrected-row') as HTMLElement;
    expect(correctedRow.querySelectorAll('.approx-cp')).toHaveLength(3);
    expect(correctedRow.querySelector('.tok-insert')?.textContent).toContain('b');

    // 点击动作行 → App 级 activeSpan 联动：左侧表达式编辑器叠加高亮 b
    await click(stepRows[0] as HTMLButtonElement);
    const hl = container.querySelector('.editor-overlay .hl-span') as HTMLElement | null;
    expect(hl).not.toBeNull();
    expect(hl!.textContent).toBe('b');
    // 动作行进入选中态
    expect(stepRows[0].classList.contains('selected')).toBe(true);
  });

  it('ab+c / abxc 示例：删除 x → abc，删除锚点标在原文位置 2', async () => {
    await mount();
    await click(buttonByText('近似输入解释'));
    await click(exampleChip('“abxc”'));
    const panel = approxPanel();
    const stepBadge = panel.querySelector('.approx-step-row .step-kind-badge') as HTMLElement;
    expect(stepBadge.textContent).toBe('删除');
    const row = panel.querySelector('.approx-step-row') as HTMLElement;
    expect(row.textContent).toContain('原位置 2');
    // 原文车道中位置 2 的 x 码点被标为删除
    const marked = panel.querySelector('.approx-cp.mark-delete') as HTMLElement;
    expect(marked.textContent).toContain('x');
    // 独立核验通过提示存在
    expect(panel.textContent).toContain('交付前独立核验全部通过');
  });

  it('采用修正串需确认：确认前不覆盖原文，确认后写入主输入且旧结论标废，重算得 d=0', async () => {
    await mount();
    await click(buttonByText('近似输入解释'));
    await click(exampleChip('“ac”'));
    const inputEditor = container.querySelector('textarea.input-editor') as HTMLTextAreaElement;
    expect(inputEditor.value).toBe('ac');

    // 点击“设为新输入”仅弹出确认框，原文不变
    await click(approxPanel().querySelector('.approx-use-btn') as HTMLButtonElement);
    const confirmBox = approxPanel().querySelector('.approx-confirm') as HTMLElement;
    expect(confirmBox).toBeTruthy();
    expect(inputEditor.value).toBe('ac');
    expect(confirmBox.textContent).toContain('abc');

    // 取消不会覆盖
    await click(buttonByText('取消', confirmBox));
    expect(inputEditor.value).toBe('ac');
    expect(approxPanel().querySelector('.approx-confirm')).toBeNull();

    // 再次打开确认并确认
    await click(approxPanel().querySelector('.approx-use-btn') as HTMLButtonElement);
    const confirmBox2 = approxPanel().querySelector('.approx-confirm') as HTMLElement;
    await click(buttonByText('确认替换', confirmBox2));
    expect(inputEditor.value).toBe('abc');

    // 旧快照按新原文作废，但仍标注其原输入 ac
    const banner = approxPanel().querySelector('.approx-stale-banner') as HTMLElement;
    expect(banner).toBeTruthy();
    expect(banner.textContent).toContain('已作废');
    expect(banner.textContent).toContain('ac');

    // 按当前参数重新计算：abc 已属于 ab+c，d=0、无脚本
    await click(approxPanel().querySelector('.approx-compute') as HTMLButtonElement);
    const status = approxPanel().querySelector('.approx-status') as HTMLElement;
    expect(status.classList.contains('status-found')).toBe(true);
    expect(status.textContent).toMatch(/d=0/);
    expect(approxPanel().querySelector('.approx-stale-banner')).toBeNull();
    expect(approxPanel().textContent).toContain('无需编辑');
  });

  it('修改 k 后旧最优性说明立即作废；k=0 时 ac 对 ab+c 判定超出编辑上限 d=1', async () => {
    await mount();
    await click(buttonByText('近似输入解释'));
    await click(exampleChip('“ac”'));
    const kInput = approxPanel().querySelector('.approx-k-input') as HTMLInputElement;
    expect(kInput.value).toBe('1');
    await setNumberInput(kInput, '0');
    // 未重新计算前，快照 k=1 与草稿 k=0 不一致 → 作废横幅
    expect(approxPanel().querySelector('.approx-stale-banner')).toBeTruthy();
    await click(approxPanel().querySelector('.approx-compute') as HTMLButtonElement);
    const status = approxPanel().querySelector('.approx-status') as HTMLElement;
    expect(status.classList.contains('status-exceeded-k')).toBe(true);
    expect(status.textContent).toMatch(/d=1/);
    expect(status.textContent).toContain('k=0');
    // 超出 k 时不交付修正脚本
    expect(approxPanel().querySelector('.approx-step-row')).toBeNull();
  });

  it('空串对 a* 与表情对点号两个 d=0 示例直接交付空脚本/原样修正', async () => {
    await mount();
    await click(buttonByText('近似输入解释'));

    await click(exampleChip('∅'));
    let panel = approxPanel();
    expect((panel.querySelector('.approx-status') as HTMLElement).textContent).toMatch(/d=0/);
    expect(panel.querySelectorAll('.approx-step-row')).toHaveLength(0);
    expect(panel.textContent).toContain('无需编辑');

    await click(exampleChip('“😀”'));
    panel = approxPanel();
    const status = panel.querySelector('.approx-status') as HTMLElement;
    expect(status.classList.contains('status-found')).toBe(true);
    expect(status.textContent).toMatch(/d=0/);
    // 修正串车道渲染单个表情码点 token（不是两个 UTF-16 单元）
    const tokens = panel.querySelectorAll('.corrected-row .approx-cp');
    expect(tokens).toHaveLength(1);
    expect(tokens[0].textContent).toContain('😀');
  });

  it('主输入被外部改成不相关文本后，面板快照进入作废态且可重新计算', async () => {
    await mount();
    await click(buttonByText('近似输入解释'));
    await click(exampleChip('“ac”'));
    const inputEditor = container.querySelector('textarea.input-editor') as HTMLTextAreaElement;
    await setTextarea(inputEditor, 'zzz');
    expect(approxPanel().querySelector('.approx-stale-banner')).toBeTruthy();
    await click(approxPanel().querySelector('.approx-compute') as HTMLButtonElement);
    // zzz 对 ab+c 的精确距离大于默认 k=2? 实际：zzz → 需 a+b+c 结构；
    // 至少需要把第一个 z 对齐 a、第二个 z 对齐 b（替换）、第三个 z 对齐 c（替换）= 3，
    // 或删两个再... 引擎给出精确 d；k 草稿在示例后为 1，故应为 exceeded-k d=3。
    const status = approxPanel().querySelector('.approx-status') as HTMLElement;
    expect(status.classList.contains('status-exceeded-k')).toBe(true);
    expect(status.textContent).toMatch(/d=3/);
  });
});
