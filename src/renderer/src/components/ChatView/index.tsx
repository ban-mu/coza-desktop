import { useEffect, useRef } from 'react'
import type { ChatMessage } from '@shared/types'
import { Composer } from '../Composer'
import { Icon } from '../Icon'
import { RichText } from '../RichText'
import { useAppStore } from '../../store/appStore'
import styles from './index.module.less'

function ToolCalls({ message }: { message: ChatMessage }) {
  if (!message.toolCalls?.length) return null
  return (
    <>
      {message.toolCalls.map((call) => (
        <div key={call.id} className={styles.toolCard}>
          <div className={styles.toolHead}>
            <Icon name="terminal" size={13} />
            <span className={styles.toolName}>{call.name}</span>
            <span
              className={`${styles.toolBadge} ${
                call.ok === undefined ? '' : call.ok ? styles.ok : styles.fail
              }`}
            >
              {call.ok === undefined ? '执行中' : call.ok ? '完成' : '失败'}
            </span>
            {call.durationMs != null && (
              <span className={styles.toolBadge}>{call.durationMs}ms</span>
            )}
          </div>
          <pre className={styles.toolArgs}>{JSON.stringify(call.arguments, null, 2)}</pre>
          {call.result && <pre className={styles.toolResult}>{call.result}</pre>}
        </div>
      ))}
    </>
  )
}

export function ChatView() {
  const session = useAppStore((state) => state.activeSession)
  const streaming = useAppStore((state) => state.streaming)
  const toolHint = useAppStore((state) => state.toolHint)
  const metrics = useAppStore((state) => state.metrics)
  const running = useAppStore((state) => state.running)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const node = scrollRef.current
    if (!node) return
    node.scrollTop = node.scrollHeight
  }, [session?.messages, streaming?.text, streaming?.reasoning, toolHint, running])

  const messages = session?.messages ?? []

  return (
    <div className={styles.chat}>
      <div className={styles.scroll} ref={scrollRef}>
        <div className={styles.thread}>
          {messages.map((message) =>
            message.role === 'user' ? (
              <div key={message.id} className={styles.userRow}>
                <div className={styles.userBubble}>{message.content}</div>
              </div>
            ) : (
              <div key={message.id} className={styles.assistantRow}>
                <div className={styles.roleLine}>
                  <Icon name="spark" size={13} />
                  Coast
                  {message.model && <span className={styles.modelTag}>{message.model}</span>}
                  {message.status === 'aborted' && <span>已停止</span>}
                </div>
                {message.reasoning && (
                  <details className={styles.reasoning}>
                    <summary>思考过程</summary>
                    <p>{message.reasoning}</p>
                  </details>
                )}
                <ToolCalls message={message} />
                {message.content && (
                  <div className={styles.content}>
                    <RichText text={message.content} />
                  </div>
                )}
                {message.error && (
                  <div className={`${styles.content} ${styles.errorText}`}>{message.error}</div>
                )}
              </div>
            )
          )}

          {streaming && (
            <div className={styles.assistantRow}>
              <div className={styles.roleLine}>
                <Icon name="spark" size={13} />
                Coast
              </div>
              {streaming.reasoning && (
                <details className={styles.reasoning} open>
                  <summary>思考中…</summary>
                  <p>{streaming.reasoning}</p>
                </details>
              )}
              <div className={styles.content}>
                {streaming.text ? <RichText text={streaming.text} /> : <span>正在生成…</span>}
                <span className={styles.cursor} />
              </div>
            </div>
          )}

          {toolHint && (
            <div className={styles.toolHint}>
              <Icon name="terminal" size={13} />
              正在调用 {toolHint}
            </div>
          )}

          {metrics && (
            <div className={styles.metrics}>
              Token {metrics.tokens.toLocaleString()}（输入 {metrics.inputTokens} / 输出{' '}
              {metrics.outputTokens}） · {metrics.timeCost.toFixed(2)}s
            </div>
          )}
        </div>
      </div>

      <div className={styles.dock}>
        <div className={styles.dockInner}>
          <Composer />
        </div>
      </div>
    </div>
  )
}
