# Ship-Ready Check — 发版就绪检查员

Codegeist 2026 参赛作品骨架（类别：Apps for Software Teams；主攻 Bonus：Best Rovo Agent $1,500，同一套动作兼报 Best Atlassian MCP App）。

一句话：在 Rovo 对话里问「这个 Epic 能发版吗」，Agent 依次查 Jira 子任务完成度、阻塞项（含阻塞方负责人）、Confluence 发版说明是否存在，最后给一份固定格式的 go / no-go 清单；用户确认后可把摘要一键写回 Epic 评论。

当前状态：**骨架完成，本地自测全过；未注册、未部署、未登录任何账号**（`forge register / login / deploy` 由主会话处理，见文末待办）。

## 架构

```
Rovo Chat ──► rovo:agent (ship-ready-check-agent, prompt = resources/prompts/ship-ready-check.txt)
                  │ 调用
                  ▼
              action 模块 × 4 ──► function (src/index.js) ──► src/lib/handlers.js
                  ▲                                                    │
Rovo Studio / 第三方 MCP 客户端 ──► rovo:mcp (ship-ready-check-mcp)    ▼
   (同一套动作再暴露为 MCP tools)                          src/lib/clients.js ──► Jira REST / Confluence REST
                                                            src/lib/logic.js（纯逻辑：统计 / 阻塞判定 / 判定 / ADF）
```

设计要点：

- **动作只有一份实现**，Agent 与 MCP 共用，避免双份维护；MCP 工具与 Agent 动作是同一批 action key。
- **传输层可替换**（`src/lib/clients.js`）：Forge 运行时用 `@forge/api` 的 `asApp()`；本地干跑可用普通 fetch 直连 REST（站点基地址走环境变量，见下）；自测用 mock。handler 与 logic 不感知传输差异。
- **为什么用 `asApp()` 而不是 `asUser()`**：官方 Rovo MCP 教程提示，工具被第三方 MCP 客户端调用时 `asUser()` 可能因缺少用户 consent 记录而失败，官方建议此类工具用 `asApp()`；访问范围由安装时授予的 app scope 限定。
- **零外部出口**：manifest 未声明任何 `remotes` / egress，所有请求都走产品 API，不调用 Forge LLM（与方案一致，目标零自付）。

## 动作清单

| action key | 名称 | 动词 | 输入 | 做什么 |
|---|---|---|---|---|
| `epic-status` | Get epic completion status | GET（只读） | `epicKey`（必填） | GET Epic 本体（含 subtasks）+ JQL `parent = <epic>` 查子任务，合并去重后统计总数 / 已完成 / 完成百分比 |
| `blocked-work` | Get blocked work for an epic | GET（只读） | `epicKey`（必填） | 在 Epic 及其子任务/子项里找未完成且被阻塞的项：状态为 Blocked，或有未解决的 `is blocked by` 链接；链接型阻塞会再查阻塞项本体补上负责人 |
| `release-notes-check` | Check release notes exist | GET（只读） | `epicKey`（必填）、`releaseLabel`（可选） | 用 CQL 搜 Confluence：带 `release-notes` 标签且提到该 Epic 的页面，或标题含 Epic key 的页面；返回是否存在及页面标题/链接 |
| `post-readiness-summary` | Post readiness summary to epic | POST（唯一写动作） | `epicKey`、`verdict`（GO / NO-GO，必填）、`summary`（可选） | 把清单摘要以 ADF 格式 POST 为 Epic 评论。prompt 明确要求：先给用户看清单、得到明确确认后才可调用 |

判定规则（`src/lib/logic.js` 的 `computeVerdict`）：GO 当且仅当「有工作项且全部完成 + 阻塞为 0 + 发版说明存在」；否则 NO-GO 并逐条列出不通过的原因。任一动作失败时 prompt 要求如实说明并按 NO-GO（check incomplete）处理，不许编造数据。

## Scope 说明（最小够用）

manifest 只申请 3 个 scope：

| scope | 用途 | 被哪个动作使用 |
|---|---|---|
| `read:jira-work` | 读 Jira 工作项：GET issue（含 subtasks / issuelinks）、JQL 搜索子任务 | `epic-status`、`blocked-work`（含补查阻塞项负责人） |
| `write:jira-work` | 往 Jira 工作项写评论（POST `/rest/api/3/issue/{key}/comment`） | `post-readiness-summary`（唯一写动作） |
| `search:confluence` | Confluence 内容搜索（CQL，`/wiki/rest/api/content/search`） | `release-notes-check` |

明确**没有**申请的：`read:confluence-content.*`（只查存在性与标题，不读页面正文）、任何 admin / user / group 类 scope、删除类 scope、外部 fetch 权限。若后续版本要读发版说明正文做完整性检查，再单独加 `read:confluence-content.summary` 并重新 deploy + install。

## Agent prompt

- 位置：`resources/prompts/ship-ready-check.txt`，manifest 用 `prompt: resource:agent-prompts;prompts/ship-ready-check.txt` 引用（单一事实源，改 prompt 只改这个文件）。
- 内容要点：固定四步顺序（完成度 → 阻塞 → 发版说明 → 判定）；GO/NO-GO 判定规则；固定清单输出格式（`[x]` / `[ ]` 勾选行 + Blockers 段 + Verdict 段）；写回前必须经用户确认；无 Epic key 不执行；不编造数据。

## 本地自测

不需要 Atlassian 账号、不需要装 `@forge/api`：

```bash
cd ~/workspace/codegeist/ship-ready-check
node test/selftest.js        # 或 npm test
```

自测用 `test/fixtures.js` 的 mock 数据跑真实 handler：REL-100（全完成 + 有发版说明 → GO）与 REL-200（1/4 完成、2 个阻塞、无发版说明 → NO-GO）两个 Epic，共 14 条断言，覆盖统计、阻塞识别与负责人补查、发版说明搜索、判定、ADF 评论构建与校验、CQL 输入清洗、REST 客户端 URL 拼装。当前结果：**14 passed, 0 failed**（Node v24.22.1）。

本地连真实站点干跑（可选）：REST 客户端从环境变量读站点与凭据，代码里不写死任何站点地址——

```bash
export ATLASSIAN_BASE_URL=https://your-site.atlassian.net
export ATLASSIAN_EMAIL=agnes@rencai.cc.cd
export ATLASSIAN_API_TOKEN=<api token>
```

## 文件清单

```
manifest.yml                          模块 / 动作 / scope / app.rovo 元数据（app.id 为占位符）
package.json                          依赖 @forge/api，npm test 入口
resources/prompts/ship-ready-check.txt  Agent prompt（英文）
src/index.js                          Forge function 入口（4 个 handler 导出）
src/lib/handlers.js                   4 个动作实现
src/lib/clients.js                    传输层：Forge / REST(env) / mock 三种客户端
src/lib/logic.js                      纯逻辑：统计、阻塞判定、verdict、清单渲染、ADF 构建、CQL 构建
test/fixtures.js                      mock Jira / Confluence 数据（REL-100 GO 例、REL-200 NO-GO 例）
test/selftest.js                      自测脚本（14 条断言）
```

## 部署步骤（草稿，主会话执行）

前置：Forge CLI 16.0.0 在 `~/workspace/tools/bin/forge`；本机 Node v24.22.1。

1. `forge register`（在本目录）——把 manifest 里占位的 `app.id` 换成真实 app ID。
2. `forge login`——用 Atlassian 账号邮箱 + API token（账号 agnes@rencai.cc.cd，见前置报告）。
3. `npm install`——装 `@forge/api`（如版本与 CLI 16 不匹配，按 CLI 提示调整 package.json 的版本范围）。
4. `forge lint`——校验 manifest；重点确认写动作的 `actionVerb: POST` 与 `app.rovo` 元数据无报错（后者 2027-01-05 起对 rovo:mcp 应用强制，本骨架已提前带上）。
5. 开发联调：`forge deploy`（development）+ `forge install` 到 Free 测试站点，先跑通 deploy / install / manifest 迭代（Free 站点无 Rovo，只能验骨架）。
6. 约 12-13 同日开启 Jira + Confluence 的 Standard 7 天试用（免绑卡，已核实），在试用窗口内做 Rovo Chat 端到端实测与录视频。
7. 提交前：`forge deploy --environment production`。

## 评委安装步骤（草稿，写进 Devpost 提交说明用）

1. Developer Console → 本应用 → **Distribution** → Distribution controls → Edit → 选 **Sharing**，填应用详情保存。
2. 选目标产品复制 **installation link**（评委凭链接把应用装到他们自己的站点，安装者须为站点管理员；应用需同时装到 Jira 与 Confluence）。
3. 评委站点要求：Jira Cloud Standard 及以上计划（Rovo 所在计划）、已开通 Rovo。
4. 使用：打开 Rovo Chat 选择 Ship-Ready Check，输入 `Can epic <KEY> ship?`；或在 Rovo Studio 的自定义 Agent 里从 Connected apps 添加 Ship-Ready Check MCP 的 4 个工具。
5. 演示数据建议：在评委可达的演示站点预置一个 Epic（含已完成/进行中/被阻塞的子任务各若干）与一篇带 `release-notes` 标签的 Confluence 页面，正反各跑一次 GO / NO-GO。

## 后续待办（主会话）

- [ ] `forge register` + `forge login`（等 Atlassian 账号/站点就绪；账号创建卡在邮箱验证转交，见前置报告 §3）
- [ ] `forge lint` 复核 manifest（重点：`actionVerb: POST`、`app.rovo`、prompt resource 引用）
- [ ] Free 站点先 deploy / install 跑通骨架；12-13 开 Standard 试用后做 Rovo 实测（注意：试用仅 7 天、Rovo 额度紧——多加自有 *@rencai.cc.cd 测试用户扩池、关掉 Rovo PAYG 超额）
- [ ] Rovo 开通若要求验证企业域名：在 Cloudflare 给 rencai.cc.cd 加 DNS TXT 认领
- [ ] 子任务口径复核：当前实现用 JQL `parent = <epic>` + Epic 的 subtasks 字段覆盖子项；若测试站点是公司管理项目且用旧 Epic Link 字段，实测时确认 `parent` 查得全
- [ ] 录 <5 分钟 YouTube 公开演示视频、写英文 Devpost 描述、生成 Sharing 安装链接并找人走一遍安装
- [ ] 12-21 至 12-22 提交 Devpost（截止北京时间 12-23 04:00）
