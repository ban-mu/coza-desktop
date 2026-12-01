/**
 * 文本向量化（LangChain Embeddings）
 *
 * 通过 LangChain 的 OpenAIEmbeddings 调用千问 DashScope 的 OpenAI 兼容
 * /embeddings 端点。只依赖「千问」这把 Key：DeepSeek 没有公开 Embedding 接口。
 *
 * 为什么还要包一层：DashScope 单次最多 10 条 input，用 batchSize 控制；
 * 同时把"未配置 Key"转成可读中文错误，避免设置页直接抛英文栈。
 */
import { OpenAIEmbeddings } from '@langchain/openai'
import { findProviderInfo } from '../providers'
import { getApiKey } from '../secrets'
import { getSettings } from '../store'

const BATCH_SIZE = 10

function buildEmbeddings(model: string): OpenAIEmbeddings {
  const apiKey = getApiKey('qwen')
  if (!apiKey) {
    throw new Error('未配置「千问 Qwen」的 API Key，无法生成向量。请先在 设置 → 供应商与密钥 中填写。')
  }
  const info = findProviderInfo(getSettings(), 'qwen')
  const baseURL = (
    info?.baseURL || 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  ).replace(/\/+$/, '')
  return new OpenAIEmbeddings({
    apiKey,
    model,
    batchSize: BATCH_SIZE,
    configuration: { baseURL }
  })
}

export async function embedTexts(texts: string[], model: string): Promise<number[][]> {
  const embeddings = buildEmbeddings(model)
  try {
    return await embeddings.embedDocuments(texts)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`向量生成失败：${detail.slice(0, 300)}`)
  }
}
