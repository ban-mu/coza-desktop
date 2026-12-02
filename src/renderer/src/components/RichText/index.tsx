import type { ReactNode } from 'react'
import styles from '../ChatView/index.module.less'

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let index = 0
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index))
    const token = match[0]
    if (token.startsWith('**')) {
      nodes.push(
        <strong key={`${keyPrefix}-b${index}`} className={styles.strong}>
          {token.slice(2, -2)}
        </strong>
      )
    } else {
      nodes.push(
        <code key={`${keyPrefix}-c${index}`} className={styles.inlineCode}>
          {token.slice(1, -1)}
        </code>
      )
    }
    lastIndex = match.index + token.length
    index += 1
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex))
  return nodes
}

function renderPlain(segment: string, keyPrefix: string): ReactNode[] {
  return segment
    .split(/\n{2,}/)
    .filter((block) => block.trim().length > 0)
    .map((block, index) => (
      <p key={`${keyPrefix}-p${index}`} className={styles.paragraph}>
        {renderInline(block, `${keyPrefix}-${index}`)}
      </p>
    ))
}

export function RichText({ text }: { text: string }) {
  const parts = text.split(/```(\w*)\n?([\s\S]*?)```/g)
  const nodes: ReactNode[] = []
  for (let i = 0; i < parts.length; i += 3) {
    const plain = parts[i]
    if (plain && plain.trim()) nodes.push(...renderPlain(plain, `t${i}`))
    const lang = parts[i + 1]
    const code = parts[i + 2]
    if (code !== undefined) {
      nodes.push(
        <div key={`code-${i}`} className={styles.codeBlock}>
          <div className={styles.codeHead}>
            <span>{lang || 'text'}</span>
          </div>
          <pre className={styles.code}>
            <code>{code.replace(/\n$/, '')}</code>
          </pre>
        </div>
      )
    }
  }
  if (!nodes.length) return <p className={styles.paragraph}>{text}</p>
  return <>{nodes}</>
}
