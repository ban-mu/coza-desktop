/**
 * 远端 Agent 执行器 —— 客户端唯一的对话路径。
 *
 * Agent 循环、工具调用、知识库召回全部交给 coza-server（FastAPI + LangChain，
 * 见 coza-server/app/agent.py），客户端只负责：
 *   1. 整理会话历史（含超长历史的摘要压缩，复用 ./context.ts）；
 *   2. 发起**一次** OpenAI 兼容的流式请求；
 *   3. 把流式增量转发给渲染层，并落盘会话。
 *
 * 为什么客户端不下发 tools：
 *   服务端 agent.py 已经 bind_tools 了自己的工具集（知识库检索 / 内网 HTTP），
 *   多步调用在服务端闭环完成，最终只回流文本与 usage。
 */
import { randomUUID } from 'node:crypto'
import type { AgentEvent, AppSettings, ChatMessage, Session } from '@shared/types'
import type { AgentTurn, Provider } from '../providers/types'
import { ProviderError } from '../providers/types'
import { prepareContext } from './context'

/** 远端 Agent 单轮参数：客户端只负责组织历史、发一次请求与落盘 */
export interface RunParams {
  runId: string
  session: Session
  settings: AppSettings
  provider: Provider
  providerId: string
  model: string
  apiKey: string
  /** 长期记忆（项目背景、偏好），注入 System Prompt */
  memory: string
  emit: (event: AgentEvent) => void
  save: () => void
  abort: AbortController
  /** 网关明确返回 401 时清理主进程会话并通知渲染层 */
  onUnauthorized?: () => void
}

const MAX_TOKENS = 4096

function titleFrom(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > 24 ? `${clean.slice(0, 24)}…` : clean || '新会话'
}

/**
 * 历史净化：远端模式下只回放 user / assistant 文本。
 * 旧的 tool 轮次与 toolCalls 是本地内核时代的产物，服务端不识别，直接剔除，
 * 避免上游因 tool_call_id 对不上而报 400。
 */
function toRemoteTurns(turns: AgentTurn[]): AgentTurn[] {
  const result: AgentTurn[] = []
  for (const turn of turns) {
    if (turn.role === 'user') result.push(turn)
    else if (turn.role === 'assistant') {
      result.push({ role: 'assistant', content: turn.content, toolCalls: [] })
    }
    // turn.role === 'tool'：服务端工具结果由服务端自己维护，这里跳过
  }
  return result
}

/** 客户端只补充"用户偏好 / 项目背景"，角色与工具说明由服务端 SYSTEM_PROMPT 负责 */
function buildRemoteSystem(params: RunParams, summary: string): string {
  const lines = [
    '你是 Coast Desktop 桌面客户端的 AI 助手，Agent 循环与工具由 coza-server 后台提供。',
    `当前主工作区：${params.session.workspaceRoot ?? '(未选择)'}`,
    '回答使用简体中文，结构清晰，代码块标注语言；不要泄露任何密钥。'
  ]
  if (params.memory.trim()) {
    lines.push('', '【长期记忆：用户偏好与项目背景】', params.memory.trim().slice(0, 4000))
  }
  if (summary.trim()) {
    lines.push('', '【更早对话的压缩摘要】', summary.trim())
  }
  return lines.join('\n')
}

export async function runRemoteAgentTurn(
  params: RunParams,
  userText: string,
  attachment?: { name: string; content: string }
): Promise<void> {
  const { session, runId, emit, save } = params

  // 1. 记录用户消息（与本地内核保持一致的会话结构）
  const displayText = attachment
    ? `${userText}\n\n[长文本已转存为本地附件：${attachment.name}，共 ${attachment.content.length} 字符]`
    : userText
  const userMessage: ChatMessage = {
    id: randomUUID(),
    role: 'user',
    content: displayText,
    createdAt: Date.now(),
    status: 'done'
  }
  session.messages.push(userMessage)
  if (session.title === '新会话') {
    session.title = titleFrom(userText)
    emit({ type: 'session:title', runId, sessionId: session.id, title: session.title })
  }
  save()

  // 2. 装配历史（必要时自动摘要），附件正文只进本轮请求，不写会话文件
  const { turns, summary } = await prepareContext(session.messages, session.id)
  const history = toRemoteTurns(turns)
  if (attachment) {
    const last = history[history.length - 1]
    if (last && last.role === 'user') {
      last.content = `${last.content}\n\n[附件内容]\n${attachment.content}`
    }
  }

  // 3. 单次流式请求：Agent 多步循环在 coza-server 内完成
  const messageId = randomUUID()
  const startedAt = Date.now()
  let text = ''
  let reasoning = ''
  let usageInput = 0
  let usageOutput = 0
  let usageTimeCost = 0
  emit({ type: 'assistant:start', runId, messageId })

  const finish = (status: ChatMessage['status'], error?: string): void => {
    session.messages.push({
      id: messageId,
      role: 'assistant',
      content: text,
      reasoning: reasoning || undefined,
      createdAt: Date.now(),
      status,
      error,
      model: params.model
    })
    save()
    emit({ type: 'assistant:end', runId, messageId, messages: session.messages })
    emit({ type: 'run:done', runId, messages: session.messages })
  }

  try {
    for await (const event of params.provider.stream({
      system: buildRemoteSystem(params, summary),
      turns: history,
      tools: [], // 关键：工具由服务端绑定，客户端不再下发本地工具
      model: params.model,
      maxTokens: MAX_TOKENS,
      thinking: params.settings.thinking,
      baseURL: params.provider.info.baseURL,
      apiKey: params.apiKey,
      signal: params.abort.signal
    })) {
      if (event.type === 'text') {
        text += event.text
        emit({ type: 'assistant:delta', runId, messageId, text: event.text })
      } else if (event.type === 'reasoning') {
        reasoning += event.text
        emit({ type: 'assistant:reasoning', runId, messageId, text: event.text })
      } else if (event.type === 'usage') {
        if (typeof event.input === 'number') usageInput += event.input
        if (typeof event.output === 'number') usageOutput += event.output
        if (typeof event.timeCost === 'number') usageTimeCost += event.timeCost
      }
      // event.type === 'tool_call'：远端模式不应出现；若出现说明服务端把工具透传了出来，
      // 客户端不执行，直接忽略（需要本地工具时请恢复 ipc.ts 中的本地内核调用）。
    }
  } catch (error) {
    const aborted = params.abort.signal.aborted
    const message = aborted ? '已停止生成' : error instanceof Error ? error.message : String(error)
    finish(aborted ? 'aborted' : 'error', aborted ? undefined : message)
    if (!aborted) emit({ type: 'run:error', runId, message })
    if (!aborted && error instanceof ProviderError && error.status === 401) {
      params.onUnauthorized?.()
    }
    return
  }

  if (usageInput || usageOutput) {
    const timeCost = usageTimeCost || (Date.now() - startedAt) / 1000
    emit({
      type: 'run:metrics',
      runId,
      inputTokens: usageInput,
      outputTokens: usageOutput,
      tokens: usageInput + usageOutput,
      timeCost: Math.round(timeCost * 100) / 100
    })
  }

  finish(params.abort.signal.aborted ? 'aborted' : 'done')
}
