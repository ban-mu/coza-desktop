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
import { Icon } from '../Icon'
import { useAppStore } from '../../store/appStore'
import styles from './index.module.less'

const THINKING_OPTIONS: Array<{ value: ThinkingLevel; label: string }> = [
  { value: 'off', label: '关闭' },
  { value: 'low', label: '标准' },
  { value: 'medium', label: '深入' },
  { value: 'high', label: '最大' }
]

export function SettingsPanel() {
  const { message } = AntApp.useApp()
  const settings = useAppStore((state) => state.settings)
  const setSettingsOpen = useAppStore((state) => state.setSettingsOpen)
  const patchSettings = useAppStore((state) => state.patchSettings)

  const [mcpStatus, setMcpStatus] = useState<McpStatus[]>([])
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [reloading, setReloading] = useState(false)
  const [memory, setMemory] = useState('')
  const [memorySaved, setMemorySaved] = useState(false)
  const [ragDocs, setRagDocs] = useState<RagDocMeta[]>([])
  const [ragBusy, setRagBusy] = useState(false)
  const [ragMessage, setRagMessage] = useState('')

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
            <div className={styles.sectionTitle}>思考强度</div>
            <Segmented
              block
              value={settings.thinking}
              options={THINKING_OPTIONS}
              onChange={(value) => void patchSettings({ thinking: value as ThinkingLevel })}
            />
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
              <span className={styles.sectionTitle}>企业知识库（服务端 RAG）</span>
              <Button size="small" loading={ragBusy} onClick={() => void importRag()}>
                {ragBusy ? '上传中…' : '上传文档'}
              </Button>
            </div>
            <span className={styles.hint}>
              上传后由 coza-server 统一完成解析、切分与向量化，Agent 对话时由服务端检索并引用；
              客户端不保存任何向量索引。
            </span>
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
