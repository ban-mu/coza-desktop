import { useEffect, useState } from 'react'
import {
  App as AntApp,
  Button,
  Input,
  InputNumber,
  Popconfirm,
  Segmented,
  Tag
} from 'antd'
import type { AppInfo } from '@shared/api'
import type { McpStatus, RagDocMeta, ThinkingLevel } from '@shared/types'
import { Icon } from './Icon'
import { useAppStore } from '../store/appStore'
import styles from './SettingsPanel.module.less'

const THINKING_OPTIONS: Array<{ value: ThinkingLevel; label: string }> = [
  { value: 'off', label: '关闭' },
  { value: 'low', label: '标准' },
  { value: 'medium', label: '深入' },
  { value: 'high', label: '最大' }
]

const STEP_OPTIONS = [
  { value: 'builtin', label: '内置 ReAct 循环' },
  { value: 'claude-code-cli', label: 'Claude Code CLI' }
]

const SWITCH_OPTIONS = [
  { value: 'on', label: '开启' },
  { value: 'off', label: '关闭' }
]

export function SettingsPanel() {
  const { message } = AntApp.useApp()
  const settings = useAppStore((state) => state.settings)
  const providers = useAppStore((state) => state.providers)
  const keyState = useAppStore((state) => state.keyState)
  const setSettingsOpen = useAppStore((state) => state.setSettingsOpen)
  const patchSettings = useAppStore((state) => state.patchSettings)
  const saveApiKey = useAppStore((state) => state.saveApiKey)
  const refreshKeys = useAppStore((state) => state.refreshKeys)

  const [keys, setKeys] = useState<Record<string, string>>({})
  const [baseURLs, setBaseURLs] = useState<Record<string, string>>({})
  const [modelTexts, setModelTexts] = useState<Record<string, string>>({})
  const [cliPath, setCliPath] = useState(settings?.claudeCliPath ?? 'claude')
  const [mcpStatus, setMcpStatus] = useState<McpStatus[]>([])
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [reloading, setReloading] = useState(false)
  const [memory, setMemory] = useState('')
  const [memorySaved, setMemorySaved] = useState(false)
  const [ragDocs, setRagDocs] = useState<RagDocMeta[]>([])
  const [ragBusy, setRagBusy] = useState(false)
  const [ragMessage, setRagMessage] = useState('')
  const [gwUser, setGwUser] = useState('test')
  const [gwPass, setGwPass] = useState('')
  const [gwBusy, setGwBusy] = useState(false)

  useEffect(() => {
    void window.coast.mcp.status().then(setMcpStatus)
    void window.coast.app.info().then(setInfo)
    void window.coast.memory.get().then(setMemory)
    void window.coast.rag.list().then(setRagDocs)
  }, [])

  if (!settings) return null

  const reloadMcp = async (): Promise<void> => {
    setReloading(true)
    try {
      setMcpStatus(await window.coast.mcp.reload())
    } finally {
      setReloading(false)
    }
  }

  const saveProvider = async (providerId: string): Promise<void> => {
    const current = providers.find((item) => item.id === providerId)
    if (!current) return
    const baseURL = (baseURLs[providerId] ?? current.baseURL).trim()
    const parsedModels = (modelTexts[providerId] ?? current.models.join(', '))
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    await patchSettings({
      providers: {
        ...settings.providers,
        [providerId]: {
          baseURL,
          models: parsedModels.length ? parsedModels : current.models
        }
      }
    })
    const key = keys[providerId]?.trim()
    if (key) {
      await saveApiKey(providerId, key)
      setKeys((prev) => ({ ...prev, [providerId]: '' }))
    }
    message.success(`${current.label} 配置已保存`)
  }

  const loginGateway = async (providerId: string, baseURL: string): Promise<void> => {
    setGwBusy(true)
    try {
      // Token 由主进程保存，返回体里不含 JWT
      const result = await window.coast.gateway.login({
        providerId,
        baseURL,
        username: gwUser.trim(),
        password: gwPass
      })
      await refreshKeys()
      setGwPass('')
      message.success(
        `登录成功：${result.user.displayName || result.user.username}（额度 ${result.user.tokenQuota} token）`
      )
    } catch (error) {
      message.error(error instanceof Error ? error.message : '网关登录失败')
    } finally {
      setGwBusy(false)
    }
  }

  const saveMemoryText = async (): Promise<void> => {
    await window.coast.memory.save(memory)
    setMemorySaved(true)
    message.success('长期记忆已保存')
  }

  const importRag = async (): Promise<void> => {
    setRagBusy(true)
    setRagMessage('')
    try {
      const result = await window.coast.rag.import()
      setRagDocs(result.docs)
      setRagMessage(result.message)
      message.success(result.message)
    } finally {
      setRagBusy(false)
    }
  }

  const removeRag = async (id: string): Promise<void> => {
    setRagDocs(await window.coast.rag.remove(id))
    message.success('文档已删除')
  }

  const clearRag = async (): Promise<void> => {
    setRagDocs(await window.coast.rag.clear())
    setRagMessage('知识库已清空')
    message.success('知识库已清空')
  }

  return (
    <div className={styles.mask} onClick={() => setSettingsOpen(false)}>
      <div className={styles.panel} onClick={(event) => event.stopPropagation()}>
        <div className={styles.head}>
          <span>设置</span>
          <button className={styles.closeBtn} onClick={() => setSettingsOpen(false)} title="关闭">
            <Icon name="close" size={15} />
          </button>
        </div>

        <div className={styles.body}>
          <section className={styles.section}>
            <div className={styles.sectionTitle}>智能体内核</div>
            <Segmented
              block
              value={settings.agentKernel}
              options={STEP_OPTIONS}
              onChange={(value) =>
                void patchSettings({ agentKernel: value as 'builtin' | 'claude-code-cli' })
              }
            />
            <div className={styles.field}>
              <span className={styles.label}>CLI 可执行路径</span>
              <Input
                className={styles.inputMono}
                value={cliPath}
                onChange={(event) => setCliPath(event.target.value)}
                onBlur={() => void patchSettings({ claudeCliPath: cliPath.trim() || 'claude' })}
                placeholder="claude"
              />
              <span className={styles.hint}>
                CLI 内核会在主工作区目录执行 `claude -p ... --output-format stream-json`，仅支持单向文本流，不含内置工具审批。
              </span>
            </div>
          </section>

          <section className={styles.section}>
            <div className={styles.sectionTitle}>思考强度</div>
            <Segmented
              block
              value={settings.thinking}
              options={THINKING_OPTIONS}
              onChange={(value) => void patchSettings({ thinking: value as ThinkingLevel })}
            />
            <div className={styles.field}>
              <span className={styles.label}>单轮最大工具步数</span>
              <InputNumber
                className={styles.numberInput}
                min={1}
                max={20}
                value={settings.maxSteps}
                onChange={(value) => {
                  if (typeof value === 'number') void patchSettings({ maxSteps: value })
                }}
              />
            </div>
            <div className={styles.field}>
              <span className={styles.label}>Plan 模式（修改文件/执行命令前先出计划，人工确认）</span>
              <Segmented
                block
                value={settings.planMode ? 'on' : 'off'}
                options={SWITCH_OPTIONS}
                onChange={(value) => void patchSettings({ planMode: value === 'on' })}
              />
            </div>
            <div className={styles.field}>
              <span className={styles.label}>全局超时（秒，超时熔断本轮任务）</span>
              <InputNumber
                className={styles.numberInput}
                min={30}
                max={1800}
                value={Math.round(settings.runTimeoutMs / 1000)}
                onChange={(value) => {
                  if (typeof value === 'number') void patchSettings({ runTimeoutMs: value * 1000 })
                }}
              />
            </div>
          </section>

          <section className={styles.section}>
            <div className={styles.sectionTitle}>供应商与密钥</div>
            {providers.map((provider) => {
              const configured = Boolean(keyState[provider.id])
              return (
                <div key={provider.id} className={styles.card}>
                  <div className={styles.cardHead}>
                    <span>{provider.label}</span>
                    {!provider.needsKey ? (
                      <Tag color="success">本地</Tag>
                    ) : configured ? (
                      <Tag color="success">已配置 Key</Tag>
                    ) : (
                      <Tag color="warning">未配置 Key</Tag>
                    )}
                  </div>
                  {provider.needsKey && (
                    <>
                      <div className={styles.field}>
                        <span className={styles.label}>Base URL</span>
                        <Input
                          className={styles.inputMono}
                          value={baseURLs[provider.id] ?? provider.baseURL}
                          onChange={(event) =>
                            setBaseURLs((prev) => ({ ...prev, [provider.id]: event.target.value }))
                          }
                        />
                      </div>
                      <div className={styles.field}>
                        <span className={styles.label}>可选模型（逗号分隔，首个为默认）</span>
                        <Input
                          className={styles.inputMono}
                          value={modelTexts[provider.id] ?? provider.models.join(', ')}
                          onChange={(event) =>
                            setModelTexts((prev) => ({ ...prev, [provider.id]: event.target.value }))
                          }
                        />
                      </div>
                      {(provider.id === 'gateway' || provider.id === 'coast') && (
                        <div className={styles.field}>
                          <span className={styles.label}>
                            账号登录（JWT 由主进程保存，渲染层不可见）
                          </span>
                          <div className={styles.row}>
                            <Input
                              className={styles.grow}
                              placeholder="用户名"
                              value={gwUser}
                              onChange={(event) => setGwUser(event.target.value)}
                            />
                            <Input.Password
                              className={styles.grow}
                              placeholder="密码"
                              value={gwPass}
                              onChange={(event) => setGwPass(event.target.value)}
                              onPressEnter={() =>
                                void loginGateway(
                                  provider.id,
                                  baseURLs[provider.id] ?? provider.baseURL
                                )
                              }
                            />
                            <Button
                              type="primary"
                              size="small"
                              loading={gwBusy}
                              onClick={() =>
                                void loginGateway(
                                  provider.id,
                                  baseURLs[provider.id] ?? provider.baseURL
                                )
                              }
                            >
                              登录
                            </Button>
                          </div>
                        </div>
                      )}
                      <div className={styles.field}>
                        <span className={styles.label}>API Key（仅保存在本机 safeStorage）</span>
                        <div className={styles.row}>
                          <Input.Password
                            className={`${styles.inputMono} ${styles.grow}`}
                            value={keys[provider.id] ?? ''}
                            placeholder={configured ? '已保存，如需更换请输入新 Key' : 'sk-...'}
                            onChange={(event) =>
                              setKeys((prev) => ({ ...prev, [provider.id]: event.target.value }))
                            }
                          />
                          <Button
                            type="primary"
                            size="small"
                            onClick={() => void saveProvider(provider.id)}
                          >
                            保存
                          </Button>
                        </div>
                      </div>
                    </>
                  )}
                  <span className={styles.hint}>
                    当前模型列表：{provider.models.join(' / ')}（保存后会同步到输入框的模型选择）
                  </span>
                </div>
              )
            })}
          </section>

          <section className={styles.section}>
            <div className={styles.sectionTitle}>长期记忆</div>
            <span className={styles.hint}>
              保存用户偏好与项目背景，每次对话都会注入 System Prompt（存储于 userData/data/memory.md）。
            </span>
            <Input.TextArea
              rows={5}
              value={memory}
              placeholder="例如：团队使用 pnpm + TypeScript；后端是 Go；本项目是 Electron 桌面端，回答尽量给可执行命令…"
              onChange={(event) => {
                setMemory(event.target.value)
                setMemorySaved(false)
              }}
            />
            <div className={styles.row}>
              <Button type="primary" size="small" onClick={() => void saveMemoryText()}>
                {memorySaved ? '已保存' : '保存记忆'}
              </Button>
            </div>
          </section>

          <section className={styles.section}>
            <div className={styles.cardHead}>
              <span className={styles.sectionTitle}>本地知识库（RAG）</span>
              <Button size="small" loading={ragBusy} onClick={() => void importRag()}>
                {ragBusy ? '向量化中…' : '导入文档'}
              </Button>
            </div>
            <span className={styles.hint}>
              纯文本文档按 500 字符滑窗切分（重叠 50），用千问 Embedding 向量化后存本地；提问时按余弦相似度召回
              Top-K 片段注入上下文。需要先配置千问 API Key。
            </span>
            <Segmented
              block
              value={settings.ragEnabled ? 'on' : 'off'}
              options={SWITCH_OPTIONS}
              onChange={(value) => void patchSettings({ ragEnabled: value === 'on' })}
            />
            <div className={styles.field}>
              <span className={styles.label}>召回片段数 Top-K</span>
              <InputNumber
                className={styles.numberInput}
                min={1}
                max={10}
                value={settings.ragTopK}
                onChange={(value) => {
                  if (typeof value === 'number') void patchSettings({ ragTopK: value })
                }}
              />
            </div>
            <div className={styles.field}>
              <span className={styles.label}>向量模型（千问 DashScope 兼容）</span>
              <Input
                className={styles.inputMono}
                defaultValue={settings.embeddingModel}
                onBlur={(event) =>
                  void patchSettings({
                    embeddingModel: event.target.value.trim() || 'text-embedding-v3'
                  })
                }
              />
            </div>
            {ragMessage && <span className={styles.hint}>{ragMessage}</span>}
            {!ragDocs.length && (
              <span className={styles.hint}>知识库为空。导入 .md / .txt / .json / 源码等文本文件即可。</span>
            )}
            {ragDocs.map((doc) => (
              <div key={doc.id} className={styles.mcpRow}>
                <span>
                  {doc.name}
                  <Tag style={{ marginLeft: 8 }}>
                    {doc.chunks} 块 / {doc.chars} 字符
                  </Tag>
                </span>
                <Popconfirm
                  title="删除该文档？"
                  okText="删除"
                  cancelText="取消"
                  onConfirm={() => void removeRag(doc.id)}
                >
                  <Button size="small" type="text" danger>
                    删除
                  </Button>
                </Popconfirm>
              </div>
            ))}
            {ragDocs.length > 0 && (
              <div className={styles.row}>
                <Popconfirm
                  title="清空全部知识库文档？"
                  okText="清空"
                  cancelText="取消"
                  onConfirm={() => void clearRag()}
                >
                  <Button size="small">清空知识库</Button>
                </Popconfirm>
              </div>
            )}
          </section>

          <section className={styles.section}>
            <div className={styles.cardHead}>
              <span className={styles.sectionTitle}>MCP 服务</span>
              <Button size="small" loading={reloading} onClick={() => void reloadMcp()}>
                {reloading ? '连接中…' : '重新加载'}
              </Button>
            </div>
            {mcpStatus.length === 0 && (
              <span className={styles.hint}>
                暂无 MCP 服务。配置文件位于 userData/data/mcp.json，格式：
                {'{"servers":{"name":{"command":"npx","args":["-y","@modelcontextprotocol/server-filesystem","."]}}}'}
              </span>
            )}
            {mcpStatus.map((status) => (
              <div key={status.server} className={styles.mcpRow}>
                <span>
                  {status.server}
                  <Tag
                    style={{ marginLeft: 8 }}
                    color={
                      status.state === 'ready'
                        ? 'success'
                        : status.state === 'error'
                          ? 'error'
                          : 'warning'
                    }
                  >
                    {status.state}
                  </Tag>
                </span>
                <span className={styles.hint}>
                  {status.state === 'error' ? status.message : `${status.tools.length} 个工具`}
                </span>
              </div>
            ))}
          </section>
        </div>

        <div className={styles.footer}>
          <span>
            {info ? `Coast Desktop ${info.version} · Electron ${info.electron}` : 'Coast Desktop'}
          </span>
          <span>{info?.userData}</span>
        </div>
      </div>
    </div>
  )
}
