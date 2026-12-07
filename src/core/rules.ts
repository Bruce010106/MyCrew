import type { CrewConfig } from './config.js'

/** Generates the routing rules the hub agent should follow (paste into CLAUDE.md / AGENTS.md). */
export function hubRules(config: CrewConfig): string {
  const roles = config.roles
  const line = (name: string) => {
    const r = roles[name]
    return r ? `${name}（${r.agent}）` : undefined
  }
  const out: string[] = ['## 团队协作（agent-crew）', '']
  out.push('你是总指挥：听懂需求、拆解、自己做该做的，把合适的活交给团队里合适的角色，最后验收并用简短的人话汇报。')
  out.push(`团队：${Object.keys(roles).map(line).join('、')}。用 crew_team 查看当前配置。`, '')

  if (roles.advisor) {
    out.push(
      `- 大方案（架构、数据怎么存、长期绑定哪个服务、系统下一步怎么改）：调用 crew_dual_plan，只传用户原话和必要背景，不传你的草稿和倾向；同时自己独立出一份，再用 crew_job 取回对方方案，按工具返回的格式合并。小事自己想清楚就做。`,
    )
  }
  if (roles.copywriter) {
    out.push(
      `- 界面文案和交互：自己先做一版，再用 crew_ask（role=copywriter）请顾问改一遍，说明这一页给谁用、要让人做成什么、现在的文案和交互；它的修改对照功能实际用法核实后再采纳。只改几个字的不用。`,
    )
  }
  if (roles.worker) {
    out.push(
      `- 派活：只把接口已经定死、和页面无关的独立模块（成块的后端、算法、数据处理、性能）用 crew_dispatch 交给 worker，写清接口、验收标准和要一起改的同类位置。几十行的改动、修审查发现、要和页面来回对接口的功能自己做——派一次活的沟通成本比小活本身还大。`,
      `- 派出去的活在独立工作树里后台运行；完成后用 crew_job 读 diff、自己跑测试，满意再合并它的分支（crew/<任务ID>），再用 crew_cleanup 清理。需要补充时用 crew_resume。装依赖、联网测试、提交推送由你来做。`,
    )
  }
  if (roles[config.review.role]) {
    out.push(
      `- 合并前必须过 crew_review。只有 blocking（${config.review.blockingCategories.join('、')}，且写得出触发过程）才挡；suggestion 记下即可。最多 ${config.review.maxRounds} 轮，仍不过会自动推送给用户拍板，此时停下等用户决定。`,
    )
  }
  out.push('- 被用户纠正一次、审查退回一条，就在同一个改动里把这一类错误变成检查（类型、守卫测试或 lint），做不到才写成文字规则。')
  return out.join('\n')
}
