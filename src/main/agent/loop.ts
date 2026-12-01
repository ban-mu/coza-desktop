import { randomUUID } from 'node:crypto'
import type {
  AgentEvent,
  AppSettings,
  ChatMessage,
  Session,
  ToolCallRequest
} from '@shared/types'
import type { AgentTurn, Provider, ProviderTool } from '../providers/types'
import { PLAN_APPROVED, type AgentTool, type ToolContext } from './tools'

export interface RunParams {
  runId: string
  session: Session
  settings: AppSettings
  provider: Provider
  providerId: string
  model: string
  apiKey: string
  tools: AgentTool[]
  /** 长期记忆（项目背景、偏好），注入 System Prompt */
  memory: string
  /** RAG 召回片段，注入 System Prompt */
  ragContext: string
  emit: (event: AgentEvent) => void
  save: () => void
  abort: AbortController
  requestApproval: (input: {
    tool: string
    title: string
    detail: string
    risk: 'low' | 'medium' | 'high'
    cwd?: string
  }) => Promise<boolean>
}

const MAX_TOKENS = 4096

function buildSystemPrompt(params: RunParams): string {
  const root = params.session.workspaceRoot ?? '(未选择)'
  const toolNames = params.tools.map((tool) => tool.spec.name).join(', ')
  const lines = [
    '你是 Coast Desktop 内置的研发协作智能体，运行在企业内网桌面端。',
    `当前主工作区：${root}`,
    `操作系统：${process.platform}`,
    `可用工具：${toolNames || '(无)'}`,
    '',
    '工作要求：',
    '1. 优先用工具获取事实，不要臆测文件内容；路径必须是工作区内的相对路径。',
    '2. 需要写入文件或执行命令时直接发起工具调用，系统会请求用户审批。',
    '3. 回答使用简体中文，结构清晰，代码块标注语言。',
    '4. 不要泄露 API Key 等敏感信息，也不要尝试访问工作区之外的路径。',
    '5. 任务完成后给出简短结论，不要复述工具的原始输出全文。'
  ]
  if (params.settings.planMode) {
    lines.push(
      '',
      '【Plan 模式已开启】',
      '在调用 write_file / run_command / MCP 等修改类工具之前，必须先调用 propose_plan 提交计划，',
      '等待用户确认。未获确认前不要执行修改类操作；用户拒绝后应停止并询问用户。'
    )
  }
  if (params.memory.trim()) {
    lines.push('', '【长期记忆：用户偏好与项目背景】', params.memory.trim().slice(0, 4000))
  }
  if (params.ragContext.trim()) {
    lines.push(
      '',
      '【本地知识库参考资料（按相似度召回，仅供参考，引用时注明来源）】',
      params.ragContext.trim()
    )
  }
  return lines.join('\n')
}

function buildHistory(messages: ChatMessage[]): AgentTurn[] {
  const turns: AgentTurn[] = []
  for (const message of messages) {
    if (message.role === 'user') {
      turns.push({ role: 'user', content: message.content })
      continue
    }
    const calls = message.toolCalls ?? []
    // 只回放拿到结果的工具调用：中断/防死循环导致未执行的调用若带 tool_use 却没有 tool_result，
    // 下一轮请求会被 OpenAI / Anthropic 判为非法消息序列
    const completed = calls.filter((call) => call.result !== undefined)
    if (!completed.length) {
      turns.push({ role: 'assistant', content: message.content, toolCalls: [] })
      continue
    }
    turns.push({
      role: 'assistant',
      content: message.content,
      toolCalls: completed.map((call) => ({
        id: call.id,
        name: call.name,
        arguments: call.arguments
      }))
    })
    turns.push({
      role: 'tool',
      results: completed.map((call) => ({ id: call.id, name: call.name, content: call.result ?? '' }))
    })
  }
  return turns
}

function titleFrom(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > 24 ? `${clean.slice(0, 24)}…` : clean || '新会话'
}

export async function runAgentTurn(
  params: RunParams,
  userText: string,
  attachment?: { name: string; content: string }
): Promise<void> {
  const { session, runId, emit, save } = params
  const toolSpecs: ProviderTool[] = params.tools.map((tool) => tool.spec)

  const displayText = attachment
    ? `${userText}\n\n[长文本已转存为本地附件：${attachment.name}，共 ${attachment.content.length} 字符，由主进程读取]`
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

  const turns = buildHistory(session.messages)
  // 附件正文只进入本轮 LLM 上下文，不写入会话 JSON，避免超长序列化
  if (attachment) {
    const last = turns[turns.length - 1]
    if (last && last.role === 'user') {
      last.content = `${last.content}\n\n[附件内容]\n${attachment.content}`
    }
  }
  const system = buildSystemPrompt(params)

  let lastToolSignature = ''
  let planApproved = !params.settings.planMode

  for (let step = 0; step < params.settings.maxSteps; step += 1) {
    if (params.abort.signal.aborted) break

    const messageId = randomUUID()
    emit({ type: 'assistant:start', runId, messageId })

    let text = ''
    let reasoning = ''
    const toolCalls: ToolCallRequest[] = []

    try {
      for await (const event of params.provider.stream({
        system,
        turns,
        tools: toolSpecs,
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
        } else if (event.type === 'tool_call') {
          toolCalls.push(event.call)
        }
      }
    } catch (error) {
      const aborted = params.abort.signal.aborted
      const message = aborted ? '已停止生成' : error instanceof Error ? error.message : String(error)
      session.messages.push({
        id: messageId,
        role: 'assistant',
        content: text,
        reasoning: reasoning || undefined,
        createdAt: Date.now(),
        status: aborted ? 'aborted' : 'error',
        error: aborted ? undefined : message,
        model: params.model
      })
      save()
      emit({ type: 'assistant:end', runId, messageId, messages: session.messages })
      if (!aborted) emit({ type: 'run:error', runId, message })
      emit({ type: 'run:done', runId, messages: session.messages })
      return
    }

    if (params.abort.signal.aborted) {
      session.messages.push({
        id: messageId,
        role: 'assistant',
        content: text,
        reasoning: reasoning || undefined,
        createdAt: Date.now(),
        status: 'aborted',
        model: params.model
      })
      save()
      emit({ type: 'assistant:end', runId, messageId, messages: session.messages })
      break
    }

    const assistantMessage: ChatMessage = {
      id: messageId,
      role: 'assistant',
      content: text,
      reasoning: reasoning || undefined,
      toolCalls: toolCalls.length ? toolCalls.map((call) => ({ ...call })) : undefined,
      createdAt: Date.now(),
      status: 'done',
      model: params.model
    }
    session.messages.push(assistantMessage)
    save()
    emit({ type: 'assistant:end', runId, messageId, messages: session.messages })

    if (!toolCalls.length) break

    turns.push({ role: 'assistant', content: text, toolCalls })

    const toolContext: ToolContext = {
      workspaceRoot: session.workspaceRoot,
      runId,
      signal: params.abort.signal,
      requestApproval: (input) => params.requestApproval(input)
    }

    let stoppedByRepeat = false
    for (const call of toolCalls) {
      if (params.abort.signal.aborted) break

      // 防死循环：连续两次调用同名工具且参数完全一致，直接中断本轮
      const signature = `${call.name}|${JSON.stringify(call.arguments ?? {})}`
      if (signature === lastToolSignature) {
        stoppedByRepeat = true
        break
      }
      lastToolSignature = signature

      const tool = params.tools.find((item) => item.spec.name === call.name)
      emit({
        type: 'tool:start',
        runId,
        tool: call.name,
        title: tool ? tool.spec.description : `未知工具 ${call.name}`
      })
      const startedAt = Date.now()
      let ok = true
      let result: string
      try {
        if (!tool) throw new Error(`模型请求了不存在的工具：${call.name}`)
        if (params.settings.planMode && !planApproved && tool.requiresApproval) {
          ok = false
          result = 'Plan 模式：请先调用 propose_plan 提交计划并获得用户确认，再执行修改类操作。'
        } else {
          result = await tool.run(call.arguments ?? {}, toolContext)
        }
      } catch (error) {
        ok = false
        result = `执行失败：${error instanceof Error ? error.message : String(error)}`
      }
      if (ok && call.name === 'propose_plan' && result === PLAN_APPROVED) planApproved = true
      const record = assistantMessage.toolCalls?.find((item) => item.id === call.id)
      if (record) {
        record.ok = ok
        record.result = result
        record.durationMs = Date.now() - startedAt
      }
      save()
      emit({ type: 'tool:end', runId, tool: call.name, ok, messages: session.messages })
    }

    if (stoppedByRepeat) {
      emit({
        type: 'run:error',
        runId,
        message: '检测到连续两次相同工具且参数完全一致，已中断本轮执行（防死循环保护）。'
      })
      break
    }

    const results = toolCalls.map((call) => {
      const record = assistantMessage.toolCalls?.find((item) => item.id === call.id)
      return { id: call.id, name: call.name, content: record?.result ?? '(未执行)' }
    })
    turns.push({ role: 'tool', results })
  }

  save()
  emit({ type: 'run:done', runId, messages: session.messages })
}
