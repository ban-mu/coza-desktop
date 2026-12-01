# Coast Desktop 项目总结（对照《文档1任务文档》更新）

> 更新于 2026-12-01。本文覆盖旧版 SUMMARY.md，包含：项目定位、与任务文档的差距对照、本次实际改动、API Key 配置步骤、数据存储与剩余里程碑。

---

## 一、项目定位

**Coast Desktop 是一个本地优先（Local-First）的企业内网 AI 研发协作桌面工作台**，Electron + React 实现。用户选定本地工作区后，内置 Agent 可以读取文件树、检索代码、写文件、执行命令，也可以挂载 MCP 工具与本地知识库；所有高危操作都要人工审批，模型密钥只保存在本机。

对应的任务文档是 [文档1任务文档.md](file:///d:/D/ai/文档1任务文档.md)（Claude Code 风格克隆，分 6 个里程碑）。

---

## 二、与任务文档的差距对照（本次处理后）

| 里程碑 | 文档要求 | 处理前 | 本次处理后 |
| --- | --- | --- | --- |
| M1 骨架 | Electron + React、文件树、`selectWorkspace` | IPC 选目录 ✅，**无文件树** | ✅ 侧栏新增惰性加载文件树 |
| M1 技术栈 | antd 6 + React 19 + React Router | antd 6（设置面板）+ 自绘 Less（对话区） | ✅ 已接入 antd 6 / React 19，Router 未引入 |
| M2 上下文 | 前端只传 `conversationId` + 最新输入，主进程拼装 | ✅ 已符合 | ✅ 保持（主进程按 sessionId 读会话重建历史） |
| M2 长文本 | 超长文本转存本地文件，IPC 只传 `filePath` | ❌ | ✅ >8000 字符自动转存 `userData/data/tmp/attachments`，主进程读取并注入本轮上下文，会话 JSON 只存摘要 |
| M2 流式 | SSE 流式输出 | ✅ | ✅ 保持 |
| M3 RAG | 切分滑窗、Embedding、向量召回 Top-K、重排 | ❌ 整块缺失 | ✅ **轻量版**：500 字符 / 50 重叠切分，千问 Embedding，本地 JSON 向量库，余弦 Top-K 召回注入 System Prompt |
| M3 长期记忆 | 偏好与项目背景持久化并在新会话注入 | ❌ | ✅ 纯文本 `memory.md`，设置面板可编辑，每轮注入 |
| M3 存储 | SQLite + Chroma/LanceDB | 无 | ⏸ 经确认先用 JSON 向量库，**未引入原生模块** |
| M4 MCP | MCP Client + 子进程 + 工具列表 | ✅ 已完成（stdio、热重载、强制审批） | ✅ 保持 |
| M4 Skill | `skills/SKILL.md` 解析与 Tool↔Skill 映射 | ❌ | ❌ 未做（见剩余里程碑） |
| M4 工具路由 | 50+ 工具时 Embedding 预筛选 Top-5 | ❌ | ⏸ 工具量未到瓶颈，未做 |
| M5 Agent | ReAct 循环、Max Steps=10 | ✅（Max Steps 可配 1–20，默认 8） | ✅ 保持 |
| M5 防死循环 | 最大步数、连续同工具同参数检测、全局超时熔断 | 只有步数上限 | ✅ 重复调用检测 + 全局超时熔断（默认 300s，可配 30s–30min） |
| M5 Plan 模式 | 先出方案，人工确认后再改 | ❌ | ✅ `propose_plan` 工具 + 修改类工具拦截 + 审批弹窗 |
| M6 连续提问 | 执行中可提前输入草稿，失败保留 | ❌ | ❌ 未做 |
| M6 对话 Fork | 历史节点 Fork 新分支 | ❌ | ❌ 未做 |
| M6 Office 选区编辑 | 悬浮菜单 AI 修改 + 原文件备份 | ❌ | ❌ 未做（Mock 也未做） |
| M6 SQL 性能分析 | 模拟 SQL 耗时与优化建议 | ❌ | ❌ 未做 |
| 模型接入 | 兼容 DeepSeek / Qwen | 有 GLM/DeepSeek/Kimi，**无千问** | ✅ 新增千问 DashScope 供应商；DeepSeek 增加 Flash 档；模型列表可在设置中编辑 |

---

## 三、本次改动清单

### 1. 模型接入（千问 + DeepSeek Flash）

- [providers/index.ts](file:///d:/D/ai/agent/coast-desktop/src/main/providers/index.ts)
  - 新增 `qwen` 预设：OpenAI 兼容协议，`https://dashscope.aliyuncs.com/compatible-mode/v1`，模型 `qwen3.8-flash / qwen-plus / qwen-turbo / qwen-max`。
  - DeepSeek 模型列表改为 `deepseek-v4-flash / deepseek-v4 / deepseek-chat / deepseek-reasoner`（Flash 置首，最便宜）。
  - 供应商顺序调整为 `mock → qwen → deepseek → glm → kimi → custom`：只配了千问/DeepSeek 时，「自动决策」的通用任务会落到 `qwen3.8-flash`。
- 设置面板新增 **「可选模型（逗号分隔）」输入框**，保存后写入 `settings.providers[id].models`，切换菜单与自动路由立即生效。这样即使某个模型 ID 失效，也能在 UI 里直接改，不用改代码。

### 2. 工作区文件树（M1）

- 新增 IPC `workspace:tree`（[ipc.ts](file:///d:/D/ai/agent/coast-desktop/src/main/ipc.ts)）：按相对路径列目录，做工作区越界校验，跳过隐藏目录与 `.git / node_modules / dist` 等，目录优先排序，单层最多 400 项。
- 新增 [FileTree.tsx](file:///d:/D/ai/agent/coast-desktop/src/renderer/src/components/FileTree.tsx)：**惰性展开**，点开目录才请求子项，侧栏「文件」区块展示当前主工作区。

### 3. 长文本转存（M2）

- 新增 IPC `chat:stash`：把超长文本写入 `userData/data/tmp/attachments/paste-*.txt`，返回 `{ path, chars }`。
- [appStore.ts](file:///d:/D/ai/agent/coast-desktop/src/renderer/src/store/appStore.ts)：输入 >8000 字符时先 stash，再以「路径」发送；Composer 在 >4000 字符时提示，>8000 提示将自动转存。
- 主进程 [ipc.ts](file:///d:/D/ai/agent/coast-desktop/src/main/ipc.ts) 的 `readAttachment()`：校验路径必须位于附件目录内，读取正文（上限 20 万字符）注入本轮上下文；会话里只保留「附件已转存，共 N 字符」的摘要，避免超长 JSON 落盘。

### 4. 防死循环 + Plan 模式（M5）

- [loop.ts](file:///d:/D/ai/agent/coast-desktop/src/main/agent/loop.ts)
  - **连续重复调用检测**：同名工具 + 参数 JSON 完全一致连续出现，立即发 `run:error` 并中断本轮。
  - **Plan 拦截**：Plan 模式开启时，未确认计划前，所有 `requiresApproval` 工具（写入/命令/MCP）直接返回提示，不执行。
  - **历史回放修复**：只回放拿到结果的工具调用，避免中断后产生 `tool_use` 无 `tool_result` 的非法消息序列（否则下一轮 OpenAI/Anthropic 会 400）。
- [tools.ts](file:///d:/D/ai/agent/coast-desktop/src/main/agent/tools.ts)：新增 `propose_plan` 工具，把计划原文抛给审批弹窗，确认后返回「已确认」，拒绝则要求模型停止。
- 全局超时：[ipc.ts](file:///d:/D/ai/agent/coast-desktop/src/main/ipc.ts) 在 `executeRun` 内起定时器，到点 `abort()` 并推送「执行超时，已熔断」。
- UI：Composer 新增「计划：开/关」chip，设置面板可切换并调整全局超时秒数。

### 5. 轻量 RAG（M3）

新增 `src/main/rag/`：

| 文件 | 职责 |
| --- | --- |
| `store.ts` | JSON 向量库（`userData/data/rag/index.json`）、500/50 滑窗切分、余弦相似度、Top-K 检索；最多 50 文档 / 单文档 400 块 |
| `embed.ts` | 调千问 DashScope OpenAI 兼容 `/embeddings`，10 条一批；未配千问 Key 时给出明确报错 |
| `service.ts` | 导入文档（≤1MB 纯文本，单文件 ≤20 万字符）与 `retrieveContext()` 拼装参考资料 |

- 新增 IPC：`rag:list / rag:import / rag:remove / rag:clear`，导入走系统文件选择框（md/txt/json/log/csv/ts/js/py/java/go/sql）。
- Agent 每轮对话前检索 Top-K（默认 5），拼成「本地知识库参考资料」附加到 System Prompt；检索失败（未配 Key/网络问题）静默降级，不影响正常对话。
- 设置面板新增知识库区块：启用/关闭召回、Top-K、向量模型、文档列表与删除/清空。

### 6. 长期记忆（M3）

- `userData/data/memory.md` 纯文本，`memory:get / memory:save` 读写。
- 每轮 `buildSystemPrompt()` 注入「长期记忆：用户偏好与项目背景」（截断 4000 字符）。
- 设置面板新增「长期记忆」文本域与保存按钮。

### 7. 共享契约与安全边界

- [types.ts](file:///d:/D/ai/agent/coast-desktop/src/shared/types.ts)：新增 `FileNode`、`RagDocMeta`、`SendPayload.attachmentPath`，`AppSettings` 增加 `planMode / runTimeoutMs / ragEnabled / ragTopK / embeddingModel`。
- [ipc.ts（shared）](file:///d:/D/ai/agent/coast-desktop/src/shared/ipc.ts) 与 [api.ts](file:///d:/D/ai/agent/coast-desktop/src/shared/api.ts)：补齐通道常量与类型契约；preload 同步暴露。
- 渲染进程仍然只能通过 `window.coast` 白名单访问能力，文件系统、命令执行、密钥操作全部留在主进程。

---

## 四、更新后的一次对话链路

1. Composer 提交 → 前端 >8000 字符先 `chat:stash` 转存，再 `chat:send(sessionId, 摘要文本, attachmentPath)`。
2. 主进程 `chat:send` 中断旧任务、生成 `runId`、启动全局超时定时器，异步执行。
3. 内置内核：`resolveProvider` 选模型 → `readAttachment` 读取附件正文 → `retrieveContext` 做 RAG 召回 → 进入 ReAct 循环。
4. 每步：流式文本/思考 → 工具调用（Plan 拦截 → 重复检测 → 审批 → 执行）→ 结果回填 → 下一步。
5. 触发条件时中断：Max Steps / 重复调用 / 全局超时 / 用户手动停止。
6. 事件经 `chat:event` 推送，Zustand 更新气泡、工具卡片与运行状态；`run:done` 落盘并刷新侧栏。

---

## 五、API Key 从哪里配置（千问 + DeepSeek Flash）

### 步骤

1. 启动应用（`npm run dev`，或安装 `release/Coast Desktop Setup 0.1.0.exe`）。
2. 点左下角 **齿轮图标 → 设置**，进入 **「供应商与密钥」** 区块。
3. 找到 **「千问 Qwen（DashScope）」** 卡片：
   - Base URL：保持默认 `https://dashscope.aliyuncs.com/compatible-mode/v1`（已预填）
   - **API Key**：粘贴阿里云百炼 / DashScope 的 `sk-...` Key
   - 可选模型：默认 `qwen3.8-flash, qwen-plus, qwen-turbo, qwen-max`（可编辑）
   - 点卡片右下角 **「保存」**
4. 找到 **「DeepSeek V4」** 卡片：
   - Base URL：保持默认 `https://api.deepseek.com/v1`
   - **API Key**：粘贴 DeepSeek 平台的 Key
   - 可选模型：默认 `deepseek-v4-flash, deepseek-v4, deepseek-chat, deepseek-reasoner`
   - 点 **「保存」**
5. 回到输入框，点底部 **供应商 chip** 选择「千问 Qwen」或「DeepSeek V4」，再点 **模型 chip** 选 `qwen3.8-flash` / `deepseek-v4-flash`。
   - 若保持 **「自动决策（Auto）」**：编码任务优先 GLM（无 Key 则回退）、推理任务优先 DeepSeek（Flash）、长文优先 Kimi（无 Key 则回退），其余落到第一个已配 Key 的供应商，即 **千问 `qwen3.8-flash`**。

### 若模型 ID 不可用

DeepSeek 各账号的 Flash 型号命名可能不同。若聊天报 `model not found`：

1. 设置 → DeepSeek 卡片 → 把「可选模型」改成 `deepseek-chat`（或控制台确认后的准确 ID），保存；
2. 重新打开 Composer 的模型菜单选择即可，无需改代码。

### 知识库（RAG）用的 Key

RAG 的向量化固定走 **千问**（DeepSeek 没有公开 Embedding 接口）：

- 设置 → 本地知识库（RAG）→ 向量模型默认 `text-embedding-v3`（可改）；
- 导入文档前必须先保存千问 Key，否则会提示「未配置千问 API Key」。

### 密钥存放位置

- 加密后写入 `userData/data/secrets.json`（Electron `safeStorage`，降级时为 `raw:` 前缀）；
- `userData` 路径在 **设置面板底部** 显示（Windows 一般为 `%APPDATA%\coast-desktop`）；
- 渲染进程永远拿不到明文 Key，只能拿到「是否已配置」的状态。

---

## 六、数据与配置一览

| 路径（`userData/data/` 下） | 内容 |
| --- | --- |
| `settings.json` | 供应商/模型、思考强度、内核、maxSteps、planMode、runTimeoutMs、RAG 开关、Top-K、embeddingModel、工作区、供应商 BaseURL/模型覆盖 |
| `secrets.json` | safeStorage 加密的 API Key |
| `sessions/<uuid>.json` | 会话与消息、思考、工具调用记录、耗时 |
| `workspaces.json` | 最近 8 个工作区 |
| `mcp.json` | MCP Server 配置 |
| `memory.md` | 长期记忆（用户偏好 / 项目背景） |
| `rag/index.json` | 知识库文档、切分块与向量 |
| `tmp/attachments/*.txt` | 超长文本转存附件 |

---

## 七、验证结果

- `npm run typecheck`（主进程 + 渲染进程双 tsconfig）：通过。
- `npm run build`（electron-vite 三段构建）：通过（main 73.68 kB / preload 5.11 kB / renderer 689.95 kB）。
- 未运行端到端 GUI 测试；建议首次启动后按下方顺序自检：
  1. 选主工作区 → 侧栏「文件」能否逐级展开；
  2. 设置里保存千问 Key → 发一句「你好」确认走 `qwen3.8-flash`；
  3. 粘贴 1 万字符文本发送 → 会话里显示附件摘要、`tmp/attachments` 出现文件；
  4. 开启 Plan 模式 → 让 Agent 写文件，应先弹「执行计划确认」；
  5. 设置里导入一个 md 文档 → 提问命中内容，回答中出现「参考资料」依据。

---

## 八、已知限制与剩余里程碑

1. **UI 技术栈**：已接入 antd 6（`ConfigProvider` 品牌色主题 + `zh_CN`，设置面板组件化）与 React 19，对话区保留自绘 Less，仍未引入 React Router。
2. **存储未用 SQLite / 向量库**：会话、记忆、向量均 JSON 落盘，规模上限见 RAG 说明；未引入 better-sqlite3 / Chroma / LanceDB。
3. **RAG 只支持纯文本**：PDF/Word 解析、父子分块、重排（Rerank）、混合检索（BM25）未做。
4. **Skill 体系缺失**：尚无 `skills/SKILL.md` 解析与 Tool↔Skill 映射。
5. **工具路由未做**：工具数量少，未实现 Embedding 预筛 Top-5。
6. **M6 全部未做**：连续提问草稿、对话 Fork、Office 选区编辑（Mock）、SQL 耗时分析与优化建议。
7. **Claude Code CLI 内核无审批与工具可视化**：只有单向文本流。
8. **`autoDecision` 仍是死配置**，顶部「通用助手/研发协作」切换仅为视觉状态。
9. **单会话单任务**：新消息会中断正在运行的旧任务；无并发会话运行。
10. **长文本附件正文只进本轮上下文**：后续轮次回放的是摘要，历史追问细节需重新读取文件（如需长期引用可把文档导入知识库）。

---

## 九、常用命令

```bash
npm install          # 安装依赖
npm run dev          # 开发模式
npm run typecheck    # 双 tsconfig 类型检查
npm run build        # 构建三段产物到 out/
npm run dist         # 构建 + 打包 Windows 安装包到 release/
```

---

## 十、Python AI 服务（coza-server）

桌面端新增了供应商 **「Coast AI 服务（FastAPI）」**，默认指向 `http://127.0.0.1:8000/v1`：

- Renderer 仍只发 IPC；Main 进程携带 JWT 请求 FastAPI 的 `/v1/chat/completions`，解析 SSE 后经 `chat:event` 推给前端；
- 登录接口 `/api/auth/login` 返回的 JWT 由主进程写入 safeStorage，渲染层拿不到明文；
- 后端未配置 `LLM_API_KEY` 时使用离线 Mock 流，整条 SSE 链路可直接跑通。

启动方式：

```powershell
cd h:\ai\agent\coza-server
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000
```

随后在桌面端「设置 → 供应商与密钥 → Coast AI 服务（FastAPI）」用 `test / 123456` 登录，即可在输入框选择该供应商与 `coast-chat` 模型。
