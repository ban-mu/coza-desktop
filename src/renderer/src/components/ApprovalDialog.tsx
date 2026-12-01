import type { ApprovalRequest } from '@shared/types'
import { Icon } from './Icon'
import { useAppStore } from '../store/appStore'
import styles from './ApprovalDialog.module.less'

export function ApprovalDialog({ request }: { request: ApprovalRequest }) {
  const respondApproval = useAppStore((state) => state.respondApproval)

  return (
    <div className={styles.mask}>
      <div className={styles.dialog}>
        <div className={`${styles.head} ${request.risk === 'high' ? styles.high : ''}`}>
          <Icon name={request.risk === 'high' ? 'terminal' : 'file'} size={15} />
          {request.title}
        </div>
        <div className={styles.body}>
          <div className={styles.tool}>工具：{request.tool}</div>
          <pre className={styles.detail}>{request.detail}</pre>
          {request.cwd && <div className={styles.cwd}>工作目录：{request.cwd}</div>}
        </div>
        <div className={styles.actions}>
          <button className={styles.btn} onClick={() => void respondApproval(false)}>
            拒绝
          </button>
          <button
            className={`${styles.btn} ${styles.approve}`}
            onClick={() => void respondApproval(true)}
          >
            允许本次
          </button>
        </div>
      </div>
    </div>
  )
}
