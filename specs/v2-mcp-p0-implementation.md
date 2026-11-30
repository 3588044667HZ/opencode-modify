# V2 MCP P0 实现计划

> 状态：已实现 P0（2026-11-29）
> 目标分支：`context-reconciliation`
> 参考代码：本地 V1 `packages/opencode/src/mcp/*`；上游仅作为只读参考，不建立跟随关系。
> P0 目标：V2 会话能够使用 MCP tools、resources 和 instructions，并保持现有权限、命名和生命周期约束。

## 1. 范围

### 包含

- 读取 V2 配置中的 `mcp.servers`
- local（stdio）与 remote（HTTP/SSE）MCP 连接
- MCP tool 注册、调用、错误转换、输出截断
- MCP resources：
  - `list_mcp_resources`
  - `list_mcp_resource_templates`
  - `read_mcp_resource`
- MCP server instructions 进入 V2 SystemContext
- 按 agent/session 权限过滤
- MCP tool 变化和连接状态变化后的重同步
- Location 关闭时的连接和子进程清理
- V2 与 V1 不重复连接同一 server

### 不包含

- lazy loading / tool search
- code mode 折叠 MCP
- MCP prompts / skills
- elicitation / sampling / tasks
- V2 侧 MCP 管理 UI（add/connect/disconnect）
- OAuth 授权 UI（可先保留 `needs_auth` 状态）
- 二进制 resource 落盘

## 2. 当前代码基线

- V2 tool 注册：
  - `packages/core/src/tool/registry.ts`
  - `packages/core/src/tool/tools.ts`
  - `packages/core/src/tool/tool.ts`
  - `packages/core/src/tool/builtins.ts`
- V2 Location 服务：
  - `packages/core/src/location-services.ts`
- V2 配置：
  - `packages/core/src/config.ts`
  - `packages/core/src/config/mcp.ts`
  - `packages/core/src/v1/config/migrate.ts`
- V2 Session runner：
  - `packages/core/src/session/runner/llm.ts`
- V2 SystemContext：
  - `packages/core/src/system-context/builtins.ts`
  - `packages/core/src/skill/guidance.ts`
  - `packages/core/src/reference/guidance.ts`
- V1 MCP 可复用源码：
  - `packages/opencode/src/mcp/index.ts`
  - `packages/opencode/src/mcp/catalog.ts`
  - `packages/opencode/src/mcp/auth.ts`
  - `packages/opencode/src/mcp/oauth-provider.ts`
  - `packages/opencode/src/mcp/oauth-callback.ts`
  - `packages/opencode/src/mcp/browser.ts`
- V1 MCP 的调用适配：
  - `packages/opencode/src/session/tools.ts:395` 起
  - `packages/opencode/src/session/system.ts:150` 起

## 3. 关键前置决策

### 3.1 V1/V2 不能同时连接同一 MCP server

V1 MCP 仍存在于 app/server 层。V2 如果直接按同一配置再连接一次，会重复：

- spawn stdio 子进程
- 打开 OAuth 回调端口
- 建立重复 remote 连接
- 在 UI 中产生两套状态

推荐方案（P0 首选）：

```text
把 MCP 连接实现迁入 packages/core
V1 改为复用/转接同一套 core MCP 实现
V2 Location 和 V1 共享“单进程内按 server 单例”的连接所有权
```

如果 P0 暂时不动 V1，则必须加互斥开关：

```text
V2 MCP 启用时，V1 MCP 连接必须关闭；或 V2 MCP 只在无 V1 MCP 的独立进程启用。
```

**不要在没有互斥的情况下让 V1 和 V2 各自连接同一配置。**

### 3.2 工具注册所有权

MCP 连接和工具发现属于 Location-scoped 服务：

- 新增 core MCP Location 节点
- 由 `locationServices` 组装
- 通过 `Tools.Service.register` 注册 MCP tool
- 子 Session 复用同一个 Location 的注册表
- 连接或工具列表变化时，关闭旧 scope 并重新注册

### 3.3 JSON Schema 适配

V2 `Tool.make` 目前主要接受 Effect Schema，而 MCP 提供原始 JSON Schema。

P0 需要新增一个 raw JSON Schema 适配层，建议命名为：

```text
Tool.fromJsonSchema
```

要求：

- 尽量保留 MCP 原始 input schema
- 无法转换时降级为宽松 `Schema.Unknown`，不能因为 schema 不支持就静默丢掉工具
- 参数验证失败要返回可读的 tool error
- tool 的名称必须满足 V2 的 `[A-Za-z][A-Za-z0-9_-]{0,63}` 限制

## 4. 实施步骤

### Step 0：建立基线和开关

1. 在 V2 config/experimental 中增加 MCP P0 开关，默认关闭。
2. 加一个防重复连接的守卫：
   - V1 MCP 活跃时，V2 MCP 启动必须被拒绝或降级；
   - 记录明确日志，不要静默重复连接。
3. 在 `packages/core/package.json` 增加 `@modelcontextprotocol/sdk` 依赖，并更新锁文件；优先使用与 V1 相同版本，减少行为差异。

### Step 1：迁移纯逻辑

优先复制/适配以下 MCP 纯逻辑到 `packages/core/src/mcp/`：

- `catalog.ts`：分页、tool/resource 列表、命名 sanitize
- `auth.ts`
- `oauth-provider.ts`
- `oauth-callback.ts`
- `browser.ts`

不要先搬连接状态机；先保证 catalog/auth 不依赖 V1 `InstanceState`。

### Step 2：实现 V2 MCP 连接服务

新增：

```text
packages/core/src/mcp/index.ts
packages/core/src/mcp/client.ts
packages/core/src/mcp/pool.ts
packages/core/src/mcp/connection.ts
```

职责：

- 从 V2 `Config` 读取 `mcp.servers`
- local：stdio，处理 command/cwd/environment
- remote：HTTP/SSE，处理 headers、OAuth 状态
- 按 Location 管理连接和清理
- 首次使用并发连接、缓存结果
- 有界 startup wait，不能阻塞 Location 打开
- 监听 `ToolsChanged` / `StatusChanged`
- 关闭时取消请求、关闭 client、杀 stdio 子进程
- `needs_auth` / `failed` / `disabled` 状态可观测

实现时优先参考 V1 `packages/opencode/src/mcp/index.ts`，但把：
- `InstanceState` → V2 `Location`
- `ConfigV1` → V2 `Config`
- `EventV2Bridge` → V2 `EventV2`
- V1 `McpTool` 形状 → V2 tool adapter

### Step 3：新增 MCP Location 节点

在 `packages/core/src/location-services.ts` 加入 MCP 服务节点，并确保依赖顺序：

```text
Config
→ FSUtil / spawner
→ Mcp connection
→ MCP tool registration
→ ToolRegistry
→ SessionRunner
```

MCP 节点不能反向依赖 SessionRunner。

### Step 4：实现 tool 适配和注册

新增：

```text
packages/core/src/mcp/tool.ts
packages/core/src/tool/json-schema.ts（或扩展 tool.ts）
```

注册逻辑：

1. 从 MCP client 获取 tool 列表。
2. 生成稳定名称：
   - `sanitize(server) + "_" + sanitize(tool)`
   - 首字符不是字母时加前缀
   - 超过 63 字符时截断并加稳定 hash
   - 处理 sanitize 后碰撞
3. 转为 V2 `Tool`：
   - description
   - raw/adapted input schema
   - output schema 可选
   - execute → MCP `callTool`
   - text/image/resource content → V2 `Tool.Content`
   - 错误 → `Tool.Failure`
4. 通过 `Tools.Service.register` 注册。
5. 权限 action 使用最终 tool 名称。
6. ToolsChanged 时：
   - 关闭旧注册 scope
   - 重新获取 catalog
   - 注册新列表
   - 在途旧调用应返回 stale，而不是执行到错误 tool

### Step 5：实现 resources 工具

只有当至少一个连接声明 resources capability 时注册：

- `list_mcp_resources`
- `list_mcp_resource_templates`
- `read_mcp_resource`

要求：

- 固定工具名和 schema
- 权限 action 使用 `read`
- 资源 URI 按 server 隔离
- 大小限制和 MIME 过滤
- 不支持的二进制 resource 返回文本说明，不写入上下文

### Step 6：MCP instructions

新增：

```text
packages/core/src/mcp/guidance.ts
```

实现方式参考 `SkillGuidance` / `ReferenceGuidance`：

- 读取有 instructions 且当前 agent 可用的 server
- 组装 `<mcp_instructions><server name="...">...</server></mcp_instructions>`
- 通过 `SystemContext.make` 注册
- 源变化时通过 Context Epoch 更新/移除
- 默认上限建议 32 KiB
- 工具被权限整体禁用时，不发送该 server 的 instructions

在 `packages/core/src/session/runner/llm.ts` 的 `loadSystemContext` 中加入 MCP guidance。

### Step 7：权限和 Session 集成

- 直接 MCP tool：permission action = 最终 tool 名，resource = `*`
- MCP resources：permission action = `read`
- 参数校验失败 → tool error，不抛出 provider 级错误
- 子 Session 继承相同 Location 的 MCP 工具集，但按自己的 agent 权限过滤
- `materialize(agent.permissions)` 不应启动不需要的 server；首次访问时再 flush/等待 startup

### Step 8：清理和重同步

- Location 关闭：关闭所有 client，取消 inflight，清理 stdio
- Location TTL 回收：不能泄漏 MCP 子进程
- `ToolsChanged`：重新注册，旧调用 stale
- `StatusChanged`：更新状态；failed 后允许下一次显式重连
- 连接失败：返回可读错误，不能让整个 Session 启动失败

## 5. 文件清单

### 新增

```text
packages/core/src/mcp/index.ts
packages/core/src/mcp/client.ts
packages/core/src/mcp/pool.ts
packages/core/src/mcp/connection.ts
packages/core/src/mcp/catalog.ts
packages/core/src/mcp/tool.ts
packages/core/src/mcp/guidance.ts
packages/core/src/mcp/auth.ts
packages/core/src/mcp/oauth-provider.ts
packages/core/src/mcp/oauth-callback.ts
packages/core/src/mcp/browser.ts
```

### 修改

```text
packages/core/package.json
packages/core/src/location-services.ts
packages/core/src/session/runner/llm.ts
packages/core/src/tool/tool.ts
packages/core/src/tool/registry.ts（仅在需要 raw schema/动态注册时）
packages/core/src/v1/config/migrate.ts（修正只含 mcp 的 V1 配置识别）
packages/opencode/src/mcp/*（如果采用共享所有权，改为转接 core 实现）
```

### 测试

```text
packages/core/test/mcp/catalog.test.ts
packages/core/test/mcp/tool.test.ts
packages/core/test/mcp/resources.test.ts
packages/core/test/mcp/guidance.test.ts
packages/core/test/mcp/lifecycle.test.ts
packages/core/test/session-runner.test.ts
```

## 6. 测试清单

### catalog / 命名

- tool/resource 分页
- sanitize、首字符、63 字符截断、hash 碰撞
- 同 server 同名 tool 去重
- 多 server 隔离

### tool

- stdio server 发现 tool
- 参数校验失败
- 成功调用 text 输出
- 图片/文件 content
- MCP 返回 `isError`
- 连接断开
- 输出超限截断

### resources

- list/read
- template
- 资源大小/MIME 限制
- read 权限过滤

### instructions

- 初始 baseline 包含 MCP instructions
- server 移除后产生 removed 更新
- instruction 变化后产生 update
- 权限整体禁用时不出现

### lifecycle

- 首次使用连接
- startup timeout
- ToolsChanged 重注册
- 旧工具调用 stale
- Location 关闭清理子进程
- V1/V2 重复连接守卫

### session

- `materialize` 后 MCP tool 出现在请求 definitions
- settle 调用正确
- child session 可见同 Location 的 MCP tool
- 不同 agent 权限过滤不同

## 7. 验收标准

- V2 会话能看到并调用 MCP tools
- MCP resources 可列出和读取
- MCP instructions 进入 SystemContext
- agent/session 权限生效
- stdio 子进程不会泄漏
- V1/V2 不会重复连接同一 server
- 连接失败不会阻塞普通 Session
- `bun typecheck` 通过
- 定向 MCP 和 session 测试通过
- V1 现有行为不回归

## 8. 风险

1. **V1/V2 双连接**：最高风险，必须先定共享所有权或互斥开关。
2. **JSON Schema 适配**：MCP schema 可能包含 V2 不支持的关键字，必须宽松降级。
3. **工具名冲突**：扁平命名和 63 字符限制需要确定性规则。
4. **上下文成本**：P0 仍会发送全部 MCP tool schema；lazy loading 延后。
5. **OAuth**：先保留状态和认证代码，不先做 UI。
6. **Location TTL**：60 分钟回收可能断开连接，需要可观测和重连。
7. **工具热更新**：旧调用必须 stale，不能误执行新定义。

## 9. 实施顺序建议

```text
Step 0 开关 + 防重复连接
→ Step 1 纯逻辑迁移
→ Step 2 连接服务
→ Step 3 Location 节点
→ Step 4 tool 注册/调用
→ Step 5 resources
→ Step 6 instructions
→ Step 7 权限/session
→ Step 8 清理/热更新
→ 测试和验收
```

每个 Step 独立提交，避免一次引入连接、schema、权限和 lifecycle 的全部风险。
## 10. Dispatch 安排

### 10.1 分工原则

- **Lead 负责共享接口、最终集成和验收**，不把 `location-services.ts`、`session/runner/llm.ts`、`tool/registry.ts`、`package.json` 同时交给多个成员。
- **每个 member 只拥有明确文件**，不得跨边界修改；发现需要改共享接口时，先在 blackboard 写 `plan/mcp-interface`，由 Lead 统一变更。
- **member 不提交 commit**；完成代码和测试后返回变更文件、测试结果、风险，Lead 复核后统一提交。
- **默认 concurrency 3**，MCP P0 不建议超过 4。Wave 1 可并行，Wave 2 依赖 Wave 1 接口，必须等接口冻结。
- **优先同一工作区 + 文件所有权**。只有在两个成员完全独立时才使用独立 worktree；P0 不做多 worktree 合并，避免引入额外冲突。

### 10.2 Wave 0：Lead 先做

在主会话完成，不分发：

1. 增加 MCP P0 feature flag。
2. 添加 `@modelcontextprotocol/sdk` 到 `packages/core/package.json`，更新锁文件。
3. 定义并冻结共享接口：
   - `Mcp.Server`
   - `Mcp.Connection`
   - `Mcp.Tool`
   - `Mcp.Resource`
   - `Mcp.Status`
4. 实现 V1/V2 防重复连接守卫。
5. 建立 blackboard 键：
   - `plan/mcp-interface`
   - `result/mcp-catalog`
   - `result/mcp-tool-adapter`
   - `result/mcp-connection`
   - `result/mcp-resources`
   - `result/mcp-guidance`
   - `result/mcp-tests`

Wave 0 完成后才启动 Wave 1。

### 10.3 Wave 1：并行 3 个 member

使用 `dispatch`，`mode: "join"`，`concurrency: 3`。

#### Member A：MCP 纯逻辑

职责：

- `packages/core/src/mcp/catalog.ts`
- `packages/core/src/mcp/auth.ts`
- `packages/core/src/mcp/oauth-provider.ts`
- `packages/core/src/mcp/oauth-callback.ts`
- `packages/core/src/mcp/browser.ts`
- `packages/core/test/mcp/catalog.test.ts`

要求：

- 从 V1 源码适配，不直接依赖 `packages/opencode`
- 不修改连接状态机
- 完成 tool/resource 分页和命名 sanitize
- 跑 catalog 测试

#### Member B：Tool/JSON Schema 适配

职责：

- `packages/core/src/tool/json-schema.ts`（或扩展 `tool.ts`）
- `packages/core/src/mcp/tool.ts`
- `packages/core/test/mcp/tool.test.ts`

要求：

- 实现 `Tool.fromJsonSchema` 或等价 raw schema 适配
- 覆盖参数校验、错误转换、输出 content 归一化
- 不修改 Location、SessionRunner、ToolRegistry
- 使用 Wave 0 冻结接口

#### Member C：测试 harness / fake MCP server

职责：

- `packages/core/test/mcp/fixtures/*`
- `packages/core/test/mcp/lifecycle.test.ts`
- 可复用的 stdio fake server

要求：

- 不修改生产代码
- 支持启动、列表、callTool、resources、ToolsChanged、断开
- 提供后续 Wave 2 使用的 fixture
- 报告启动/关闭/timing 注意事项

Wave 1 结束后 Lead 做一次接口 review，冻结接口，再启动 Wave 2。

### 10.4 Wave 2：并行 2 个 member

使用 `dispatch`，`mode: "join"`，`concurrency: 2`。

#### Member D：连接服务

职责：

- `packages/core/src/mcp/client.ts`
- `packages/core/src/mcp/pool.ts`
- `packages/core/src/mcp/connection.ts`
- `packages/core/src/mcp/index.ts`

要求：

- 只实现连接、状态、生命周期、ToolsChanged
- 使用 Wave 1 的 catalog/tool 适配
- 不修改 `location-services.ts` 和 `runner/llm.ts`，把集成点报告给 Lead
- 跑 lifecycle 测试

#### Member E：resources + instructions

职责：

- `packages/core/src/mcp/resources.ts`
- `packages/core/src/mcp/guidance.ts`
- `packages/core/test/mcp/resources.test.ts`
- `packages/core/test/mcp/guidance.test.ts`

要求：

- resources 三工具
- instructions SystemContext source
- 权限过滤和 32 KiB 上限
- 不修改 `index.ts` 共享连接逻辑
- 使用 Wave 0 的 `Mcp.Tool` 接口

Wave 2 结束后，Lead 做集成。

### 10.5 Wave 3：Lead 集成，不分发

Lead 负责：

- `packages/core/src/location-services.ts` 加入 MCP 节点
- `packages/core/src/session/runner/llm.ts` 加入 MCP guidance/flush
- `packages/core/src/tool/registry.ts` 的最小改动
- V1/V2 共享或互斥开关
- 运行完整定向测试和 typecheck
- 更新 BUILD.md
- 统一提交

### 10.6 Dispatch 使用约束

- 每个 member 的 prompt 必须包含：
  - 自己的文件白名单
  - 不得修改共享文件
  - 必须运行的测试
  - 返回格式：变更文件、接口假设、测试输出、风险
- 不用 `agent_send` 传递长代码；共享内容写 blackboard。
- 遇到接口不一致时，member 不得自行改共享类型；先在 blackboard 标记，等 Lead 决定。
- 如果 Wave 1 或 Wave 2 出现文件冲突，立即降到 `concurrency: 1` 串行处理；不要强行合并。
- 最终集成、权限、迁移、数据库和 build marker 不交给并行 member。

### 10.7 最小可行并行方案

如果时间紧，只开 2 个 member：

```text
Member 1: catalog/auth/oauth + fake server tests
Member 2: tool/json-schema + resources/guidance
Lead: connection/index + location/session integration
```

这个方案比 3+2 慢，但冲突面最小，适合 P0 首次落地。

## 11. 实现记录

- V2 MCP connection, catalog, tool adapter, resources, guidance, and auth/OAuth logic live in `packages/core/src/mcp/`.
- `McpTools` registers MCP tools and resources through `Tools.Service.register`; `SessionRunnerLLM` waits for registration before materializing tools.
- `McpGuidance` feeds SystemContext with agent permission filtering and a 32 KiB cap.
- Enable with `OPENCODE_V2_MCP=1` or `experimental.mcp.enabled=true`. V1 skips MCP when the flag/config is set, and a process-wide ownership guard prevents duplicate connections.
- Added `packages/core/test/mcp/{catalog,lifecycle,service,registry,tool,guidance}.test.ts` using a real stdio fixture server.
- Verified: MCP tests pass, core/opencode typecheck pass, 63 V1 MCP regression tests pass. Full core suite has only the pre-existing Windows cross-spawn echo quoting difference.
