/**
 * IPC 通道名称常量
 *
 * 作用：集中定义所有 渲染进程 <-> 主进程 通信的通道名，
 *      避免在 preload / main 两侧手写字符串导致拼写不一致。
 *
 * 使用方式：
 *   - 主进程：ipcMain.handle(IPC.chatSend, handler)
 *   - preload：ipcRenderer.invoke(IPC.chatSend, ...)
 *   - 常量名用大驼峰，值用 `领域:动作` 格式，便于按域分组。
 *
 * 通信模式（两种）：
 *   1. 请求-响应：invoke / handle（一次性，有返回值）
 *   2. 事件推送：send / on（单向流式，如模型增量 token、审批请求）
 */
export const IPC = {
  /* ===== 窗口控制 ===== */
  windowMinimize: 'window:minimize',        // 最小化窗口
  windowToggleMaximize: 'window:toggle-maximize', // 切换最大化/还原
  windowClose: 'window:close',              // 关闭窗口
  windowState: 'window:state',              // 查询窗口状态（是否最大化）

  /* ===== 应用信息 ===== */
  appInfo: 'app:info',                      // 版本号、Electron/Node 版本、userData 路径

  /* ===== 全局设置 ===== */
  settingsGet: 'settings:get',              // 读取 settings.json
  settingsSave: 'settings:save',           // 合并写入 settings.json

  /* ===== 密钥（API Key） ===== */
  secretSet: 'secret:set',                  // 用 safeStorage 加密存储 API Key
  secretState: 'secret:state',              // 查询每个供应商是否已配 Key（不返回 Key 本身）

  /* ===== 模型供应商 ===== */
  providersList: 'providers:list',          // 列出可用供应商及其模型
  gatewayLogin: 'gateway:login',            // 企业网关账号密码登录，换回 Token

  /* ===== 工作区 ===== */
  workspacePick: 'workspace:pick',          // 弹出系统目录选择框
  workspaceRecent: 'workspace:recent',      // 最近打开的工作区列表
  workspaceTree: 'workspace:tree',          // 按相对路径列出目录（文件树惰性加载）

  /* ===== 会话 ===== */
  sessionsList: 'sessions:list',            // 会话列表（侧栏用）
  sessionCreate: 'session:create',          // 新建会话
  sessionGet: 'session:get',                // 读取单个会话完整内容
  sessionDelete: 'session:delete',          // 删除会话
  sessionRename: 'session:rename',          // 重命名会话

  /* ===== 对话 / Agent 运行 ===== */
  chatSend: 'chat:send',                    // 发起一次对话（触发 Agent 循环）
  chatAbort: 'chat:abort',                  // 中断当前生成
  chatStash: 'chat:stash',                  // 长文本转存为本地临时附件，只回传路径
  chatEvent: 'chat:event',                  // 【事件推送】流式输出、工具调用、运行状态

  /* ===== 工具审批 ===== */
  approvalRequest: 'approval:request',      // 【事件推送】主进程请求用户审批工具调用
  approvalRespond: 'approval:respond',      // 用户回传审批结果（允许/拒绝）

  /* ===== MCP 服务 ===== */
  mcpStatus: 'mcp:status',                  // MCP 服务运行状态
  mcpReload: 'mcp:reload',                  // 重新加载 mcp.json 并重启所有 MCP Server
  mcpCall: 'mcp:call',                      // 直接调用 MCP 工具（预留，当前由 Agent 内部调用）

  /* ===== 本地知识库（RAG） ===== */
  ragList: 'rag:list',                      // 知识库文档列表
  ragImport: 'rag:import',                  // 选择本地文档，切分 + 向量化入库
  ragRemove: 'rag:remove',                  // 删除单个文档
  ragClear: 'rag:clear',                    // 清空知识库

  /* ===== 长期记忆 ===== */
  memoryGet: 'memory:get',                  // 读取长期记忆文本
  memorySave: 'memory:save'                 // 保存长期记忆文本
} as const

/** 默认模型 ID（本地 Mock 供应商使用） */
export const DEFAULT_MODEL_ID = 'mock-coast-1'
