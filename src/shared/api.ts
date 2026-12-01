import type {
  AgentEvent,
  AppSettings,
  ApprovalRequest,
  FileNode,
  McpStatus,
  ProviderInfo,
  RagDocMeta,
  Session,
  SessionMeta
} from './types'

/**
 * 主进程通过 app:getVersion / app:getPath 等返回的应用信息。
 */
export interface AppInfo {
  version: string          // 应用版本号（来自 package.json）
  electron: string         // Electron 版本
  node: string             // 内置 Node 版本
  userData: string         // 用户数据目录（%AppData%\coast-desktop）
}

/**
 * 最近工作区条目。
 */
export interface RecentWorkspaceInfo {
  root: string      // 工作区绝对路径
  name: string      // 目录名（用于显示）
  openedAt: number  // 最后打开时间戳
}

/**
 * `window.coast` 的完整接口契约。
 *
 * 这是渲染进程（React）访问系统能力的**唯一入口**，
 * 由 preload 脚本通过 contextBridge 暴露。
 *
 * 设计原则：
 *   - 渲染进程永远不直接接触 Node API（fs / child_process 等）。
 *   - 所有方法返回 Promise（IPC invoke 天然异步）。
 *   - 订阅类方法（onEvent / onRequest）返回 unsubscribe 函数，
 *     需在组件卸载时调用，避免内存泄漏。
 *   - 按功能域分组命名，和 shared/ipc.ts 的通道常量一一对应。
 */
export interface CoastApi {
  /** 窗口控制（对应无边框窗口的最小化/最大化/关闭按钮） */
  window: {
    minimize(): Promise<void>
    toggleMaximize(): Promise<boolean> // 返回最大化后的状态
    close(): Promise<void>
    state(): Promise<{ maximized: boolean }>
  }

  /** 应用元信息 */
  app: {
    info(): Promise<AppInfo>
  }

  /**
   * 全局设置（持久化在 userData/settings.json）。
   * save 走合并策略：只更新传入的字段，保留其余字段。
   */
  settings: {
    get(): Promise<AppSettings>
    save(patch: Partial<AppSettings>): Promise<AppSettings>
  }

  /**
   * API Key 管理。
   * Key 用 Electron safeStorage 加密，渲染进程拿不到明文，
   * state 只返回"是否已配置"的布尔值。
   */
  secrets: {
    set(providerId: string, apiKey: string): Promise<boolean>
    state(): Promise<Record<string, boolean>>
  }

  /** 模型供应商目录（含每个供应商支持的模型列表、是否需要 Key） */
  providers: {
    list(): Promise<ProviderInfo[]>
  }

  /**
   * 企业网关 / AI 服务登录。
   * Token 由主进程直接写入 safeStorage，渲染层只拿到用户信息（文档一 M3：Token 隔离）。
   */
  gateway: {
    login(payload: {
      /** 登录成功后 Token 归属的供应商，如 coast / gateway */
      providerId: string
      baseURL: string
      username: string
      password: string
    }): Promise<{
      user: {
        username: string
        displayName: string
        role: string
        tokenQuota: number
        tokensUsed: number
      }
    }>
  }

  /** 工作区（主进程弹系统目录选择框，渲染进程无法直接访问文件系统） */
  workspace: {
    pick(): Promise<{ root: string; name: string } | null> // null 表示用户取消
    recent(): Promise<RecentWorkspaceInfo[]>
    /** 列出某目录的直接子项（相对路径，'' 表示根目录），供文件树惰性展开 */
    tree(relPath: string): Promise<FileNode[]>
  }

  /** 会话 CRUD */
  sessions: {
    list(): Promise<SessionMeta[]>
    create(): Promise<Session>
    get(id: string): Promise<Session | null>
    remove(id: string): Promise<SessionMeta[]> // 返回删除后的列表
    rename(id: string, title: string): Promise<Session | null>
  }

  /**
   * 对话核心。
   * - send 发起一次对话，主进程异步执行 Agent 循环。
   * - 增量输出（token / 工具调用 / 状态）通过 onEvent 推送。
   */
  chat: {
    /** attachmentPath：长文本已转存到本地临时文件时只传路径，正文由主进程读取 */
    send(
      sessionId: string,
      text: string,
      attachmentPath?: string
    ): Promise<{ ok: boolean; runId?: string; error?: string }>
    abort(): Promise<boolean>
    /** 把超长文本转存为本地临时附件，返回路径与字符数 */
    stash(text: string): Promise<{ path: string; chars: number }>
    /** 订阅 Agent 事件流，返回取消订阅函数 */
    onEvent(listener: (event: AgentEvent) => void): () => void
  }

  /**
   * 工具审批。
   * 主进程在执行危险工具（写文件/执行命令）前，通过 onRequest 推送审批请求，
   * 渲染进程弹窗后用 respond 回传结果，主进程再继续或中止。
   */
  approval: {
    respond(id: string, approved: boolean): Promise<void>
    /** 订阅审批请求，返回取消订阅函数 */
    onRequest(listener: (request: ApprovalRequest) => void): () => void
  }

  /** MCP 服务状态与重载 */
  mcp: {
    status(): Promise<McpStatus[]>
    reload(): Promise<McpStatus[]>
  }

  /** 本地知识库（轻量 RAG：文本切分 + 千问 Embedding + 本地向量检索） */
  rag: {
    list(): Promise<RagDocMeta[]>
    /** 弹系统文件选择框，导入文本类文档并向量化 */
    import(): Promise<{ ok: boolean; message: string; docs: RagDocMeta[] }>
    remove(id: string): Promise<RagDocMeta[]>
    clear(): Promise<RagDocMeta[]>
  }

  /** 长期记忆（用户偏好 / 项目背景），每次对话注入 System Prompt */
  memory: {
    get(): Promise<string>
    save(text: string): Promise<boolean>
  }
}
