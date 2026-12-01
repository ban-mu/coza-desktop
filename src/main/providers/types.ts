import type { ProviderInfo, ThinkingLevel, ToolCallRequest } from '@shared/types'

export interface ProviderTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface ToolResultPayload {
  id: string
  name: string
  content: string
}

export type AgentTurn =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls: ToolCallRequest[] }
  | { role: 'tool'; results: ToolResultPayload[] }

export interface ChatRequest {
  system: string
  turns: AgentTurn[]
  tools: ProviderTool[]
  model: string
  maxTokens: number
  thinking: ThinkingLevel
  baseURL: string
  apiKey: string
  signal: AbortSignal
}

export type StreamEvent =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool_call'; call: ToolCallRequest }
  | { type: 'usage'; input?: number; output?: number; timeCost?: number }

export interface Provider {
  info: ProviderInfo
  stream(req: ChatRequest): AsyncGenerator<StreamEvent>
}

export class ProviderError extends Error {
  status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'ProviderError'
    this.status = status
  }
}

export async function readErrorBody(res: Response): Promise<string> {
  let text = ''
  try {
    text = await res.text()
  } catch {
    return `HTTP ${res.status}`
  }
  if (text.length > 500) text = `${text.slice(0, 500)}…`
  return `HTTP ${res.status} ${text}`
}
