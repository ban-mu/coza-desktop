import type { ThinkingLevel, ToolCallRequest } from '@shared/types'
import { iterateSSE } from './sse'
import {
  ProviderError,
  readErrorBody,
  type AgentTurn,
  type ChatRequest,
  type Provider,
  type StreamEvent
} from './types'
import type { ProviderInfo } from '@shared/types'

const THINKING_BUDGET: Record<Exclude<ThinkingLevel, 'off'>, number> = {
  low: 1024,
  medium: 4096,
  high: 8192
}

function toAnthropicMessages(turns: AgentTurn[]): Array<Record<string, unknown>> {
  return turns.map((turn) => {
    if (turn.role === 'user') {
      return { role: 'user', content: [{ type: 'text', text: turn.content }] }
    }
    if (turn.role === 'assistant') {
      const content: Array<Record<string, unknown>> = []
      if (turn.content.trim()) content.push({ type: 'text', text: turn.content })
      for (const call of turn.toolCalls) {
        content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.arguments })
      }
      if (!content.length) content.push({ type: 'text', text: '(无输出)' })
      return { role: 'assistant', content }
    }
    return {
      role: 'user',
      content: turn.results.map((result) => ({
        type: 'tool_result',
        tool_use_id: result.id,
        content: result.content || '(空结果)'
      }))
    }
  })
}

export function createAnthropicProvider(info: ProviderInfo): Provider {
  return {
    info,
    async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
      const budget = req.thinking === 'off' ? 0 : THINKING_BUDGET[req.thinking]
      const body: Record<string, unknown> = {
        model: req.model,
        max_tokens: budget ? Math.max(req.maxTokens, budget + 1024) : req.maxTokens,
        system: req.system,
        messages: toAnthropicMessages(req.turns),
        stream: true
      }
      if (req.tools.length) {
        body.tools = req.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.inputSchema
        }))
      }
      if (budget) {
        body.thinking = { type: 'enabled', budget_tokens: budget }
        body.temperature = 1
      }

      const res = await fetch(`${req.baseURL.replace(/\/+$/, '')}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': req.apiKey,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify(body),
        signal: req.signal
      })

      if (!res.ok || !res.body) {
        throw new ProviderError(await readErrorBody(res), res.status)
      }

      const pending = new Map<number, { id: string; name: string; json: string }>()

      for await (const message of iterateSSE(res.body)) {
        let payload: Record<string, any>
        try {
          payload = JSON.parse(message.data)
        } catch {
          continue
        }
        const type = payload.type ?? message.event

        if (type === 'content_block_start') {
          const block = payload.content_block ?? {}
          if (block.type === 'tool_use') {
            pending.set(payload.index ?? 0, {
              id: block.id ?? `tool_${Date.now()}`,
              name: block.name ?? '',
              json: ''
            })
          } else if (block.type === 'text' && block.text) {
            yield { type: 'text', text: block.text }
          } else if (block.type === 'thinking' && block.thinking) {
            yield { type: 'reasoning', text: block.thinking }
          }
        } else if (type === 'content_block_delta') {
          const delta = payload.delta ?? {}
          if (delta.type === 'text_delta' && delta.text) {
            yield { type: 'text', text: delta.text }
          } else if (delta.type === 'thinking_delta' && delta.thinking) {
            yield { type: 'reasoning', text: delta.thinking }
          } else if (delta.type === 'input_json_delta' && delta.partial_json) {
            const slot = pending.get(payload.index ?? 0)
            if (slot) slot.json += delta.partial_json
          }
        } else if (type === 'content_block_stop') {
          const index = payload.index ?? 0
          const slot = pending.get(index)
          if (slot) {
            let args: Record<string, unknown> = {}
            if (slot.json.trim()) {
              try {
                args = JSON.parse(slot.json) as Record<string, unknown>
              } catch {
                args = {}
              }
            }
            const call: ToolCallRequest = { id: slot.id, name: slot.name, arguments: args }
            pending.delete(index)
            yield { type: 'tool_call', call }
          }
        } else if (type === 'message_delta') {
          const usage = payload.usage ?? {}
          if (usage.output_tokens != null || payload.usage) {
            yield { type: 'usage', output: usage.output_tokens }
          }
        } else if (type === 'message_start') {
          const usage = payload.message?.usage ?? {}
          if (usage.input_tokens != null) yield { type: 'usage', input: usage.input_tokens }
        } else if (type === 'error') {
          throw new ProviderError(payload.error?.message ?? '供应商返回错误')
        }
      }
    }
  }
}
