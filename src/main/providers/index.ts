import type { AppSettings, ProviderInfo } from '@shared/types'
import { createAnthropicProvider } from './anthropic'
import { createMockProvider } from './mock'
import { createOpenAIProvider } from './openai'
import type { Provider } from './types'

export const PROVIDER_PRESETS: ProviderInfo[] = [
  {
    id: 'mock',
    label: '本地 Mock（离线）',
    protocol: 'mock',
    models: ['mock-coast-1'],
    needsKey: false,
    baseURL: ''
  },
  {
    id: 'coast',
    label: 'Coast AI 服务（FastAPI）',
    protocol: 'openai',
    // Python 侧只认网关路由后的模型名，具体厂商由服务端 .env 决定
    models: ['coast-chat'],
    needsKey: true,
    baseURL: 'http://127.0.0.1:8000/v1'
  },
  {
    id: 'gateway',
    label: 'Coast 企业网关（统一 Token）',
    protocol: 'openai',
    // 客户端只认模型名，厂商密钥与路由都在网关服务端
    models: ['qwen-flash', 'deepseek-flash', 'deepseek-reasoner', 'qwen-plus'],
    needsKey: true,
    baseURL: 'http://127.0.0.1:8787/v1'
  },
  {
    id: 'qwen',
    label: '千问 Qwen（DashScope）',
    protocol: 'openai',
    models: ['qwen3.8-flash', 'qwen-plus', 'qwen-turbo', 'qwen-max'],
    needsKey: true,
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  },
  {
    id: 'deepseek',
    label: 'DeepSeek V4',
    protocol: 'openai',
    // Flash 为低成本档；若该模型 ID 不可用，可在设置中改成 deepseek-chat
    models: ['deepseek-v4-flash', 'deepseek-v4', 'deepseek-chat', 'deepseek-reasoner'],
    needsKey: true,
    baseURL: 'https://api.deepseek.com/v1'
  },
  {
    id: 'glm',
    label: 'GLM 5.2 Coding Plan',
    protocol: 'anthropic',
    models: ['glm-5.2', 'glm-4.6', 'glm-4.5'],
    needsKey: true,
    baseURL: 'https://open.bigmodel.cn/api/anthropic'
  },
  {
    id: 'kimi',
    label: 'Kimi K2.6',
    protocol: 'openai',
    models: ['kimi-k2.6', 'kimi-k2-turbo-preview', 'moonshot-v1-32k'],
    needsKey: true,
    baseURL: 'https://api.moonshot.cn/v1'
  },
  {
    id: 'custom',
    label: '自定义（OpenAI 兼容）',
    protocol: 'openai',
    models: ['gpt-4o-mini'],
    needsKey: true,
    baseURL: 'https://api.openai.com/v1'
  }
]

export function providerCatalog(settings: AppSettings): ProviderInfo[] {
  return PROVIDER_PRESETS.map((preset) => {
    const override = settings.providers[preset.id]
    if (!override) return preset
    return {
      ...preset,
      baseURL: override.baseURL?.trim() || preset.baseURL,
      models: override.models?.length ? override.models : preset.models
    }
  })
}

export function findProviderInfo(settings: AppSettings, providerId: string): ProviderInfo | undefined {
  return providerCatalog(settings).find((item) => item.id === providerId)
}

export function createProvider(info: ProviderInfo): Provider {
  if (info.protocol === 'anthropic') return createAnthropicProvider(info)
  if (info.protocol === 'openai') return createOpenAIProvider(info)
  return createMockProvider(info)
}

export interface RouteDecision {
  providerId: string
  model: string
  reason: string
}

/**
 * 轻量自动路由：按任务特征在已配置 Key 的供应商之间选择，
 * 没有可用 Key 时回落到本地 mock。
 */
export function routeModel(
  settings: AppSettings,
  text: string,
  hasKey: (providerId: string) => boolean
): RouteDecision {
  const catalog = providerCatalog(settings)
  const usable = catalog.filter((item) => item.protocol === 'mock' || hasKey(item.id))

  if (!usable.some((item) => item.id !== 'mock')) {
    return { providerId: 'mock', model: 'mock-coast-1', reason: '未配置 API Key，使用本地 Mock' }
  }
  const pick = (id: string, reason: string): RouteDecision | null => {
    const info = usable.find((item) => item.id === id)
    if (!info) return null
    return { providerId: info.id, model: info.models[0], reason }
  }

  if (/(代码|coding|重构|调试|debug|bug|测试|typescript|react|python|接口|函数)/i.test(text)) {
    const decision = pick('glm', '编码类任务 → GLM Coding Plan')
    if (decision) return decision
  }
  if (/(为什么|推理|数学|证明|分析|方案|架构|权衡)/.test(text)) {
    const decision = pick('deepseek', '推理/分析类任务 → DeepSeek')
    if (decision) return decision
  }
  if (/(文档|长文|总结|合同|报告|pdf|翻译)/i.test(text)) {
    const decision = pick('kimi', '长文本类任务 → Kimi')
    if (decision) return decision
  }
  const fallback = usable.find((item) => item.id !== 'mock') ?? usable[0]
  return {
    providerId: fallback.id,
    model: fallback.models[0],
    reason: '通用任务 → 首选可用供应商'
  }
}
