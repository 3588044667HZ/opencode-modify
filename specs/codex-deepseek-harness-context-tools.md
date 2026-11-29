# Codex 与 DeepSeek Harness 的提示词/工具架构

> 调研时间：2026-11-29
> 源码版本：Codex `F:\codex`，`main`，HEAD `dfd76bb`；DeepSeek Harness `F:\deepseek-harness`，`master`，HEAD `841f76d3`，版本 `0.2.3-alpha.3`。
> Token 数按仓库常用的 **4 字符/token** 估算，仅用于比较量级；中文、代码和 JSON 会偏差。

## 0. 先看结论

两者解决的是同一个问题，但路线相反：

| 维度 | Codex | DeepSeek Harness |
|---|---|---|
| 提示词模型 | 模型目录里的 base prompt + 类型化 World State | 有序 section 注册表 + 插件/作用域组合 |
| 动态上下文 | developer/user 消息，**只发变化 section** | 主要是 user-role `<system-reminder>`，**append-only** |
| 工具暴露 | Direct / Deferred / CodeMode / Hidden 策略 | 默认 33 个 native tools；按 preset/插件动态增删 |
| 默认工具量 | 很少的顶层工具，其余折叠进 `exec` | 33 个 schema 全量发送 |
| 上下文成本重点 | base prompt 约 4.4k–6.5k tokens | 工具 schema 约 30KB，是主要成本 |
| 行为指令位置 | 大量放在 base prompt | 尽量贴近工具说明和局部 guidance |
| 压缩 | 90% 窗口触发，重建 canonical context | 公式触发，append-only + compaction rebuild |

一句话：**Codex 在“让上下文可增量维护”上更强，DeepSeek Harness 在“让每段指令有明确归属和生命周期”上更强。**

---

# 一、Codex

## 1.1 分层结构

Codex 没有把系统提示词作为 API 级 `system` 或 `instructions` 字段发送。最终请求的核心形态是：

```text
model catalog instructions_template
  + developer instructions / managed developer instructions
  + typed World State sections
  + tool declarations
  + conversation history
  + tool outputs
```

关键证据：

- 最终请求由 `build_responses_request` 构造：`codex-rs/core/src/client.rs:1252`
- base instructions 被包装成 `BaseInstructionsFragment` 放进 input：`codex-rs/core/src/client.rs:1296-1305`
- `ResponsesApiRequest` 没有 `instructions` 字段，只有 `input` 和可选 `tools`：`codex-rs/codex-api/src/common.rs:408`
- World State 的渲染和增量 diff 在 `codex-rs/core/src/context/world_state/mod.rs:684-760`

### Responses Lite / Code Mode 下的实际首轮布局

当前仓库 14 个内置模型中，13 个配置为：

```text
use_responses_lite = true
tool_mode = code_mode_only
shell_type = shell_command
apply_patch_tool_type = freeform
```

见 `codex-rs/models-manager/models.json`。`gpt-5.5` 是例外，未声明 `code_mode_only`。因此默认形态不是“给模型 30 个工具”，而是：

```text
input[0]  developer  additional_tools: functions.exec, wait, request_user_input
input[1]  developer  <base instructions>
input[2]  developer  permissions / skills / deferred tool namespace summary
input[3]  user       AGENTS.md instructions
input[4]  user       <environment_context>
input[5]  user       真正的用户请求
```

这与测试快照一致：

```text
00:additional_tools/developer
    - custom/exec
    - function/wait
    - function/request_user_input
01:message/developer: <MODEL_INSTRUCTIONS>
02:message/developer: <PERMISSIONS_INSTRUCTIONS>, <tools>
03:message/user: <ENVIRONMENT_CONTEXT>
```

引用：`codex-rs/core/tests/suite/snapshots/all__suite__scenarios__exec_tools__incremental_exec_tools.snap`。

普通 Responses 模式则不同：base instructions 仍在 `input` 中，但工具作为顶层 `tools` JSON 发送，不再使用 `additional_tools`。

## 1.2 World State 的组装顺序

逻辑 section 顺序大致为：

```text
command_sessions
→ top_level_tools（仅 incremental tools）
→ model / model_switch
→ context_window（仅 TokenBudget）
→ agents_md
→ permissions
→ collaboration_mode
→ persistent_mode
→ environments
→ skills
→ apps/plugins
→ deferred tools
→ multi_agent
→ managed_developer_instructions
```

实现位置：`codex-rs/core/src/session/world_state.rs:213-578`。
最终初始消息还会重排：模型切换指令置顶，多智能体和 managed developer 放成独立 developer 消息，普通 developer 片段合并，user 片段合并。

重要语义：

- **AGENTS.md 是 user role**，包装为 `# AGENTS.md instructions ... </INSTRUCTIONS>`：
  `codex-rs/core/src/context/user_instructions.rs:30-40`
- **环境也是 user role**，包装为 `<environment_context>...</environment_context>`：
  `codex-rs/core/src/context/world_state/environment.rs:302-310`
- **权限是 developer role**，包装为 `<permissions instructions>...</permissions instructions>`：
  `codex-rs/prompts/src/permissions_instructions.rs:287-304`
- user-role runtime context 不被视为用户授权，guardian 会识别并排除：
  `codex-rs/core/src/context/contextual_user_message.rs:41-51`

这点很值得借鉴：**“上下文来源”与“用户是否授权”必须分开建模。**

## 1.3 Base Prompt 内容与规模

运行时首选模型目录里的 `model_messages.instructions_template`：

- `codex-rs/prompts/src/model_messages.rs:96-99`
- 模型缺少模板时回退到 `codex-rs/models-manager/prompt.md`

当前 `gpt-6.2-sol` 的 base prompt 为 **25,933 字符 / 194 行，约 6.5k tokens**。主要章节：

| 章节 | 近似字符 | 作用 |
|---|---:|---|
| 身份开篇 | 166 | Codex 身份与协作目标 |
| `# Personality` | 4,650 | 人格、技术沟通、写作风格 |
| `# Rules for getting work done` | 2,114 | `rg` 优先、并行、shell 安全、测试节制 |
| `# When to ask the user for permission` | 1,484 | 授权边界 |
| `# Autonomy and persistence` | 2,399 | 自主推进、压缩后继续 |
| `# Frontend Design Guidance` | 1,748 | 前端审美与实现约束 |
| `# Coding Style` | 2,137 | 正确性、复用、最小改动 |
| `# Working with the user` | 4,664 | commentary、最终答案、文件链接 |
| `# Other instructions` | 2,525 | exec 并行、shell、PR、环境变量 |
| `# Using skills` | 2,685 | 技能发现、完整读取、渐进披露 |
| `# Plugins and Apps` | 1,351 | 插件与 app 边界 |

其他模型模板约：

- `gpt-6-astra`：21,175 字符 / 167 行
- `gpt-6.1-sol`：21,524 字符 / 170 行
- `gpt-5.5`：21,459 字符 / 149 行
- fallback `prompt.md`：21,178 字符 / 275 行

`Personality::None` 会删除 `# Personality` 到下一个一级标题之间的整段：`codex-rs/models-manager/src/model_info.rs:47-90`。

另一个细节：当前 GPT-6 catalog prompt 中已经没有 `update_plan` 指导，`update_plan` 工具默认也关闭（`codex-rs/core/src/config/mod.rs:2915-2921`）。Plan Mode 是独立的 collaboration mode，模板约 9.3KB，与 `update_plan` 不是一回事。

## 1.4 动态上下文块

| 块 | 角色/包装 | 何时出现 | 预算与成本 |
|---|---|---|---|
| Base instructions | developer，无 XML 标签 | 每请求 | 17.7k–25.9k 字符 |
| AGENTS.md | user，`# AGENTS.md instructions` | 项目可信且找到文件 | 默认总预算 32 KiB |
| Environment | user，`<environment_context>` | 默认开启 | cwd、shell、日期、网络、文件系统、子智能体 |
| Permissions | developer，`<permissions instructions>` | 默认开启 | 路径总预算 32 KiB |
| Skills catalog | developer，`<skills_instructions>` | 有技能时 | 窗口 2%，最多 10k tokens |
| Collaboration mode | developer，`<collaboration_mode>` | 默认/Plan 模式 | Default 1.3KB；Plan 9.3KB |
| Deferred tools | developer，`<tools>` | 有 deferred namespace | 总上限 4 KiB |
| Managed developer | developer，独立消息 | requirements 注入 | 硬上限 10k tokens |
| Memory | developer | 记忆工具启用 | 单片 8.9KB；摘要 2.5k tokens |
| Compaction summary | user | 压缩后 | 保留最近 user 消息，默认上限 20k tokens |

Codex **不自动注入 git status/diff**。环境只给 cwd、shell、日期、时区等，git 信息需要模型自己执行命令。这是明显的上下文减噪设计。

## 1.5 工具暴露模型

Codex 把工具暴露拆成 6 种策略：

| Exposure | 初始工具列表 | Tool search | Code Mode 内可调用 |
|---|---:|---:|---:|
| `Direct` | 是 | 否 | 是 |
| `Deferred` | 否 | 是 | 是 |
| `DeferredModelOnly` | 否 | 是 | 否 |
| `DirectModelOnly` | 是 | 否 | 否 |
| `CodeModeOnly` | 否 | 否 | 是 |
| `Hidden` | 否 | 否 | 否 |

定义位置：`codex-rs/tools/src/tool_executor.rs:50-85`。
注册和去重在 `codex-rs/core/src/tools/registry.rs:534-620`。

当前 CodeModeOnly 默认下，顶层主要只剩：

| 工具 | 作用 | 关键字段 |
|---|---|---|
| `exec` | 执行 JavaScript，调用嵌套工具 | 源码文本；可选 `// @exec: {"yield_time_ms":...}` |
| `wait` | 等待 Code Mode cell 的新输出 | `cell_id`、`yield_time_ms`、`max_tokens`、`terminate` |
| `request_user_input` | 一次问 1–3 个带选项的问题 | `questions[]{id,header,question,options[]}` |
| hosted `web_search` | 原生网页搜索 | `search_query`、`filters`、`user_location` 等，按 provider 支持 |

Code Mode 内可用的核心工具：

| 工具 | 作用 | 关键字段/备注 |
|---|---|---|
| `exec_command` | PTY 执行命令 | `cmd`、`workdir`、`shell`、`tty`、`yield_time_ms`、`max_output_tokens` |
| `write_stdin` | 向已有 session 写输入 | `session_id`、`chars`、`yield_time_ms` |
| `apply_patch` | Lark grammar 补丁，不是 JSON 工具 | `*** Begin Patch`、`*** Update File` 等 freeform 文本 |
| `update_plan` | 更新 checklist | `explanation`、`plan[]{step,status}`；默认关闭 |
| `view_image` | 读取本地图片 | `path`、`detail` |
| `tool_search` | BM25 搜索 deferred tools | `query`、`limit`；受模型和 CodeMode 可见性影响 |
| `web.run` | 独立 Web 搜索/打开/点击/截图 | `search_query[]`、`open[]`、`click[]`、`screenshot[]` |
| `imagegen` | 生成/编辑图片 | `prompt`、`gif`、`transparent_background` |
| `request_permissions` | 请求额外文件/网络权限 | `reason`、`permissions` |
| `spawn_agent` / `send_message` / `followup_task` / `wait_agent` / `interrupt_agent` / `list_agents` | 多智能体 V2 | `target`、`message`、`task_name`、`fork_turns` 等 |
| `list_mcp_resources` / `read_mcp_resource` | MCP 资源 | `server`、`uri`、`cursor` |
| skills / memories / goal / history / notes 工具 | 扩展能力 | 由扩展安装和 feature 决定 |

Codex 的关键不是“工具少”，而是**工具列表按模型目录和 exposure 策略动态生成**。同一份代码在不同服务端模型目录下可能变成完全不同的工具面。

## 1.6 工具描述与延迟加载

- 短 schema 和描述由 Rust builder 构造：
  - `exec_command` / `write_stdin`：`shell_spec.rs`
  - `apply_patch`：`apply_patch_spec.rs` + `apply_patch.lark`
  - `update_plan`：`plan_spec.rs`
  - `view_image`：`view_image_spec.rs`
  - `request_user_input`：`request_user_input_spec.rs`
  - `tool_search`：`tool_search_spec.rs`
- 长文案放在 Markdown：例如 `web_run_description.md` 约 7.6KB、`imagegen_description.md` 约 2.1KB。
- Deferred 工具通过 `tool_search` 按需发现，返回 `LoadableToolSpec`，下一次调用才带上定义；命中时还会移除 output schema，设置 `defer_loading`。
- `<tools>` World State 只保留 deferred namespace 摘要，总上限 4KiB，每个 namespace 描述最多 250 字符。
- Code Mode 把大量工具折叠进 `exec` 的运行时 `tools` 对象；代价是 `exec` 的 TypeScript 声明本身可能很大，且模型必须会写 JS。
- MCP 工具默认根据模型 `supports_search_tool` 选择 Deferred 或 Direct；工具 schema 可能被 `tool_input_schema_max_bytes` 压缩。

## 1.7 上下文管理

- 默认 auto-compact 阈值：上下文窗口的 90%，配置只能调低（`protocol/src/openai_models.rs:575-588`）。
- 压缩前、工具 follow-up 中、模型切换时都可能触发。
- 压缩 prompt 只有 435 字节，要求输出进展、约束、剩余工作、关键数据。
- 压缩后重新安装 canonical initial context；保留最近 user 消息，默认上限 20,000 tokens。
- 工具输出默认截断 10,000 tokens，保留头尾，中间插入截断标记。
- 历史会做 call/output 配对归一化；模型不支持图片/音频时剥离或替换为文本。
- 图片按约 1,844 tokens/resized image 估算，原图最多 10,000 patches。

---

# 二、DeepSeek Harness

## 2.1 运行时结构

DeepSeek Harness 是 Cordis 插件应用。主编码 Harness 是：

```text
dsh web
  + standard Agent Preset
  + native Tool Root
  + DeepSeek adapter
```

核心 Agent Loop 是 `@deepseek-ai/dsh-agent-loop` 的 `ReactLoopAgent`，负责 turn/step、inbox、模型请求、工具批处理、取消和持久化（`packages/core/agent-loop/src/agent.ts:110-151`）。

Web 默认加载 `standard.patch.yml`，其中组合了 bash/pwsh、read/write/edit/apply_patch、glob/grep、jobs、skills、goal、plan、compaction、subagent、workflow、web、ask-user、todo、present、Office、plugin manager 等（`packages/bundle/web-app/presets/standard.patch.yml:8-140`）。

## 2.2 System Prompt 的组装形式

DeepSeek Harness 没有一段单一的“大 system prompt”，而是：

```text
固定 identity
+ deployment persona
+ 工具 guidance section
+ 模式 policy section
+ Web/DSH 环境说明
+ runtime context
```

固定 section 顺序集中在 `SECTION_ORDERS`：`packages/core/system-prompt/src/index.ts:191-228`。

大致顺序：

```text
-1000  harness:identity
   0    deployment:persona-prefix
 500    plan:policy
 600    team:policy
 800    tools:ptc-only
 900    context:file-reference
1000    tool:bash
1010    tool:pwsh
1100    tool:read
1200    tool:write
1300    tool:edit
1350    tool:apply_patch
1400    tool:glob
1500    tool:grep
1600    tool:jobs
1700    tool:pty
1710    tool:pty-panel
2000    tool:web_search
2100    tool:web_fetch
2200    tool:lsp
2300    tool:session-query
2400    tool:goal
2500    tool:schedule
2600    tool:workflow
2700    tool:ralph
2800    tool:subagent
3000    tool:computer-use
3100    MCP_SERVERS
5000    tools:sdk
9000    ui:deliverable-file-references
9900    tool:structured_output
10000   harness:source
10100   app:web-surface
10200   deployment:persona-suffix
```

实际默认 standard 首步只有 **20 个 section、6,623 字符、约 1.7k tokens**。
快照：`snapshots/web/fresh-round-trip/system-prompt.expected.md`。

### `assemble()` 的流程

`packages/core/system-prompt/src/index.ts:693-832`：

1. 合并 global layer 与 scope chain，同名 section 最近注册者胜出。
2. 已 dispose 的 section 生成 retirement notice。
3. 解析 runtime context、prompt variables、tool schema。
4. 按 `order`、再按名字排序；空 section 不发送。
5. 运行 `system-prompt/assemble` waterfall，允许插件改写。
6. 如果存在 `complete: true` section，其他 section 全部丢弃。
7. 如果 runtime context 被 suppress，只保留 `required: true` 的 context。
8. 最后把 section 文本 trim 后用空行连接。

### 最终发送方式

Agent Loop 不构造顶层 `system` 字段：

- 首次 attempt 把 `systemUpdates(false)` 写入 `system/message`：`packages/core/agent-loop/src/agent.ts:441-455`
- 请求对象是 `header.config + deriveMessages() + header.tools + toolHistory`，没有 `system`：`agent.ts:716-723`
- 工具变化写成 `developer/message` 的 `tool-addition` / `tool-removal`：`agent.ts:673-686`
- DeepSeek adapter 把前导 system 文本折叠到顶层 `system`，后续 system 更新作为 in-history system update：`packages/llm/llm-deepseek/src/serialize.ts:65-104`

### 首轮实际消息顺序

```text
1. system/message（20 sections）
2. 用户直接消息
3. runtime-context（cwd / sandbox / approval / subagent identity / checkout / Web URL）
4. skill-catalog
5. time-context
```

如果存在 AGENTS/CLAUDE 文档，会在“用户直接消息之后、driver runtime context 之前”插入 baseline（`packages/context/agent-instructions/src/index.ts:379-430`）。

## 2.3 基础 Prompt 内容

默认 standard 的实际内容非常短：

| 内容 | 近似字符 |
|---|---:|
| Harness identity | 48 |
| Coding persona | 62 |
| `@` 文件引用规则 | 407 |
| 工具 guidance | 约 3,400 |
| deliverable/文件链接规则 | 1,283 |
| DSH checkout 说明 | 325 |
| Web GUI 说明 | 1,003 |

合计 6,623 字符。

值得注意的是它**没有**通用的大段：

- autonomy / mission
- planning
- validation
- general coding style

这些行为主要放在：

- `todo_write` 工具描述
- plan mode section（约 2.4KB）
- bash exit code guidance
- subagent “review final diff and run tests” guidance
- deliverable 文件链接规则

也就是说，DSH 倾向于：**系统提示只保留身份、模式和跨工具约定；具体行为写进工具附近。**

## 2.4 动态上下文

| 块 | 形式 | 条件/成本 |
|---|---|---|
| working directory | user `<system-reminder>` | required，始终存在 |
| sandbox policy | user `<system-reminder>` | sandbox 插件挂载时 |
| approval policy | user `<system-reminder>` | approval 插件挂载时 |
| subagent identity | user `<system-reminder>` | required |
| AGENTS/CLAUDE | user `<system-reminder>` | 项目根到 cwd；每条 chain 64KB |
| skills catalog | user `<system-reminder><available_skills>` | 每项 name + 最多 500 字符描述 |
| 时间 | user `<system-reminder>` | 默认 10 分钟刷新 |
| session reference | user message | 最多 3 个引用，每源最多 20% 窗口 |
| MCP instructions | system section `### MCP server: ...` | 默认上限 32KB |
| compaction summary | user `<compacted-summary>` | 压缩后注入 |
| tool additions/removals | developer message | 工具变化时 |

这些动态块大多是 **append-only**：逻辑上“替换旧版本”，但旧文本仍留在历史，直到 compaction。
这和 Codex 的 World State diff 是根本差异。

## 2.5 默认 33 个工具

Web `web-default` 首步快照：

- 工具数：**33**
- 描述合计：**9,980 字符**
- 紧凑描述 + schema 约：**30,410 字符**
- 首步 system + tools 约：**37,033 字符 / 9.3k tokens**

来源：`snapshots/web/fresh-round-trip/tool-schemas.expected.json` 和 `session.v4.jsonl:9`。

### 文件与搜索

| 工具 | 作用 | 关键字段 |
|---|---|---|
| `read` | 行号文本读取 | `file_path`、`offset?`、`limit?` |
| `read_image` | 读取图片 | `file_path` |
| `write` | 全量写入 | `file_path`、`content`、`sandbox_permissions?` |
| `edit` | 唯一字面替换 | `file_path`、`old_string`、`new_string`、`replace_all?` |
| `apply_patch` | 多文件补丁 | `input`、sandbox 字段 |
| `glob` | 路径发现 | `pattern`、`path?`；最多 100 条 |
| `grep` | 内容搜索 | `pattern`、`path?`、`include?`；最多 250 条 |

### Shell 与后台任务

| 工具 | 作用 | 关键字段 |
|---|---|---|
| `bash` | POSIX shell | `description`、`command`、`timeoutMs?`、`workdir?`、`run_in_background?` |
| `pwsh` | PowerShell | 类似 bash；Windows 平台替换 bash |
| `job_output` | 读后台输出 | `job_id`、`wait?`、`timeout_ms?` |
| `job_list` | 列后台任务 | 无参数 |
| `job_kill` | 取消后台任务 | `job_id`、`reason?` |

注：33 是 Linux 快照；Windows 下 `bash` 通常换成 `pwsh`，工具总数仍接近 33。

### 元工具

| 工具 | 作用 | 关键字段 |
|---|---|---|
| `skill` | 加载技能正文 | `name` |
| `todo_write` | 整表替换 todo | `todos[]{content,status}` |

### Goal 与调度

| 工具 | 作用 | 关键字段 |
|---|---|---|
| `create_goal` | 创建持久 goal | `objective`、`max_goal_rounds?` |
| `get_goal` | 读 goal | 无参数 |
| `update_goal` | 修改/暂停/恢复/完成/阻塞 | `goal_id`、`revision`、`action` |
| `schedule_create` | 创建定时任务 | `title`、`prompt`、`rrule`、`target` |
| `schedule_list` | 列任务 | `active?`、`limit?`、`offset?` |
| `schedule_view` | 查看任务 | `id` |
| `schedule_edit` | 修改/暂停/删除 | `id`、`action` |

### 子智能体

| 工具 | 作用 | 关键字段 |
|---|---|---|
| `subagent` | 独立上下文子 Agent | `description`、`name?`、`prompt`、`provider?`、`model?` |
| `subagent_fork` | 继承父历史 | `description`、`name?`、`prompt` |
| `list_subagent_models` | 查询可用路线 | `provider?`、`model?` |
| `send_message` | 给协作 Agent 发消息 | `agent`、`message` |
| `list_agents` | 列出协作树 | 无参数 |
| `wait_agent` | 等待 inbox | `timeout_ms?` |

### Web、工作流与交付

| 工具 | 作用 | 关键字段 |
|---|---|---|
| `web_search` | 多查询搜索 | `queries:string[]` |
| `web_fetch` | 抓取 HTTP(S) | `url` |
| `workflow` | 脚本化多 subagent | `script`、`meta`、`args?`、`run_in_background?` |
| `ask_user_question` | 向用户提问 | `questions[]{id,question,header?,options?}`、`timeout?` |
| `present` | 声明最终交付文件 | `files[]{path,description?}`；最多 8 |

### 运行时与插件

| 工具 | 作用 | 关键字段 |
|---|---|---|
| `cordis_inspect` | 只读检查运行时 API | `query?` |
| `plugin_manager` | 管理 profile 插件/bundle | `action`、`target?`、`enabled?`、`acceptRisk?` |

### 默认不出现、按条件出现的工具

- `exit_plan_mode`：进入 plan mode 后
- `document_render` / `document_convert` / `document_recalculate`：Office skill 加载后
- `mcp__<server>__<tool>`、`mcp__<server>__load_tools`：配置 MCP 后
- MCP resource 三工具：有 resource provider 时
- `interrupt_agent`：standard preset 默认关闭
- `plugin_market`：standard preset 默认 disabled
- `run_code`：仅 PTC root
- `lsp`、`session_*`、`ralph`、`team_task_*`、CUA、structured output：独立 preset / 模式

## 2.6 工具描述与 Schema 策略

- 工具描述和 schema 在 `defineTool` 中，例如 `tool-fs/src/read.ts:70-80`、`tool-bash/src/index.ts:415-445`。
- 默认发送字段只保留 `name`、`description`、`parameters`、`deferLoading`；执行函数、output、timeout 不发给模型（`core/tools/src/schema.ts:644`）。
- 默认 33 工具中：
  - 最长描述是 `workflow` 约 1,667 字符
  - `plugin_manager` 约 851
  - `list_agents` 约 803
  - `bash` 约 795
  - 最短的 `read`、`edit` 只有几十字符
- 新工具规范明确“不要轻易新增 guidance”，优先把信息放进工具 description 和参数描述（`core/tools/src/contracts.ts:28-35`）。
- **没有通用 `tool_search`**。本仓库未发现该工具；最接近的是：
  - MCP `toolLoading: on-demand` + `mcp__<server>__load_tools`
  - `deferLoading` provider 能力标记
  - skills catalog + 正文按需加载
  - Office / plan mode 工具后置
- Native 模式发送 33 个 schema；PTC 模式只发送 `run_code`，其他工具变成 TypeScript SDK binding。
  PTC 的 prompt 约 58.8KB，比 native 的 6.6KB system + 30.4KB tools 更大，**PTC 不是默认的上下文优化方案**。

## 2.7 上下文管理

- Compaction 触发阈值大致为：
  `min(窗口 × 0.8, 窗口 − 输出预留 − 65536)`
- 保留最近约 16% 可用窗口。
- summary 输出上限默认 65,536。
- 压缩前运行工具结果 pruner：超过 8,192 字符截成 head 4,096 + tail 1,024。
- Spill：单结果超过 12,500 tokens 时保留头尾和完整文件路径。
- `read` 默认 2,000 行 / 50KB / 单行 2,000 字符。
- `glob` 最多 100 条；`grep` 最多 250 条、单行 2,000 bytes。
- 图片超过 route 预算时，最老图片替换为占位文本并重试。
- Token meter 默认 4 字符/token，并区分 system/tools/messages 的 composition。

---

# 三、OpenCode（本项目）

> 范围：`F:\opencode-source`，分支 `context-reconciliation`，HEAD `15b785b`。本节描述当前 worktree 的提示词与工具代码；未提交的模型快照/设置页改动不影响这里的结论。
> OpenCode 同时存在 V1 legacy 会话路径和 V2 core 会话路径。当前桌面/Web 的内置 server 默认仍走 V1；V2 已是可运行的目标路径，但功能面较窄。

## 3.1 两套运行时

| 路径 | 入口 | 默认状态 | 主要实现 |
|---|---|---|---|
| V1 legacy | `SessionPrompt` + `/session/:id/prompt_async` | 现有 GUI 默认 | `packages/opencode/src/session/prompt.ts` |
| V2 core | `SessionV2.prompt` + `/api/session/:id/prompt`，由 `SessionRunner` 执行 | 非 GUI 默认 | `packages/core/src/session/runner/llm.ts` |

V1 的请求组装在 `packages/opencode/src/session/llm/request.ts`，V2 的直接请求组装在 `packages/core/src/session/runner/llm.ts:185-223`。两者都没有 developer role。

## 3.2 V1 系统提示词装配

`SessionPrompt` 每轮重新收集上下文，顺序大致是：

```text
<env> + <available_references>
+ AGENTS/CLAUDE/CONTEXT/自定义 instructions
+ MCP server instructions
+ Skills catalog
+ Team delegation guidance
+ Pack prompts
+ Structured output prompt（仅 json_schema）
```

引用：`packages/opencode/src/session/prompt.ts:1302-1318`。

然后 `LLMRequestPrep.prepare` 把以下内容拼成一个 system 字符串：

```text
[agent.prompt 或 provider 模型模板]
+ [...input.system]
+ [user.system]
→ 以 "\n" join
```

关键代码：`packages/opencode/src/session/llm/request.ts:60-68`。

这里有两个重要语义：

1. **`agent.prompt` 是替换，不是追加。**
   有自定义 agent prompt 时，provider 的模型基础模板完全不参与；explore、compaction、title、summary 等 agent 因此各自拥有独立提示。
   代码：`packages/opencode/src/session/llm/request.ts:62`。
2. **最终通常只有一条 `role:"system"` 消息。**
   普通 provider 把 system 数组映射为前置 system 消息；OpenAI OAuth 改写为 `options.instructions`；GitLab workflow 写入 workflow systemPrompt。
   代码：`packages/opencode/src/session/llm/request.ts:101-114`。

### V1 的包装标记

| 内容 | 包装 | 角色 |
|---|---|---|
| 环境 | `<env>...</env>` | system |
| 项目引用 | `<available_references>...</available_references>` | system |
| 指令文件 | `Instructions from: <path>` | system |
| MCP | `<mcp_instructions><server name="...">...</server></mcp_instructions>` | system |
| Skills | `<available_skills>...`（由 `Skill.fmt` 生成） | system |
| Team | `<team_delegation>...</team_delegation>` | system |
| Packs | `<pack_instructions pack="...">...</pack_instructions>` | system |
| Plan 提醒 | 普通 system 文本，plan/build 切换时追加 | system |
| 嵌套 AGENTS | Read 工具结果中的 `<system-reminder>` | 工具结果 |
| Peer / ledger | 合成 user 消息或尾部 digest | user |

## 3.3 V1 基础提示词

模型模板在 `packages/opencode/src/session/system.ts:29-51` 选择：

| 条件 | 文件 | 约字符数 | 约 tokens |
|---|---|---:|---:|
| 默认 | `prompt/default.txt` | 8,623 | 约 2.2k |
| claude | `prompt/anthropic.txt` | 8,317 | 约 2.1k |
| gpt-4 / o1 / o3 | `prompt/beast.txt` | 11,227 | 约 2.8k |
| 其他 gpt | `prompt/gpt.txt` | 9,391 | 约 2.3k |
| gpt-6 | `prompt/gpt-astra.txt` | 4,124 | 约 1.0k |
| codex | `prompt/codex.txt` | 7,469 | 约 1.9k |
| gemini | `prompt/gemini.txt` | 15,527 | 约 3.9k |
| trinity | `prompt/trinity.txt` | 7,845 | 约 2.0k |
| kimi | `prompt/kimi.txt` | 8,790 | 约 2.2k |
| muse | `prompt/meta.txt` | 9,224 | 约 2.3k |

`default.txt` 的内容包括：

- 身份、URL 策略、语气和简洁度
- 主动性与边界
- 代码库约定、代码风格、任务流程
- 搜索/并行工具策略
- 代码引用格式
- 验证、测试和收尾要求

它不是一段极简的“工具使用提示”，而是**较大的一体化行为提示**。环境信息不在这份文件里，由 `SystemPrompt.environment` 另行注入。

子 agent 使用独立短提示：

- explore：约 889 字符
- compaction：约 635 字符
- title：约 2,140 字符
- summary：约 659 字符

路径：`packages/opencode/src/agent/prompt/*.txt`。

## 3.4 V1 动态上下文

| 块 | 条件 | 上限/生命周期 |
|---|---|---|
| 环境 | 始终 | cwd、worktree、是否 git、platform、日期；每轮重算 |
| 全局 instructions | 存在全局 AGENTS.md 或 CLAUDE.md | 全局只取第一个命中；无 token 上限 |
| 项目 instructions | 项目根到 cwd 的第一个文件类型命中 | AGENTS.md > CLAUDE.md > CONTEXT.md；无硬上限 |
| `config.instructions` | 配置了本地 glob 或 URL | 文件 glob；URL 5 秒超时；无硬 token 上限 |
| `.opencode/memory.md` | 文件存在 | 自动生成；`OPENCODE_DISABLE_PROJECT_MEMORY=1` 关闭 |
| MCP instructions | server 有 instructions 且工具未被权限整体禁用 | 无上限；按 server 包装 |
| Skills | `skill` 权限未整体禁用 | 系统提示用 verbose 列表；无上限 |
| Team | `experimentalAgentTeams` + primary agent | 固定短文本；按 blackboard/agent_send 权限裁剪 |
| Packs | 有 prompt contribution | 按 priority 排序；无上限 |
| 嵌套 AGENTS | Read 读取文本文件时向上查找 | 每条 assistant 消息去重；随 tool result 追加 |
| 权限/沙箱 | 不单独注入 system | 通过工具过滤和运行时 `ctx.ask` 生效 |

V1 的指令发现范围比 V2 宽：全局/项目 AGENTS、CLAUDE、CONTEXT、配置 glob、远程 URL、`.opencode/memory.md` 都会进入 system。V2 目前只看 AGENTS.md 和内置 reference/skill guidance。

## 3.5 V1 工具系统

### 注册与可见性

- `Tool.define` 定义 `id`、`description`、参数 schema、`execute`，并支持 `hide`：`packages/opencode/src/tool/tool.ts:55-67`。
- `ToolRegistry` 把 builtin、插件工具、pack 工具、MCP 工具合并：`packages/opencode/src/tool/registry.ts:116-162`。
- `Tool.visibleTools` 过滤 `hide`；`toolCatalog` 的 `execution` 包含可见 + 隐藏工具，`active` 只包含可见工具：`packages/opencode/src/tool/registry.ts:396-442`、`packages/opencode/src/session/tools.ts:502-517`。
- 最终请求前 `LLMRequestPrep.resolveTools` 再按 agent 权限和用户 `tools` 禁用项过滤：`packages/opencode/src/session/llm/request.ts:150-226`。

### 默认可见工具（build / 常规客户端）

| 工具 | 作用 | 关键字段/备注 |
|---|---|---|
| `bash` | 执行 shell | `command`、`timeout`、`workdir`；实际 shell 由配置决定 |
| `read` | 文本/目录/图片/PDF | `filePath`、`offset`、`limit`、`confirm` |
| `glob` | 路径匹配 | `pattern`、`path` |
| `grep` | 内容搜索 | `pattern`、`path`、`include` |
| `task` | 启动子会话 | `description`、`prompt`、`subagent_type`、`task_id`、`command`、`variant`、`autonomy` |
| `todowrite` | 任务清单 | `todos[]{content,status,priority}` |
| `webfetch` | 抓取 URL | `url`、`format`、`timeout` |
| `websearch` | 网页搜索 | `query`、`numResults`、`livecrawl`、`type`、`contextMaxCharacters`；按 provider 条件暴露 |
| `question` | 向用户提问 | `questions[]{question,header,options,multiple}`；客户端/flag 条件 |
| `tell_user` | 中间消息 | `text`、`title` |
| `show_image` | 展示本地图片 | `filePath`、`title`、`caption`、`confirm` |
| `skill` | 加载技能 | `name` |
| `mcp` | 管理 MCP server | `op`（list/enable/disable）、`name` |
| `context` | 查看上下文占用 | `session_id?` |
| `read_view` | 语义读取 | `file`、`view`、`position`、`symbol`、`known_version`；仅 semantic 开启 |
| `fallback_option_direct` | 获取隐藏工具定义 | 空 schema；始终可见 |
| `invalid` | 修复非法工具调用 | `tool`、`error`；内部使用 |

### 默认隐藏的写入工具

当前 V1 的 `edit`、`write`、`apply_patch` 都是 `hide: true`：

- `packages/opencode/src/tool/edit.ts:67`
- `packages/opencode/src/tool/write.ts:36`
- `packages/opencode/src/tool/apply_patch.ts:307`

它们不进入 provider 的可见工具列表，但仍在 execution catalog 中；`fallback_option_direct` 会返回它们的名称、描述和参数名。代码允许按名解析隐藏工具，但必须先通过 fallback 拿到定义。这是一个需要特别验证的产品行为：**GPT/Codex 提示词要求使用 `apply_patch`，而默认 provider 工具表里看不到 `apply_patch`。**

### 条件工具

| 工具/组 | 条件 |
|---|---|
| `dispatch` / `team` / `agent_send` / `agent_inbox` / `blackboard` | `experimentalAgentTeams` |
| `lsp` | `experimentalLspTool` |
| `plan_exit` | `experimentalPlanMode` 且 client 为 CLI |
| `execute` | `experimentalCodeMode` 且 MCP 目录非空 |
| MCP resources 三工具 | MCP server 声明 resources |
| `StructuredOutput` | 用户请求 `format.type = json_schema` |
| 语义工具 | `semantic.enabled` 且工具在 `semantic.tools` 中 |

### 工具描述、schema 与上下文成本

- 大多数工具描述放在同目录 `.txt`；shell 描述由 `ShellPrompt.render` 按 OS/Shell 动态生成，`task`/`dispatch` 会追加 agent/team 列表。
- 常规 build、question、websearch、semantic 关闭时，本机实测可见工具约 **18 个**，描述约 **18.4KB**，JSON Schema 约 **7.7KB**，合计约 **26KB / 6.5k tokens**。
- 仅 `bash` 描述就约 **4.7–5.4KB**，是最大的单一工具提示之一。
- 隐藏的 `edit`/`write`/`apply_patch` 合计约 **3.1KB** 描述，默认不发送。
- 没有通用 tool search、deferred tool loading 或 provider 原生工具检索。当前的“按需”机制是：
  - `hide + fallback_option_direct`
  - 实验性 `execute`，把 MCP 工具折叠进一个脚本工具
- MCP 工具按 server 全部展开，无数量上限；命名规则是 `sanitize(server) + "_" + sanitize(tool)`，例如 `laptop_shell`。
- Schema 由 Effect Schema 生成；provider 层会做 `$ref`、enum、strict 等兼容处理，但**没有**类似 Codex 的 4KB 工具 schema 压缩。

### 工具结果

- V1 统一包装：输出超过 **2,000 行或 50KB** 时写入 tool-output 文件，返回预览和路径。
- `read` 自己限制 2,000 行 / 50KB / 单行 2,000 字符。
- `bash` 保留输出尾部，全文写入文件，metadata 预览最多 30,000 字符。
- `grep` / `glob` 最多 100 条。
- MCP 二进制资源上限 10MB。
- 压缩摘要时每个 tool output 最多保留 2,000 字符。
- 旧工具输出 pruning 默认关闭；开启后保护最近约 40k tokens，且只保护 `skill`。

### 子代理

- `task` 创建新 Session，父会话只传 prompt，不 fork 上下文；带 `task_id` 才续用同一子会话。
- 父会话只拿子会话最后一个 text part，包装为 `<task id=... state=...><task_result>...</task_result></task>`；不返回子会话完整工具历史。
- `dispatch` 并行成员默认 join，汇总成员文本；总输出超过 64KB 截断，后台完成通知约 2KB。
- 子代理权限继承父级 deny/external_directory，并默认追加 `todowrite`、`task`、`dispatch` 等 deny。

## 3.6 V2 提示词与工具

V2 的 system 更薄：

```text
system = [agent.info.system, system.baseline]
```

引用：`packages/core/src/session/runner/llm.ts:199-223`。

- `agent.info.system` 默认只有一句约 165 字符的 `BUILD_SYSTEM`：`packages/core/src/plugin/agent.ts:12-13`。
- `system.baseline` 由 Context Epoch 持久化，按 key 排序：
  - `<env>` + 日期
  - AGENTS.md
  - reference guidance
  - skill guidance
- 源变化不重写 baseline，而是追加 `ContextUpdated` system 消息；compaction 时重建 baseline。
- V2 目前没有 V1 的 MCP instructions、packs、team、结构化输出、build/plan 提醒等。
- V2 内置工具只有 13 个：`bash`、`read`、`edit`、`write`、`apply_patch`、`glob`、`grep`、`webfetch`、`websearch`、`skill`、`todowrite`、`question`、`context_compact`；`task`、LSP、plan、dispatch 等尚未移植。
- V2 runner 在达到最大步数后不再提供工具，并设置 `toolChoice: none`。
- V2 的上下文是“baseline 稳定 + 语义更新追加”，比 V1 每轮重建 system 更适合前缀缓存；但功能面明显小于 V1。

## 3.7 V1 压缩、截断与缓存

- system 每轮重算，因此 instructions、skills、MCP、日期任一变化都会改变 system 前缀。
- 自动压缩触发基于上一条完成 assistant 的 usage 或 provider overflow；`usable = input limit - reserved` 或 `context - maxOutputTokens`。
- 默认保留最近 2k–15k tokens 或可用窗口 25%，可用 `compaction.tail_turns` 覆盖。
- 压缩后 `filterCompacted` 重排为 `[compaction-user, summary, retained tail, 后续消息]`；模型看到 `What did we do so far?` + assistant summary。
- 压缩摘要输入只包含 head；每个 tool result 截到 2,000 字符。
- 工具输出 prune 默认关闭；开启后只清空旧的 completed tool output，不删除消息本身。
- 缓存：
  - OpenAI/Azure/xAI/Mistral 等设置 `promptCacheKey = sessionID`。
  - Anthropic/Bedrock 等给前两个 system 和最后两个非 system 消息加 `cache_control: ephemeral`。
  - 工具定义按名称排序以稳定 prefix，但 system 全量重算和 compaction 重排仍会破坏缓存。

## 3.8 与 Codex、DeepSeek Harness 的并排位置

| 维度 | OpenCode V1 | OpenCode V2 | Codex | DeepSeek Harness |
|---|---|---|---|---|
| 默认入口 | GUI 默认 | `/api` 目标路径 | Responses Lite/CodeMode | `dsh web` standard |
| System 形态 | 每轮合并成一个 system 字符串 | `[agent.system, baseline]` + system updates | base developer + typed World State | section 注册表 + runtime context |
| 动态上下文 | 每次重算并替换 | baseline 持久化，按源 update | diff section，replacement/removal | append-only user/developer |
| 基础 prompt 规模 | 4.1k–15.5k 字符，按模型 | 默认约 165 字符 | 17.7k–25.9k 字符 | 约 6.6k 字符 |
| 工具面 | 约 18 个可见 + 隐藏写入工具 | 13 个 | 顶层很少，其余 exec/code mode | 33 个 native |
| 工具上下文 | 约 26KB / 6.5k tokens | 明显更小 | `exec`/deferred 折叠 | 约 30KB schema |
| 延迟工具 | hide + fallback；实验 code mode | 尚无 task/MCP 等 | Deferred + tool_search + CodeMode | MCP loader、skills、Office 按需 |
| 压缩 | 25% recent，2k–15k，prune 默认关 | 8k keep / 20k buffer / 4096 summary | 90% 窗口，20k user 保留 | 公式触发，pruner + spill |
| 缓存 | provider 前缀缓存；system 重算 | baseline + auto cache policy | 稳定前缀 + diff | append-only + KV cache |

## 3.9 主要观察

1. **本项目的主要工具成本不是基础提示词，而是工具目录。**
   默认模型提示约 8.6KB，但可见工具约 26KB；`bash` 单工具约 4.7–5.4KB。

2. **V1 是“每轮重建完整 system”，V2 才接近增量上下文。**
   V1 的缓存友好性依赖 provider 前缀缓存；指令、skills、MCP 或日期变化都会使 system 前缀失效。

3. **隐藏写入工具与提示词存在潜在矛盾。**
   默认 provider 工具表没有 `edit`/`write`/`apply_patch`，但部分 GPT/Codex 提示明确要求使用 `apply_patch`；需要验证 fallback flow 是否稳定。

4. **AGENTS、skills、MCP 缺少统一 token 预算。**
   对比 Codex 的 32KB/4KB/2% 等硬上限，OpenCode V1 的这些块基本无上限；MCP 工具也没有数量上限。

5. **V2 是更清晰的增量方向，但功能尚未追平 V1。**
   它已有 baseline、Context Epoch、system update 和 cache policy；缺 MCP instructions、task、plan、team 等能力。

6. **行为指令存在重复和命名漂移。**
   shell 操作规范、task 使用规则、TodoWrite/apply_patch 名称在 system prompt、工具描述和 fallback 中重复；部分提示使用旧工具名（如 `TodoWrite`，实际 ID 是 `todowrite`）。

---

# 四、对比后最值得注意的设计差异

## 4.1 稳定前缀 vs 动态增量

Codex：

```text
固定 section → 保存 snapshot → 只发 diff
```

DSH：

```text
新上下文 → 追加 user/developer 消息
```

Codex 更省重复 token，但要求每个 section 可持久化、可比较、可从旧历史中恢复。
DSH 更简单，KV cache 友好，但旧内容会一直占 token 到 compaction。

## 4.2 工具数量不是核心，工具**面**才是

- Codex 默认顶层只有 3 个左右工具，但 `exec` 背后是完整工具目录。
- DSH 默认 33 个工具，工具 schema 约 30KB，是 context 的主成本。
- Codex 的 Deferred/CodeMode 是“把工具发现成本移到调用时”；DSH 的 skills/MCP/Office 是“把内容加载移到需要时”。

## 4.3 行为指令放置位置

Codex 把大量通用行为放在 base prompt：

```text
autonomy / style / validation / final answer / planning
```

DSH 把它们拆到：

```text
工具描述 / 工具 guidance / 模式 section / deliverable 规则
```

这两种方式没有绝对优劣：

- 大 base prompt 更一致，但每次请求都重复付 token。
- 工具附近 guidance 更精准，但容易分散，且工具 schema 会变重。

## 4.4 OpenCode 在三种架构中的位置

- **V1 更像“单块 system + 工具目录”的传统 agent**：它每一轮把环境、指令、MCP、skills、team、packs 和模型模板重新合成一个 system 字符串，没有 Codex 的 section snapshot/diff，也没有 DSH 的 section 生命周期。
- **V2 是 OpenCode 内部最接近 Codex 的部分**：`Context Epoch` 持久化 baseline，变化以 system update 追加，compaction 时重建；但目前默认 agent 提示极短，工具和上下文能力尚未追平 V1。
- **工具上下文成本已经接近 DSH**：V1 常规可见工具约 26KB / 6.5k tokens，DSH 默认约 30KB；Codex 顶层工具很少，但 `exec`/Code Mode 的运行时声明仍有成本。
- **OpenCode 的隐藏工具是一种不同的取舍**：`edit`/`write`/`apply_patch` 默认不发送，必须通过 `fallback_option_direct` 取定义；这降低了默认工具面，但增加了调用摩擦，并与部分 GPT/Codex 提示形成潜在冲突。
- **最大的结构性差距是预算与生命周期**：Codex 对 AGENTS、skills、deferred tools、managed developer 都有硬上限；DSH 有 catalog/正文/工具加载分层；OpenCode V1 的 AGENTS、skills、MCP 基本没有统一 token 预算，V2 的增量机制又尚未覆盖全部能力。

因此，OpenCode 的后续优化不应只改提示词文案，而应同时回答三个结构问题：工具面是否分层、上下文是否按源维护、每类指令是否有预算和明确归属。
