import type { ProviderInfo } from '@shared/types'
import { iterateSSE, sseFrame, sseStreamFromText } from './sse'
import type { AgentTurn, ChatRequest, Provider, StreamEvent } from './types'

function lastUserText(turns: AgentTurn[]): string {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i]
    if (turn.role === 'user') return turn.content
  }
  return ''
}

function chunkText(text: string, size = 14): string[] {
  const chunks: string[] = []
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size))
  return chunks
}

interface MockReply {
  reasoning: string
  text: string
  toolCall?: { name: string; arguments: Record<string, unknown> }
}

function buildReply(req: ChatRequest): MockReply {
  const last = req.turns[req.turns.length - 1]
  if (last?.role === 'tool') {
    const output = last.results.map((item) => item.content).join('\n\n')
    const preview = output.length > 700 ? `${output.slice(0, 700)}\n…（已截断）` : output
    return {
      reasoning: '工具结果已返回，整理成结论。',
      text: `工具执行完成，结果如下：\n\n\`\`\`\n${preview}\n\`\`\`\n\n这是本地 Mock 供应商的演示回复。切换到真实供应商后，这里会由模型基于工具结果生成分析。`
    }
  }

  const task = lastUserText(req.turns).trim() || '（空任务）'

  if (/(新建|创建|写).{0,6}文件/.test(task)) {
    return {
      reasoning: '用户要求创建文件，调用 write_file，系统会先弹出审批。',
      text: '我来创建一个演示文件，请先审批。',
      toolCall: {
        name: 'write_file',
        arguments: {
          path: 'coast-demo.md',
          content: '# Coast Desktop\n\n这是本地 Mock 供应商写入的演示文件。\n'
        }
      }
    }
  }

  if (/(工作区|目录|文件|文件夹|结构|workspace|tree)/i.test(task)) {
    return {
      reasoning: '用户想了解工作区内容，先调用 list_dir 查看顶层目录，再给出说明。',
      text: '我先看一下当前主工作区的顶层结构。',
      toolCall: { name: 'list_dir', arguments: { path: '.' } }
    }
  }

  return {
    reasoning: '这是离线 Mock 通道，没有真实模型参与，直接说明能力边界与下一步。',
    text: `已收到任务：**${task}**\n\n当前运行在 **本地 Mock 供应商**（未配置任何 API Key），用于验证壳层、流式渲染、工具审批与打包链路。\n\n配置真实 Key 后即可切换到 GLM / DeepSeek / Kimi：\n\n1. 打开左下角「设置」\n2. 填入对应供应商的 API Key（仅保存在主进程 safeStorage）\n3. 回到输入框右下角切换模型，或保持「自动决策」让路由挑选\n\n需要我演示一次工具调用的话，可以输入「看看工作区结构」或「新建一个文件」（后者会弹出审批）。`
  }
}

export function createMockProvider(info: ProviderInfo): Provider {
  return {
    info,
    async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
      const reply = buildReply(req)
      const frames: string[] = [
        sseFrame('message_start', {
          type: 'message_start',
          message: { usage: { input_tokens: 96 } }
        })
      ]

      let index = 0
      if (req.thinking !== 'off' && reply.reasoning) {
        frames.push(
          sseFrame('content_block_start', {
            type: 'content_block_start',
            index,
            content_block: { type: 'thinking', thinking: '' }
          })
        )
        for (const piece of chunkText(reply.reasoning, 10)) {
          frames.push(
            sseFrame('content_block_delta', {
              type: 'content_block_delta',
              index,
              delta: { type: 'thinking_delta', thinking: piece }
            })
          )
        }
        frames.push(sseFrame('content_block_stop', { type: 'content_block_stop', index }))
        index += 1
      }

      frames.push(
        sseFrame('content_block_start', {
          type: 'content_block_start',
          index,
          content_block: { type: 'text', text: '' }
        })
      )
      for (const piece of chunkText(reply.text)) {
        frames.push(
          sseFrame('content_block_delta', {
            type: 'content_block_delta',
            index,
            delta: { type: 'text_delta', text: piece }
          })
        )
      }
      frames.push(sseFrame('content_block_stop', { type: 'content_block_stop', index }))

      if (reply.toolCall) {
        index += 1
        const toolId = `toolu_mock_${Date.now()}`
        frames.push(
          sseFrame('content_block_start', {
            type: 'content_block_start',
            index,
            content_block: {
              type: 'tool_use',
              id: toolId,
              name: reply.toolCall.name,
              input: {}
            }
          }),
          sseFrame('content_block_delta', {
            type: 'content_block_delta',
            index,
            delta: { type: 'input_json_delta', partial_json: JSON.stringify(reply.toolCall.arguments) }
          }),
          sseFrame('content_block_stop', { type: 'content_block_stop', index })
        )
      }

      frames.push(
        sseFrame('message_delta', {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
          usage: { output_tokens: 128 }
        }),
        sseFrame('message_stop', { type: 'message_stop' })
      )

      let toolBlock: { id: string; name: string; args: string } | null = null

      for await (const message of iterateSSE(sseStreamFromText(frames.join(''), 6))) {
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
            toolBlock = { id: block.id ?? `toolu_mock_${Date.now()}`, name: block.name, args: '' }
          }
        } else if (type === 'content_block_delta') {
          const delta = payload.delta ?? {}
          if (delta.type === 'text_delta' && delta.text) yield { type: 'text', text: delta.text }
          if (delta.type === 'thinking_delta' && delta.thinking) {
            yield { type: 'reasoning', text: delta.thinking }
          }
          if (delta.type === 'input_json_delta' && delta.partial_json && toolBlock) {
            toolBlock.args += delta.partial_json
          }
        } else if (type === 'content_block_stop') {
          if (toolBlock) {
            let args: Record<string, unknown> = {}
            try {
              args = toolBlock.args ? (JSON.parse(toolBlock.args) as Record<string, unknown>) : {}
            } catch {
              args = {}
            }
            yield { type: 'tool_call', call: { id: toolBlock.id, name: toolBlock.name, arguments: args } }
            toolBlock = null
          }
        } else if (type === 'message_delta') {
          yield { type: 'usage', output: payload.usage?.output_tokens }
        } else if (type === 'message_start') {
          yield { type: 'usage', input: payload.message?.usage?.input_tokens }
        }
      }
    }
  }
}
