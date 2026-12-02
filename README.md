# Coast Desktop 项目总结（对照《文档1任务文档》更新）

> 更新于 2026-12-02。本文覆盖旧版 SUMMARY.md，包含：项目定位、统一登录与网关模型映射、数据存储与剩余里程碑。

---

## 一、项目定位

**Coast Desktop 是一个企业内网 AI 研发协作桌面工作台**，Electron + React 实现。Agent 对话的默认链路是 `Coast 企业网关 agent-chat → coza-server`：服务端运行多步工具循环与服务端 RAG 检索，客户端负责会话、历史摘要、知识库上传与流式展示。客户端原有的本地 ReAct 内核、内置工具、审批桥、Claude CLI 与本地 RAG 已全部删除，桌面端不再保留双 Agent。桌面端不提供厂商 API Key、Base URL、自动路由或 CLI 配置入口，所有对话与历史摘要均通过企业网关。

当前 Agent 架构与启动方式见本文第十节。

---

## 二、与任务文档的差距对照（本次处理后）

| 里程碑 | 文档要求 | 处理前 | 本次处理后 |
| --- | --- | --- | --- |
| M1 骨架 | Electron + React、文件树、`selectWorkspace` | IPC 选目录 ✅，**无文件树** | ✅ 侧栏新增惰性加载文件树 |
| M1 技术栈 | antd 6 + React 19 + React Router | antd 6（设置面板）+ 自绘 Less（对话区） | ✅ 已接入 antd 6 / React 19，Router 未引入 |
| M2 上下文 | 前端只传 `conversationId` + 最新输入，主进程拼装 | ✅ 已符合 | ✅ 保持（主进程按 sessionId 读会话重建历史） |
| M2 长文本 | 超长文本转存本地文件，IPC 只传 `filePath` | ❌ | ✅ >8000 字符自动转存 `userData/data/tmp/attachments`，主进程读取并注入本轮上下文，会话 JSON 只存摘要 |
| M2 流式 | SSE 流式输出 | ✅ | ✅ 保持 |
| M3 RAG | 切分滑窗、Embedding、向量召回 Top-K、重排 | ❌ 整块缺失 | ✅ 已迁移到 coza-server：上传后由服务端解析、切分、Embedding、JSON 向量库与余弦 Top-K；客户端只负责上传、进度与文档列表 |
| M3 长期记忆 | 偏好与项目背景持久化并在新会话注入 | ❌ | ✅ 纯文本 `memory.md`，设置面板可编辑，每轮注入 |
| M3 存储 | SQLite + Chroma/LanceDB | 无 | ✅ 会话/记忆 JSON 落盘；向量库在服务端 `data/vectors.json`，客户端不再保存向量 |
| M4 MCP | MCP Client + 子进程 + 工具列表 | ✅ 已完成（stdio、热重载、强制审批） | ⏸ MCP 配置、状态与热重载保留；工具已不接入远端 Agent 对话链路 |
| M4 Skill | `skills/SKILL.md` 解析与 Tool↔Skill 映射 | ❌ | ❌ 未做（见剩余里程碑） |
| M4 工具路由 | 50+ 工具时 Embedding 预筛选 Top-5 | ❌ | ⏸ 工具量未到瓶颈，未做 |
| M5 Agent | ReAct 循环、Max Steps | 本地 ReAct 已实现 | ✅ 仅保留 coza-server 远端 Agent（默认 6 步）；客户端本地 ReAct、工具与审批代码已删除 |
| M5 防死循环 | 最大步数、连续同工具同参数检测、全局超时熔断 | 本地内核已有步数与重复检测 | ✅ 服务端 6 步 + 单工具 15 秒；客户端 300 秒全局超时对远端调用生效 |
| M5 Plan 模式 | 先出方案，人工确认后再改 | 本地内核已实现 | ❌ 已随本地内核删除，远端 Agent 不执行本机修改 |
| M6 连续提问 | 执行中可提前输入草稿，失败保留 | ❌ | ❌ 未做 |
| M6 对话 Fork | 历史节点 Fork 新分支 | ❌ | ❌ 未做 |
| M6 Office 选区编辑 | 悬浮菜单 AI 修改 + 原文件备份 | ❌ | ❌ 未做（Mock 也未做） |
| M6 SQL 性能分析 | 模拟 SQL 耗时与优化建议 | ❌ | ❌ 未做 |
| 模型接入 | 兼容 DeepSeek / Qwen | 客户端可配置多个厂商与直连地址 | ✅ 客户端仅暴露网关公开模型，DeepSeek / Qwen 的真实凭据与模型映射统一收口在网关 |

---

## 三、本次改动清单

### 1. 统一登录与模型接入

- 桌面端启动后先进入独立登录页，使用企业网关账号登录；会话有效期为 24 小时，有效期内重启应用可恢复，明确到期或收到 401 后返回登录页。
- JWT 只保存在 Electron 主进程的 safeStorage 中，渲染进程只能获取用户资料与到期时间。
- [providers/index.ts](file:///d:/D/ai/agent/coza-desktop/src/main/providers/index.ts) 只保留企业网关，公开对话模型为 `agent-chat / qwen-flash / qwen-plus / deepseek-flash / deepseek-reasoner`。
- 客户端不再提供厂商密钥、自定义 Base URL、自动路由或 Claude CLI 入口；DeepSeek / Qwen 的真实凭据只在网关加密凭据池中保存和映射。
- 历史摘要固定通过网关调用 `qwen-flash`；客户端已不再调用 Embedding，知识库统一由 coza-server 处理。

### 2. 工作区文件树（M1）

- 新增 IPC `workspace:tree`（[ipc.ts](file:///d:/D/ai/agent/coza-desktop/src/main/ipc.ts)）：按相对路径列目录，做工作区越界校验，跳过隐藏目录与 `.git / node_modules / dist` 等，目录优先排序，单层最多 400 项。
- 新增 [FileTree/index.tsx](file:///d:/D/ai/agent/coza-desktop/src/renderer/src/components/FileTree/index.tsx)：**惰性展开**，点开目录才请求子项，侧栏「文件」区块展示当前主工作区。

### 3. 长文本转存（M2）

- 新增 IPC `chat:stash`：把超长文本写入 `userData/data/tmp/attachments/paste-*.txt`，返回 `{ path, chars }`。
- [appStore.ts](file:///d:/D/ai/agent/coza-desktop/src/renderer/src/store/appStore.ts)：输入 >8000 字符时先 stash，再以「路径」发送；Composer 在 >4000 字符时提示，>8000 提示将自动转存。
- 主进程 [ipc.ts](file:///d:/D/ai/agent/coza-desktop/src/main/ipc.ts) 的 `readAttachment()`：校验路径必须位于附件目录内，读取正文（上限 20 万字符）注入本轮上下文；会话里只保留「附件已转存，共 N 字符」的摘要，避免超长 JSON 落盘。

### 4. 防死循环与全局超时（M5）

- 客户端不再运行本地 ReAct 内核：`loop.ts`、`tools.ts`、`approval.ts`、`claudeCli.ts` 已删除，Plan 模式、重复工具检测与工具审批随之移除。
- 保留全局超时：[ipc.ts](file:///d:/D/ai/agent/coza-desktop/src/main/ipc.ts) 在 `executeRun` 内起定时器，到点 `abort()` 并推送「执行超时，已熔断」，默认 300 秒。
- Agent 步数（默认 6 步）与单工具超时（15 秒）由 coza-server 统一控制。

### 5. 服务端 RAG 迁移（M3）

客户端已删除 `src/main/rag/`（`store.ts / embed.ts / service.ts`），新增 [knowledge.ts](file:///d:/D/ai/agent/coza-desktop/src/main/knowledge.ts) 作为企业知识库调用层：

| 能力 | 实现 |
| --- | --- |
| 文档列表 | `listRagDocs()` → 网关 `GET /api/rag/documents` |
| 上传 | `uploadRagFiles(paths)` 用 `FormData` 上传到网关 `POST /api/rag/upload`，每 800ms 轮询 `/api/rag/upload/{jobId}`，超时 120 秒 |
| 删除 / 清空 | `removeRagDoc(id)`、`clearRagDocs()` |

- 解析、切分（500/50）、Embedding（`text-embedding-v3`）、JSON 向量库与余弦 Top-K 全部在 coza-server 完成，客户端不再持有向量数据或 Embedding 调用。
- 新增 IPC：`rag:list / rag:import / rag:remove / rag:clear`，导入走系统文件选择框（支持 PDF 与常见文本格式）。
- 设置面板知识库区块改为「企业知识库（服务端 RAG）」，只展示上传进度与文档列表，不再提供召回开关、Top-K、向量模型等客户端配置。

### 6. 长期记忆（M3）

- `userData/data/memory.md` 纯文本，`memory:get / memory:save` 读写。
- 每轮 `buildSystemPrompt()` 注入「长期记忆：用户偏好与项目背景」（截断 4000 字符）。
- 设置面板新增「长期记忆」文本域与保存按钮。

### 7. 共享契约与安全边界

- [types.ts](file:///d:/D/ai/agent/coza-desktop/src/shared/types.ts)：删除 `AgentKernel`、`ProviderOverride`、`ApprovalRequest`；`AppSettings` 精简为 `providerId / model / thinking / workspaceRoot / runTimeoutMs`，保留 `FileNode`、`RagDocMeta`、`SendPayload.attachmentPath`。
- [ipc.ts（shared）](file:///d:/D/ai/agent/coza-desktop/src/shared/ipc.ts) 与 [api.ts](file:///d:/D/ai/agent/coza-desktop/src/shared/api.ts)：删除 `approvalRequest / approvalRespond` 通道与 `approval` 命名空间；preload 同步。
- 渲染进程仍然只能通过 `window.coast` 白名单访问能力，文件系统与密钥操作全部留在主进程。

### 8. 渲染组件目录化

`src/renderer/src/components/` 下所有组件统一改为文件夹形式，入口 `index.tsx`、样式 `index.module.less`：

| 组件 | 文件 |
| --- | --- |
| ChatView / Composer / Sidebar / TitleBar | `组件名/index.tsx` + `组件名/index.module.less` |
| SettingsPanel / LoginPage / Home / FileTree | 同上 |
| Icon / RichText | `index.tsx`（Icon、RichText 无独立样式，RichText 复用 ChatView 样式） |

目录化后外部 `import './components/X'` 自动解析 `X/index.tsx`，App.tsx 的外部引用无需修改；组件内部样式统一改为 `./index.module.less`。

---

## 四、更新后的一次对话链路

1. Composer 提交 → 前端 >8000 字符先 `chat:stash` 转存，再 `chat:send(sessionId, 摘要文本, attachmentPath)`。
2. 主进程 `chat:send` 中断旧任务、生成 `runId`、启动全局超时定时器，异步执行。
3. 默认远端路径：`resolveProvider` 选模型 → `readAttachment` 读取附件正文 → `runRemoteAgentTurn`。
4. `runRemoteAgentTurn` 调用 `prepareContext` 整理历史与摘要，剔除旧工具轮次，以 `tools: []` 发起单次流式请求。
5. 选择企业网关 `agent-chat` 时，请求经 coza-gateway 转发到 coza-server；服务端 `app/agent.py` 完成最多 6 步的模型—工具循环，并可用服务端知识库工具检索，再流式返回文本与用量。
6. 客户端全局超时（默认 300 秒）或用户手动停止可中断请求；`run:done` 落盘并刷新侧栏。

---

## 五、桌面端登录与凭据边界

### 登录步骤

1. 按第十节顺序启动 MySQL、coza-gateway、coza-server 和 coza-desktop。
2. 桌面端启动后显示独立登录页，输入体验账号：用户名 `test`，密码 `hh123456`。
3. 登录成功后进入对话工作台，默认模型为 `agent-chat`。登录会话有效期为 **24 小时**；有效期内重启应用会尝试恢复会话，到期或网关明确返回 401 时回到登录页。
4. 网络暂时不可达时不会直接删除本地会话，可在网关恢复后重试；点击“退出登录”会立即清除主进程中的 JWT。

### 公开模型与网关映射

| 桌面端公开模型 | 实际链路 |
| --- | --- |
| `agent-chat` | 网关转发到 coza-server，由服务端运行多步 Agent |
| `qwen-flash` / `qwen-plus` | 网关从加密凭据池选择千问凭据并调用对应厂商模型 |
| `deepseek-flash` / `deepseek-reasoner` | 网关从加密凭据池选择 DeepSeek 凭据并调用对应厂商模型 |
| `text-embedding-v3` | 仅服务端 RAG 使用，客户端不再调用 Embedding |

### 凭据存放位置

- 厂商真实凭据只存在于网关服务端，使用 AES-256-GCM 加密写入 MySQL；桌面端不展示、不输入、不保存这些凭据。
- 登录 JWT 加密写入 `userData/data/secrets.json`（Electron `safeStorage`），渲染进程只能拿到用户资料与到期时间，拿不到 JWT。
- 客户端没有供应商密钥、Base URL、自定义厂商或厂商直连配置入口。

---

## 六、数据与配置一览

| 路径（`userData/data/` 下） | 内容 |
| --- | --- |
| `settings.json` | 网关公开模型、思考强度、runTimeoutMs、工作区 |
| `secrets.json` | safeStorage 加密的网关 JWT，不包含厂商真实凭据 |
| `sessions/<uuid>.json` | 会话与消息、思考、工具调用记录、耗时 |
| `workspaces.json` | 最近 8 个工作区 |
| `mcp.json` | MCP Server 配置 |
| `memory.md` | 长期记忆（用户偏好 / 项目背景） |
| `tmp/attachments/*.txt` | 超长文本转存附件 |

> 知识库（切分、向量、文档注册表）已统一存放在服务端 `coza-server/data/`，客户端不再落盘向量数据。

---

## 七、验证结果

- `npm run typecheck`（主进程 + 渲染进程双 tsconfig）：通过。
- `npm run build`（electron-vite 三段构建）：通过（main 42.70 kB / preload 4.95 kB / renderer 1574.74 kB）。
- 网关认证实测：健康检查正常，错误密码、缺失或无效令牌均被拒绝；正确登录与 `/me` 会话恢复成功，JWT `exp - iat = 86400`。
- 桌面 UI 实测：退出后显示独立登录页，错误密码提示正确，`test` 登录成功后进入工作台；设置页与工作区无厂商 Key、Base URL、Auto 或 Claude CLI 入口。
- 重启桌面端后自动恢复 `test` 会话，安全会话接口仅返回用户资料与到期时间，剩余有效期约 24 小时，不向渲染层暴露 JWT。
- 从桌面 UI 发送 `agent-chat` 消息，完整经过主进程、网关和 coza-server，`run:done` 且无错误。
- 服务端 RAG 端到端实测：登录 → 上传 md → 轮询入库完成 → `/api/rag/documents` 可见 → `agent-chat` 召回命中（回答出文档中的验证码）→ 删除文档，全链路通过。
- `qwen-flash`、`deepseek-flash`、`agent-chat` 均实际调用成功，响应带 `x-trace-id`，网关审计状态为 `ok` 且记录了 token 用量。
- 未等待 24 小时自然到期；本地到期定时清理及对话 401 清理逻辑已通过代码审查。

---

## 八、已知限制与剩余里程碑

1. **UI 技术栈**：已接入 antd 6（`ConfigProvider` 品牌色主题 + `zh_CN`，设置面板组件化）与 React 19，对话区保留自绘 Less，仍未引入 React Router。
2. **本地存储仍是 JSON**：会话、记忆 JSON 落盘，未引入 better-sqlite3；知识库向量已统一放在服务端 `data/vectors.json`（JSON + numpy 余弦）。
3. **RAG 能力边界**：服务端支持 PDF 与常见文本格式，未做 Word 解析、父子分块、重排（Rerank）、混合检索（BM25）。
4. **Skill 体系缺失**：尚无 `skills/SKILL.md` 解析与 Tool↔Skill 映射。
5. **工具路由未做**：工具数量少，未实现 Embedding 预筛 Top-5。
6. **M6 全部未做**：连续提问草稿、对话 Fork、Office 选区编辑（Mock）、SQL 耗时分析与优化建议。
7. **单会话单任务**：新消息会中断正在运行的旧任务；无并发会话运行。
8. **长文本附件正文只进本轮上下文**：后续轮次回放的是摘要，历史追问细节需重新读取文件（如需长期引用可把文档导入知识库）。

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

## 十、三个项目完整启动流程（Windows PowerShell）

企业 Agent 主链路为 **`coza-desktop → coza-gateway:8787 → coza-server:8000 → coza-gateway 内部端点 → 模型厂商`**。

| 项目 | 职责 | 地址 |
| --- | --- | --- |
| coza-gateway | 账号登录、JWT、模型路由、厂商 Key 池、配额与审计 | `http://127.0.0.1:8787` |
| coza-server | FastAPI + LangChain Agent、多步工具调用、服务端 RAG | `http://127.0.0.1:8000` |
| coza-desktop | Electron + React 桌面端，负责交互、会话与流式展示 | 桌面窗口，不监听业务端口 |

启动顺序：**MySQL → coza-gateway → coza-server → coza-desktop**。MySQL 与三个项目分别使用独立 PowerShell 窗口；标有“首次”的命令在依赖已安装、数据库已初始化时可以跳过。

### 1. 准备：启动本地 MySQL

```powershell
d:\D\ai\tools\start-mysql.bat
```

该窗口会持续输出 MySQL 日志，**不要关闭**。数据库地址为 `127.0.0.1:3306`，网关使用 `coast_gateway` 数据库。若 MySQL 已经运行，不要重复启动。

### 2. 启动 coza-gateway（项目一）

新开一个 PowerShell 窗口：

```powershell
cd d:\D\ai\agent\coza-gateway
npm install          # 首次或 package-lock.json 变化后执行
npm run init-db      # 首次初始化；已初始化可跳过
npm run dev
```

- `npm run init-db` 会建库建表、写入模型目录与体验账号；重复执行会把体验账号重置为默认密码。
- 看到 `listening on http://127.0.0.1:8787` 即启动成功。
- 健康检查：`http://127.0.0.1:8787/health`，正常返回 `ok: true` 且 `db: up`。

### 3. 启动 coza-server（项目二）

再新开一个 PowerShell 窗口：

```powershell
cd d:\D\ai\agent\coza-server
python -m venv .venv                                             # 首次执行
.\.venv\Scripts\python.exe -m pip install -r requirements.txt   # 首次或依赖变化后执行
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000
```

- 当前 `.env` 已配置网关内部调用，**不要用 `.env.example` 覆盖现有 `.env`**。
- 看到 Uvicorn 监听 `http://127.0.0.1:8000` 即启动成功。
- 健康检查：`http://127.0.0.1:8000/api/health`，应返回 `status: ok`；`llmConfigured: true` 表示模型调用配置已加载。

### 4. 启动 coza-desktop（项目三）

再新开一个 PowerShell 窗口：

```powershell
cd d:\D\ai\agent\coza-desktop
npm install          # 首次或 package-lock.json 变化后执行
npm run dev
```

Electron 窗口会自动打开。不要只启动桌面端而跳过网关与服务端，否则企业 Agent 对话无法完成。

### 5. 登录并选择 Agent 模型

1. 桌面端启动后进入独立登录页，输入用户名 `test`、密码 `hh123456`。
2. 登录成功后默认选择 **`agent-chat`**；也可以切换到其他网关公开模型。
3. 发送问题后，`agent-chat` 经网关调用 coza-server，由服务端完成多步 Agent 工具循环；其他公开模型由网关映射到对应厂商凭据。
4. 会话有效期为 24 小时，可在侧栏退出登录；到期或 401 后需要重新登录。

### 6. 运行注意事项

- [remote.ts](file:///d:/D/ai/agent/coza-desktop/src/main/agent/remote.ts) 是客户端唯一的对话执行器：只发一次 OpenAI 兼容流式请求，`tools: []`，不在客户端运行 Agent。
- coza-server 的 `app/agent.py` 使用 `bind_tools` 执行默认最多 6 步的工具循环，内置知识库检索与内网 HTTP 工具；单工具超时 15 秒。
- Renderer 只发 IPC；Main 持有网关 JWT、解析 SSE 并推送 `chat:event`，渲染层不接触厂商密钥。
- 客户端本地 ReAct、内置工具、审批桥与本地 RAG 已删除，不存在双 Agent 同时执行的问题。
- 知识库上传链路：桌面端 → 网关 `/api/rag/*` → coza-server，解析、切分、Embedding、向量存储与召回均在服务端完成。
