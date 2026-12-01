import { spawn } from 'node:child_process'
import type { AgentEvent, ChatMessage, Session } from '@shared/types'

export interface CliRunParams {
  runId: string
  session: Session
  cliPath: string
  workspaceRoot: string | null
  emit: (event: AgentEvent) => void
  save: () => void
  abort: AbortController
}

function collectText(node: unknown): string {
  if (!node || typeof node !== 'object') return ''
  const record = node as Record<string, unknown>
  if (typeof record.text === 'string') return record.text
  if (Array.isArray(record.content)) return record.content.map(collectText).join('')
  if (record.message) return collectText(record.message)
  return ''
}

/**
 * Claude Code CLI 内核适配器：把 CLI 的 stream-json 输出转换成统一的 UI 事件。
 * 与内置 ReAct 循环二选一，由设置里的 agentKernel 决定。
 */
export async function runClaudeCliTurn(params: CliRunParams, userText: string): Promise<void> {
  const { session, runId, emit, save } = params
  const userMessage: ChatMessage = {
    id: `msg_${Date.now()}`,
    role: 'user',
    content: userText,
    createdAt: Date.now(),
    status: 'done'
  }
  session.messages.push(userMessage)
  save()

  const messageId = `msg_${Date.now()}_a`
  emit({ type: 'assistant:start', runId, messageId })

  let content = ''
  let failure = ''

  await new Promise<void>((resolvePromise) => {
    const child = spawn(
      params.cliPath || 'claude',
      ['-p', userText, '--output-format', 'stream-json', '--verbose'],
      { cwd: params.workspaceRoot ?? process.cwd(), windowsHide: true, shell: true }
    )

    let buffer = ''
    const consume = (line: string): void => {
      const trimmed = line.trim()
      if (!trimmed) return
      let payload: Record<string, any>
      try {
        payload = JSON.parse(trimmed)
      } catch {
        const delta = `${trimmed}\n`
        content += delta
        emit({ type: 'assistant:delta', runId, messageId, text: delta })
        return
      }
      const text = collectText(payload)
      if (text && (payload.type === 'assistant' || payload.type === 'text')) {
        content += text
        emit({ type: 'assistant:delta', runId, messageId, text })
      }
      if (payload.type === 'result' && typeof payload.result === 'string' && !content) {
        content = payload.result
        emit({ type: 'assistant:delta', runId, messageId, text: content })
      }
    }

    child.stdout.setEncoding('utf-8')
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        consume(buffer.slice(0, index))
        buffer = buffer.slice(index + 1)
        index = buffer.indexOf('\n')
      }
    })
    child.stderr.setEncoding('utf-8')
    child.stderr.on('data', (chunk: string) => {
      failure += chunk
    })

    params.abort.signal.addEventListener('abort', () => child.kill(), { once: true })

    child.on('error', (error) => {
      failure = error.message.includes('ENOENT')
        ? `未找到 CLI：${params.cliPath}。请在设置中填写 Claude Code CLI 的可执行路径，或切回内置内核。`
        : error.message
      resolvePromise()
    })
    child.on('close', () => resolvePromise())
  })

  if (!content && failure) {
    emit({ type: 'run:error', runId, message: failure.trim().slice(0, 800) })
    session.messages.push({
      id: messageId,
      role: 'assistant',
      content: '',
      createdAt: Date.now(),
      status: 'error',
      error: failure.trim().slice(0, 800)
    })
    save()
    emit({ type: 'run:done', runId, messages: session.messages })
    return
  }

  session.messages.push({
    id: messageId,
    role: 'assistant',
    content: content.trim(),
    createdAt: Date.now(),
    status: params.abort.signal.aborted ? 'aborted' : 'done'
  })
  save()
  emit({ type: 'assistant:end', runId, messageId, messages: session.messages })
  emit({ type: 'run:done', runId, messages: session.messages })
}
