# agent-crew

让你正在用的 Claude Code（或 Codex 等）当**总指挥**，按角色调度其他 agent：

- **军师**（如 Gemini）：出点子、独立出第二份方案、改文案——只读
- **执行者**（如 Codex）：在独立 git 工作树里写接口定死的模块
- **审查者**（如 Codex）：合并前的质量门，分级、限轮数，超限推飞书给人拍板

不是 IDE，没有终端模拟，只是一个 **MCP 服务 + CLI**。各家 agent 通过它们的无界面模式调用。

## 安装

```bash
npm install && npm run build && npm link   # 提供 crew 命令
cd <你的项目>
crew init                                  # 生成 crew.yaml，按需改角色
claude mcp add crew -- crew mcp            # 接入 Claude Code
crew rules >> CLAUDE.md                    # 把协作规则交给总指挥
```

需要哪些 CLI 取决于 `crew.yaml` 里的角色：`claude`、`codex`、`agy`（Antigravity CLI，Gemini 推荐走它）、`gemini`（只支持 API Key）；国产模型用 `kind: openai` 走 OpenAI 兼容接口（只能当顾问/审查者）。

## MCP 工具

| 工具 | 作用 |
|---|---|
| `crew_team` | 查看团队配置和协作规则 |
| `crew_ask` | 向只读角色提问（默认 advisor） |
| `crew_dual_plan` | 背靠背第二意见：顾问只拿到用户原话，后台独立出方案 |
| `crew_dispatch` | 派活到新工作树（分支 `crew/<任务ID>`），后台运行 |
| `crew_resume` | 对派活任务追加指令（同一会话、同一工作树） |
| `crew_job` / `crew_jobs` | 取任务结果（含 diff）/ 列出任务 |
| `crew_review` | 审查质量门：blocking / suggestion，最多 N 轮，超限推送通知 |
| `crew_cleanup` | 合并或放弃后移除工作树 |

CLI 有同名子命令（`crew ask`、`crew dispatch`、`crew review` …），前台等待结果，方便调试和接 CI：`crew review` 通过返回 0，需要修改返回 2，升级给人返回 3。

## 网页（crew ui）

```bash
crew ui        # 打开 http://localhost:4790；当前目录有 crew.yaml 就作为默认项目
```

- 左上角切换项目，「添加项目…」填文件夹路径；没有 crew.yaml 的可以用模板新建。项目列表存在 `~/.crew/projects.json`（`CREW_HOME` 可改位置）。改了 crew.yaml 后在项目菜单里「重新读取 crew.yaml」。
- 左下角是 crew 自己的版本。crew 的代码改过但还没构建时会提示，点「构建并重启」会运行 `npm run build`，成功后重启网页服务并刷新页面；有对话或任务在进行时会先提醒。这样可以在 crew 里开发 crew 自己。

- 中间和总指挥（Claude Code，`crew.yaml` 里 `hub` 指向的 agent）对话，输入 `@` 点名成员；被点名的成员一定会通过对应的 crew 工具参与。
- 消息以 `@某个只读成员` 开头且只点了这一位时，直接发给它，不经过总指挥。
- 右栏是团队和任务，点任务看回复、diff 和交给它的提示词。
- 权限默认「自动接受编辑」：总指挥能读写项目文件、调用团队，运行命令会被拒绝；可按对话切到「自动判断」或「跳过权限确认」。
- 网页模式下任务跑在网页服务进程里，总指挥一轮回答结束后派出去的活不会中断；关掉 `crew ui` 才会结束。
- 只监听 127.0.0.1，并校验 Host / Origin，别的网站无法调用它。

## 各角色的权限

| agent | 只读角色 | 工作树角色 |
|---|---|---|
| claude | 只允许 Read/Grep/Glob | `acceptEdits`，禁用 WebFetch/WebSearch |
| codex | `-s read-only` | `-s workspace-write`（沙箱，默认断网）；均设 `approval_policy="never"`，沙箱外的操作直接失败 |
| agy | `--mode plan`（实测能硬性拦住写操作） | `--mode accept-edits`；无界面模式下需要审批的命令会被拒绝，执行者默认跑不了测试。命令被拒导致回答为空时，会在同一对话里追问一次 |
| gemini | `--approval-mode plan` | `--approval-mode auto_edit`；均带 `--skip-trust`（否则只读模式会被降级），它会加载仓库里的 `.gemini` 配置，只在你信任的仓库里用 |
| openai 兼容 | 纯文本，文件内容内联进提示词 | 不支持 |

## 状态

都存放在仓库的 `.crew/`（已自动加入 `.git/info/exclude`）：`jobs/` 任务记录，`worktrees/` 工作树，`reviews/` 审查轮次。

注意：直接接入 Claude Code 时，后台任务运行在 MCP 服务进程里，会话结束时未完成的任务会一起结束（网页模式没有这个问题）。网页的对话记录在 `.crew/chats/`。

## 开发

```bash
npm run build
npm test            # 用 mock agent 跑完整流程
```

## 待办

- [x] 实测 codex 适配器：顾问 / 派活 / 追加 / 审查（codex-cli 0.174.0）
- [x] 实测 agy 适配器：顾问 / 背靠背方案，plan 模式确认能硬性拦住写操作（agy 1.5.25）
- [ ] gemini 适配器：个人账号登录已被 Google 停用，只能用 API Key（未实测）
- [ ] 规则同步：一份共有规则 → 分别生成 CLAUDE.md / AGENTS.md / GEMINI.md
- [ ] 审查发现一键转成检查（lint / 守卫测试）
- [x] 本地网页：对话、@ 点名、任务与 diff（`crew ui`）
- [x] 网页：多项目切换、新建配置、重新读取配置、构建并重启、停止直接提问
- [ ] 网页：待拍板事项、方案并排对比、合并/清理按钮
- [ ] 钉钉 / 企业微信通知
