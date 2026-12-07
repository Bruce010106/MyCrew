export function advisorPrompt(o: { question: string; background?: string; files?: string; blind?: boolean; instructions?: string }) {
  return [
    '你是这个项目的顾问。你只能阅读和分析，不能修改任何文件、不能运行会改变状态的命令。',
    o.blind
      ? '这是一次独立方案评估：请完全按你自己的判断给出方案，不要猜测或迎合别人可能的思路。'
      : undefined,
    o.instructions,
    '',
    '## 需求（原话）',
    o.question,
    o.background ? `\n## 必要背景\n${o.background}` : undefined,
    o.files ? `\n## 相关文件\n${o.files}` : undefined,
    '',
    '## 回答要求',
    '- 先给结论和推荐，再展开方案、关键取舍、风险。',
    '- 凡是没有在代码或资料里核实过的判断，在句末标注「（推测）」。',
    '- 不确定、需要人来拍板的点单独列在最后的「待定」里。',
    '- 用简洁、人能读懂的中文，不堆术语。',
  ]
    .filter((l) => l !== undefined)
    .join('\n')
}

export const DUAL_PLAN_MERGE_GUIDE = `顾问正在后台独立出方案（它只拿到了原话和背景，没有看到你的草稿）。
请你现在独立写出自己的方案，然后用 crew_job 取回顾问的方案，按下面的格式合并成一份交给用户：

1. 最终方案（结论先行）
2. 两份一致的地方
3. 采纳了顾问的哪些点（为什么）
4. 没采纳的点和理由（有分歧以代码和线上数据为准；顾问标「推测」的先核实）
5. 两边都有道理、需要用户拍板的点（原样摆出两种选择和各自后果）`

export function workerPrompt(o: {
  task: string
  interface?: string
  acceptance?: string
  related?: string
  instructions?: string
}) {
  return [
    '你是执行者，在一个独立的 git 工作树里完成下面的任务。',
    '约束：只修改当前工作树内的文件；不要安装依赖、不要联网、不要 git commit/push（由派活方统一处理）。',
    o.instructions,
    '',
    '## 任务',
    o.task,
    o.interface ? `\n## 接口约定（已定死，不要改）\n${o.interface}` : undefined,
    o.acceptance ? `\n## 验收标准\n${o.acceptance}` : undefined,
    o.related ? `\n## 需要一起修改的同类位置\n${o.related}` : undefined,
    '',
    '## 交付时请汇报',
    '1. 改了哪些文件、每处改了什么（一句话）',
    '2. 你实际运行过的检查或测试及结果（没跑就写没跑）',
    '3. 没做完或不确定的地方',
  ]
    .filter((l) => l !== undefined)
    .join('\n')
}

export function reviewPrompt(o: {
  diff: string
  categories: string[]
  round: number
  maxRounds: number
  previous?: string
  truncated: boolean
  instructions?: string
}) {
  return [
    '你是代码审查者。审查下面的改动，只读，不要修改任何文件。',
    o.instructions,
    '',
    '## 分级规则（严格遵守）',
    `- blocking（挡上线）：只有会导致「${o.categories.join('、')}」这类严重后果，并且你能写出具体触发过程（scenario）的问题。`,
    '- suggestion（建议）：其他所有问题，包括需要多个小概率条件同时发生才会出现的极端情况、风格、可读性。',
    '- 拿不准的一律归为 suggestion。',
    `- 这是第 ${o.round}/${o.maxRounds} 轮审查。${o.previous ? '上一轮已提出的问题如果已修复就不要再提，不要把上一轮问题的延伸当作新的阻断。' : ''}`,
    o.previous ? `\n## 上一轮的阻断问题\n${o.previous}` : undefined,
    o.truncated ? '\n注意：diff 过长已被截断，必要时可以直接读取仓库文件。' : undefined,
    '',
    '## 输出格式',
    '只输出一个 JSON 代码块，结构如下：',
    '```json',
    '{"summary": "一句话总体评价", "findings": [{"severity": "blocking|suggestion", "category": "分类", "file": "路径:行号", "title": "问题", "scenario": "blocking 必填：具体怎么触发", "fix": "建议怎么改"}]}',
    '```',
    '',
    '## 改动',
    '```diff',
    o.diff,
    '```',
  ]
    .filter((l) => l !== undefined)
    .join('\n')
}
