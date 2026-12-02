export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high'
export type MessageStatus = 'streaming' | 'done' | 'error' | 'aborted'

export interface ToolCallRequest {
  id: string
  name: string
  arguments: Record<string, unknown>
}

export interface ToolCallRecord extends ToolCallRequest {
  ok?: boolean
  result?: string
  durationMs?: number
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  reasoning?: string
  toolCalls?: ToolCallRecord[]
  createdAt: number
  status?: MessageStatus
  error?: string
  model?: string
}

export interface Session {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  workspaceRoot: string | null
  providerId: string
  model: string
  messages: ChatMessage[]
}

export interface SessionMeta {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messageCount: number
}

export interface GatewayUser {
  id?: number
  username: string
  displayName: string
  role: string
  tokenQuota: number
  tokensUsed: number
}

/** 渲染层只拿用户与到期时间，永远不拿网关 JWT */
export interface AuthSession {
  user: GatewayUser
  expiresAt: number | null
}

export interface ProviderInfo {
  id: string
  label: string
  protocol: 'openai'
  models: string[]
  needsKey: boolean
  baseURL: string
}

export interface AppSettings {
  providerId: string
  model: string
  thinking: ThinkingLevel
  workspaceRoot: string | null
  /** 单轮 Agent 全局超时（毫秒），超时强制中断 */
  runTimeoutMs: number
}

export type AgentEvent =
  | { type: 'run:start'; runId: string; sessionId: string; providerId: string; model: string }
  | { type: 'assistant:start'; runId: string; messageId: string }
  | { type: 'assistant:delta'; runId: string; messageId: string; text: string }
  | { type: 'assistant:reasoning'; runId: string; messageId: string; text: string }
  | { type: 'assistant:end'; runId: string; messageId: string; messages: ChatMessage[] }
  | {
      type: 'run:metrics'
      runId: string
      inputTokens?: number
      outputTokens?: number
      tokens?: number
      timeCost?: number
    }
  | { type: 'tool:start'; runId: string; tool: string; title: string }
  | { type: 'tool:end'; runId: string; tool: string; ok: boolean; messages: ChatMessage[] }
  | { type: 'session:title'; runId: string; sessionId: string; title: string }
  | { type: 'run:error'; runId: string; message: string }
  | { type: 'run:done'; runId: string; messages: ChatMessage[] }

export interface SendPayload {
  sessionId: string
  text: string
  /** 长文本转存后的本地临时文件路径，由主进程读取，不随 IPC 传正文 */
  attachmentPath?: string
}

export interface WorkspaceInfo {
  root: string
  name: string
}

/** 工作区文件树节点（惰性加载，children 不在 node 上） */
export interface FileNode {
  name: string
  /** 相对工作区根目录的路径 */
  path: string
  type: 'dir' | 'file'
  size?: number
}

/** 知识库文档元信息 */
export interface RagDocMeta {
  id: string
  name: string
  source: string
  chunks: number
  chars: number
  addedAt: number
}

export interface McpServerConfig {
  command: string
  args?: string[]
  env?: Record<string, string>
  enabled?: boolean
}

export interface McpConfig {
  servers: Record<string, McpServerConfig>
}

export interface McpToolInfo {
  server: string
  name: string
  description: string
}

export interface McpStatus {
  server: string
  state: 'idle' | 'connecting' | 'ready' | 'error'
  message?: string
  tools: McpToolInfo[]
}

export interface AgentTurnResult {
  text: string
  reasoning: string
  toolCalls: ToolCallRequest[]
  usage?: { input?: number; output?: number }
}
