import type { ProviderInfo, ToolCallRequest } from '@shared/types'
import { iterateSSE } from './sse'
import {
  ProviderError,
  readErrorBody,
  type AgentTurn,
  type ChatRequest,
  type Provider,
  type StreamEvent
} from './types'

interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  tool_calls?: Array<{
    id: string
    type: 'function'
    function: { name: string; arguments: string }
  }>
  tool_call_id?: string
}

function toOpenAIMessages(system: string, turns: AgentTurn[]): OpenAIMessage[] {
  const messages: OpenAIMessage[] = [{ role: 'system', content: system }]
  for (const turn of turns) {
    if (turn.role === 'user') {
      messages.push({ role: 'user', content: turn.content })
    } else if (turn.role === 'assistant') {
      const message: OpenAIMessage = { role: 'assistant', content: turn.content || null }
      if (turn.toolCalls.length) {
        message.tool_calls = turn.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) }
        }))
      }
      messages.push(message)
    } else {
      for (const result of turn.results) {
        messages.push({
          role: 'tool',
          tool_call_id: result.id,
          content: result.content || '(空结果)'
        })
      }
    }
  }
  return messages
}

export function createOpenAIProvider(info: ProviderInfo): Provider {
  return {
    info,
    async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
      const body: Record<string, unknown> = {
        model: req.model,
        messages: toOpenAIMessages(req.system, req.turns),
        stream: true,
        max_tokens: req.maxTokens
      }
      if (req.tools.length) {
        body.tools = req.tools.map((tool) => ({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema
          }
        }))
      }
      if (req.thinking === 'high') {
        body.reasoning_effort = 'high'
      } else if (req.thinking === 'medium') {
        body.reasoning_effort = 'medium'
      } else if (req.thinking === 'low') {
        body.reasoning_effort = 'low'
      }

      const res = await fetch(`${req.baseURL.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${req.apiKey}`
        },
        body: JSON.stringify(body),
        signal: req.signal
      })

      if (!res.ok || !res.body) {
        throw new ProviderError(await readErrorBody(res), res.status)
      }

      const pending = new Map<number, { id: string; name: string; args: string }>()

      for await (const message of iterateSSE(res.body)) {
        if (message.data === '[DONE]') break
        let payload: Record<string, any>
        try {
          payload = JSON.parse(message.data)
        } catch {
          continue
        }

        const choice = payload.choices?.[0]
        if (!choice) {
          if (payload.usage) {
            yield {
              type: 'usage',
              input: payload.usage.prompt_tokens,
              output: payload.usage.completion_tokens,
              // FastAPI 在 usage 块里附带耗时，供前端监控面板展示
              timeCost: payload.coast?.timeCost
            }
          }
          continue
        }

        const delta = choice.delta ?? {}
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
          yield { type: 'reasoning', text: delta.reasoning_content }
        }
        if (typeof delta.content === 'string' && delta.content) {
          yield { type: 'text', text: delta.content }
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const part of delta.tool_calls) {
            const index = part.index ?? 0
            const slot = pending.get(index) ?? { id: '', name: '', args: '' }
            if (part.id) slot.id = part.id
            if (part.function?.name) slot.name += part.function.name
            if (part.function?.arguments) slot.args += part.function.arguments
            pending.set(index, slot)
          }
        }

        if (choice.finish_reason === 'tool_calls' || choice.finish_reason === 'stop') {
          const indexes = [...pending.keys()].sort((a, b) => a - b)
          for (const index of indexes) {
            const slot = pending.get(index)
            if (!slot || !slot.name) continue
            let args: Record<string, unknown> = {}
            if (slot.args.trim()) {
              try {
                args = JSON.parse(slot.args) as Record<string, unknown>
              } catch {
                args = {}
              }
            }
            const call: ToolCallRequest = {
              id: slot.id || `call_${Date.now()}_${index}`,
              name: slot.name,
              arguments: args
            }
            yield { type: 'tool_call', call }
          }
          pending.clear()
        }
      }
    }
  }
}
