/**
 * 上下文装配（LangChain 版记忆管理）
 *
 * 解决两个问题：
 *   1. 会话历史无限增长 → 超过阈值后把较早对话交给 LLM 压缩成摘要；
 *   2. 压缩后仍保留最近若干轮原文，兼顾"摘要 + 滑动窗口"。
 *
 * 摘要本身用 LangChain 的 ChatOpenAI 调用（优先走企业网关，其次千问 / DeepSeek）。
 * 摘要在内存中按会话缓存，增量压缩，避免每轮重复总结。
 */
import { ChatOpenAI } from '@langchain/openai'
import type { ChatMessage } from '@shared/types'
import type { AgentTurn } from '../providers/types'
import { providerCatalog } from '../providers'
import { getApiKey, hasApiKey } from '../secrets'
import { getSettings } from '../store'

/** 历史超过这个字符数才触发压缩 */
const SUMMARY_TRIGGER_CHARS = 12_000
/** 压缩后保留的最近轮次（原文） */
const KEEP_RECENT_TURNS = 6
/** 摘要最大长度 */
const SUMMARY_MAX_CHARS = 1_500

const summaryCache = new Map<string, { summary: string; covered: number }>()

/** 会话消息 → 供应商无关的轮次结构（只回放已拿到结果的工具调用） */
export function buildTurns(messages: ChatMessage[]): AgentTurn[] {
  const turns: AgentTurn[] = []
  for (const message of messages) {
    if (message.role === 'user') {
      turns.push({ role: 'user', content: message.content })
      continue
    }
    const calls = message.toolCalls ?? []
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
      results: completed.map((call) => ({
        id: call.id,
        name: call.name,
        content: call.result ?? ''
      }))
    })
  }
  return turns
}

function turnsToText(turns: AgentTurn[]): string {
  return turns
    .map((turn) => {
      if (turn.role === 'user') return `用户：${turn.content}`
      if (turn.role === 'assistant') {
        const tools = turn.toolCalls.map((call) => `[调用 ${call.name}]`).join('')
        return `助手：${turn.content}${tools}`
      }
      return `工具结果：${turn.results.map((item) => `${item.name}=${item.content.slice(0, 300)}`).join('；')}`
    })
    .join('\n')
}

/** 选一个便宜的已配置模型做摘要 */
function pickSummaryModel(): { baseURL: string; apiKey: string; model: string } | null {
  const settings = getSettings()
  const catalog = providerCatalog(settings)
  for (const id of ['gateway', 'qwen', 'deepseek']) {
    const info = catalog.find((item) => item.id === id)
    if (!info || !hasApiKey(id)) continue
    const apiKey = getApiKey(id)
    if (!apiKey) continue
    return { baseURL: info.baseURL, apiKey, model: info.models[0] }
  }
  return null
}

async function summarize(text: string): Promise<string | null> {
  const target = pickSummaryModel()
  if (!target) return null
  try {
    const model = new ChatOpenAI({
      model: target.model,
      apiKey: target.apiKey,
      temperature: 0,
      maxTokens: 600,
      configuration: { baseURL: target.baseURL.replace(/\/+$/, '') }
    })
    const result = await model.invoke([
      {
        role: 'system',
        content:
          '你是对话压缩器。把给定的历史对话压缩成要点，必须保留：用户目标、已确认的决定、涉及的文件路径、未完成事项。不要编造，不要输出寒暄，300 字以内。'
      },
      { role: 'user', content: text.slice(0, 24_000) }
    ])
    const content =
      typeof result.content === 'string'
        ? result.content
        : result.content.map((part) => ('text' in part ? part.text : '')).join('')
    return content.trim().slice(0, SUMMARY_MAX_CHARS) || null
  } catch {
    // 摘要失败不阻断对话，退化为纯滑动窗口
    return null
  }
}

/**
 * 装配本轮上下文：返回要回放的轮次 + 历史摘要（注入 System Prompt）。
 */
export async function prepareContext(
  messages: ChatMessage[],
  sessionId: string
): Promise<{ turns: AgentTurn[]; summary: string }> {
  const turns = buildTurns(messages)
  const totalChars = turns.reduce((sum, turn) => {
    if (turn.role === 'tool') return sum + turn.results.reduce((n, r) => n + r.content.length, 0)
    return sum + turn.content.length
  }, 0)

  if (totalChars <= SUMMARY_TRIGGER_CHARS) {
    return { turns, summary: '' }
  }

  const recent = turns.slice(-KEEP_RECENT_TURNS)
  const older = turns.slice(0, -KEEP_RECENT_TURNS)
  const cached = summaryCache.get(sessionId)
  const alreadyCovered = cached ? Math.min(cached.covered, older.length) : 0

  if (older.length <= alreadyCovered && cached) {
    return { turns: recent, summary: cached.summary }
  }

  const pending = older.slice(alreadyCovered)
  const prompt = [
    cached?.summary ? `【已有摘要】\n${cached.summary}` : '',
    `【待压缩对话】\n${turnsToText(pending)}`
  ]
    .filter(Boolean)
    .join('\n\n')

  const summary = (await summarize(prompt)) ?? cached?.summary ?? ''
  if (summary) {
    summaryCache.set(sessionId, { summary, covered: older.length })
  }
  return { turns: recent, summary }
}

/** 会话删除时清理缓存 */
export function dropSummary(sessionId: string): void {
  summaryCache.delete(sessionId)
}
