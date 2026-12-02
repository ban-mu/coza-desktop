import type { AppSettings, ProviderInfo } from '@shared/types'
import { createOpenAIProvider } from './openai'
import type { Provider } from './types'

const GATEWAY_PROVIDER: ProviderInfo = {
  id: 'gateway',
  label: 'Coast 企业网关（统一登录）',
  protocol: 'openai',
  // 客户端只认公开模型名，真实厂商凭据与路由都在网关服务端
  models: ['agent-chat', 'qwen-flash', 'qwen-plus', 'deepseek-flash', 'deepseek-reasoner'],
  needsKey: true,
  baseURL: 'http://127.0.0.1:8787/v1'
}

/** 目录固定为企业网关，忽略历史设置中的供应商覆盖与自定义 Base URL */
export function providerCatalog(_settings: AppSettings): ProviderInfo[] {
  return [GATEWAY_PROVIDER]
}

export function findProviderInfo(settings: AppSettings, providerId: string): ProviderInfo | undefined {
  return providerCatalog(settings).find((item) => item.id === providerId)
}

export function createProvider(info: ProviderInfo): Provider {
  return createOpenAIProvider(info)
}
