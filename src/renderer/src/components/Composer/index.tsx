import { useState } from 'react'
import type { ThinkingLevel } from '@shared/types'
import { Icon } from '../Icon'
import { useAppStore } from '../../store/appStore'
import styles from './index.module.less'

const THINKING_LABEL: Record<ThinkingLevel, string> = {
  off: '思考：关闭',
  low: '思考：标准',
  medium: '思考：深入',
  high: '思考：最大'
}

const THINKING_ORDER: ThinkingLevel[] = ['off', 'low', 'medium', 'high']

interface ComposerProps {
  variant?: 'hero' | 'chat'
}

export function Composer({ variant = 'chat' }: ComposerProps) {
  const [text, setText] = useState('')
  const [modelMenuOpen, setModelMenuOpen] = useState(false)

  const settings = useAppStore((state) => state.settings)
  const providers = useAppStore((state) => state.providers)
  const running = useAppStore((state) => state.running)
  const activeSession = useAppStore((state) => state.activeSession)
  const send = useAppStore((state) => state.send)
  const abort = useAppStore((state) => state.abort)
  const patchSettings = useAppStore((state) => state.patchSettings)
  const pickWorkspace = useAppStore((state) => state.pickWorkspace)

  const gatewayProvider =
    providers.find((item) => item.id === 'gateway') ??
    providers.find((item) => item.id === 'coast')
  const gatewayModels = gatewayProvider?.models.length ? gatewayProvider.models : ['agent-chat']
  const configuredModel = settings?.model
  const selectedModel =
    configuredModel && configuredModel !== 'auto' && gatewayModels.includes(configuredModel)
      ? configuredModel
      : gatewayModels[0] ?? 'agent-chat'
  const workspaceRoot = activeSession?.workspaceRoot ?? settings?.workspaceRoot ?? null
  const workspaceName = workspaceRoot ? workspaceRoot.split(/[\\/]/).filter(Boolean).pop() : null

  const submit = (): void => {
    if (!text.trim() || running) return
    void send(text)
    setText('')
  }

  const cycleThinking = (): void => {
    const current = settings?.thinking ?? 'off'
    const next = THINKING_ORDER[(THINKING_ORDER.indexOf(current) + 1) % THINKING_ORDER.length]
    void patchSettings({ thinking: next })
  }

  return (
    <div className={`${styles.composer} ${variant === 'hero' ? styles.hero : ''}`}>
      <textarea
        className={styles.input}
        value={text}
        rows={variant === 'hero' ? 2 : 1}
        placeholder="描述编码任务、上传文件、打开项目，或输入 / 唤起命令..."
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            submit()
          }
        }}
      />

      {text.length > 4000 && (
        <div className={styles.longHint}>
          {text.length > 8000
            ? `共 ${text.length} 字符，发送时自动转存为本地附件（主进程直接读取正文）`
            : `共 ${text.length} 字符`}
        </div>
      )}

      <div className={styles.row}>
        <button
          className={styles.iconBtn}
          title="附件（MVP 未启用）"
          disabled
        >
          <Icon name="paperclip" size={17} />
        </button>

        <div className={styles.chips}>
          <span className={`${styles.chip} ${styles.gateway}`}>
            <Icon name="cpu" size={13} />
            Coast 企业网关
          </span>

          <button
            className={`${styles.chip} ${modelMenuOpen ? styles.on : ''}`}
            onClick={() => setModelMenuOpen(!modelMenuOpen)}
          >
            {selectedModel}
            <Icon name="chevron" size={12} />
          </button>

          <button className={styles.chip} onClick={cycleThinking}>
            {THINKING_LABEL[settings?.thinking ?? 'off']}
          </button>
        </div>

        {running ? (
          <button className={`${styles.sendBtn} ${styles.stop}`} title="停止" onClick={() => void abort()}>
            <Icon name="stop" size={13} />
          </button>
        ) : (
          <button className={styles.sendBtn} title="发送" disabled={!text.trim()} onClick={submit}>
            <Icon name="send" size={16} />
          </button>
        )}
      </div>

      {variant === 'hero' && (
        <div className={styles.meta}>
          <button className={styles.metaBtn} onClick={() => void pickWorkspace()}>
            <Icon name="folder" size={13} />
            <span className={styles.metaText}>
              {workspaceName ? `主工作区：${workspaceName}` : '选择主工作区'}
            </span>
          </button>
        </div>
      )}

      {modelMenuOpen && (
        <>
          <div className={styles.overlay} onClick={() => setModelMenuOpen(false)} />
          <div className={styles.menu}>
            <div className={styles.menuLabel}>Coast 企业网关模型</div>
            {gatewayModels.map((model) => (
              <button
                key={model}
                className={`${styles.menuItem} ${selectedModel === model ? styles.selected : ''}`}
                onClick={() => {
                  setModelMenuOpen(false)
                  void patchSettings({ providerId: gatewayProvider?.id ?? 'gateway', model })
                }}
              >
                <span className={styles.menuItemText}>{model}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
