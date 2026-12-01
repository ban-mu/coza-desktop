import { useState } from 'react'
import type { ThinkingLevel } from '@shared/types'
import { Icon } from './Icon'
import { useAppStore } from '../store/appStore'
import styles from './Composer.module.less'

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
  const [menu, setMenu] = useState<'provider' | 'model' | null>(null)

  const settings = useAppStore((state) => state.settings)
  const providers = useAppStore((state) => state.providers)
  const keyState = useAppStore((state) => state.keyState)
  const running = useAppStore((state) => state.running)
  const activeSession = useAppStore((state) => state.activeSession)
  const send = useAppStore((state) => state.send)
  const abort = useAppStore((state) => state.abort)
  const patchSettings = useAppStore((state) => state.patchSettings)
  const pickWorkspace = useAppStore((state) => state.pickWorkspace)

  const provider = providers.find((item) => item.id === settings?.providerId)
  const kernel = settings?.agentKernel ?? 'builtin'
  const workspaceRoot = activeSession?.workspaceRoot ?? settings?.workspaceRoot ?? null
  const workspaceName = workspaceRoot ? workspaceRoot.split(/[\\/]/).filter(Boolean).pop() : null

  const submit = (): void => {
    if (!text.trim() || running) return
    void send(text)
    setText('')
  }

  const selectProvider = (providerId: string): void => {
    setMenu(null)
    if (providerId === 'claude-code-cli') {
      void patchSettings({ agentKernel: 'claude-code-cli' })
      return
    }
    const info = providers.find((item) => item.id === providerId)
    void patchSettings({
      agentKernel: 'builtin',
      providerId,
      model: providerId === 'auto' ? 'auto' : info?.models[0] ?? 'auto'
    })
  }

  const cycleThinking = (): void => {
    const current = settings?.thinking ?? 'off'
    const next = THINKING_ORDER[(THINKING_ORDER.indexOf(current) + 1) % THINKING_ORDER.length]
    void patchSettings({ thinking: next })
  }

  const providerLabel =
    kernel === 'claude-code-cli'
      ? 'Claude Code CLI'
      : settings?.providerId === 'auto'
        ? '自动决策（Auto）'
        : provider?.label ?? '本地 Mock'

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
          <button
            className={`${styles.chip} ${menu === 'provider' ? styles.on : ''}`}
            onClick={() => setMenu(menu === 'provider' ? null : 'provider')}
          >
            <Icon name={kernel === 'claude-code-cli' ? 'terminal' : 'cpu'} size={13} />
            {providerLabel}
            <Icon name="chevron" size={12} />
          </button>

          <button
            className={`${styles.chip} ${menu === 'model' ? styles.on : ''}`}
            onClick={() => setMenu(menu === 'model' ? null : 'model')}
          >
            {settings?.model === 'auto' || !settings ? 'Auto' : settings.model}
            <Icon name="chevron" size={12} />
          </button>

          <button className={styles.chip} onClick={cycleThinking}>
            {THINKING_LABEL[settings?.thinking ?? 'off']}
          </button>

          <button
            className={`${styles.chip} ${settings?.planMode ? styles.on : ''}`}
            title="Plan 模式：先提交执行计划，人工确认后再修改文件或执行命令"
            onClick={() => void patchSettings({ planMode: !settings?.planMode })}
          >
            <Icon name="check" size={13} />
            计划：{settings?.planMode ? '开' : '关'}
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
          <button
            className={styles.metaBtn}
            title="按任务特征自动选择供应商"
            onClick={() => selectProvider('auto')}
          >
            <Icon name="spark" size={13} />
            <span className={styles.metaText}>
              {settings?.providerId === 'auto' ? '自动决策（Auto，推荐）' : '切回自动决策'}
            </span>
          </button>
        </div>
      )}

      {menu && (
        <>
          <div className={styles.overlay} onClick={() => setMenu(null)} />
          <div className={styles.menu}>
            {menu === 'provider' && (
              <>
                <div className={styles.menuLabel}>智能体内核</div>
                <button
                  className={`${styles.menuItem} ${kernel === 'builtin' ? styles.selected : ''}`}
                  onClick={() => {
                    setMenu(null)
                    void patchSettings({ agentKernel: 'builtin' })
                  }}
                >
                  <Icon name="cpu" size={14} />
                  <span className={styles.menuItemText}>内置 ReAct 循环</span>
                </button>
                <button
                  className={`${styles.menuItem} ${kernel === 'claude-code-cli' ? styles.selected : ''}`}
                  onClick={() => selectProvider('claude-code-cli')}
                >
                  <Icon name="terminal" size={14} />
                  <span className={styles.menuItemText}>Claude Code CLI</span>
                </button>

                <div className={styles.menuLabel}>供应商</div>
                <button
                  className={`${styles.menuItem} ${settings?.providerId === 'auto' ? styles.selected : ''}`}
                  onClick={() => selectProvider('auto')}
                >
                  <Icon name="spark" size={14} />
                  <span className={styles.menuItemText}>自动决策（Auto）</span>
                </button>
                {providers.map((item) => (
                  <button
                    key={item.id}
                    className={`${styles.menuItem} ${settings?.providerId === item.id ? styles.selected : ''}`}
                    onClick={() => selectProvider(item.id)}
                  >
                    <span className={styles.menuItemText}>{item.label}</span>
                    {item.needsKey && !keyState[item.id] && <span className={styles.tag}>未配置 Key</span>}
                  </button>
                ))}
              </>
            )}

            {menu === 'model' && (
              <>
                <div className={styles.menuLabel}>模型</div>
                {settings?.providerId === 'auto' ? (
                  <button className={styles.menuItem} onClick={() => setMenu(null)}>
                    <span className={styles.menuItemText}>自动决策模式由路由选择模型</span>
                  </button>
                ) : (
                  (provider?.models ?? []).map((model) => (
                    <button
                      key={model}
                      className={`${styles.menuItem} ${settings?.model === model ? styles.selected : ''}`}
                      onClick={() => {
                        setMenu(null)
                        void patchSettings({ model })
                      }}
                    >
                      <span className={styles.menuItemText}>{model}</span>
                    </button>
                  ))
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}
