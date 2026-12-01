import { randomUUID } from 'node:crypto'
import type { ApprovalRequest } from '@shared/types'

interface PendingEntry {
  runId: string
  resolve: (approved: boolean) => void
  timer: NodeJS.Timeout
}

const TIMEOUT_MS = 5 * 60 * 1000

export class ApprovalBroker {
  private pending = new Map<string, PendingEntry>()

  constructor(private readonly emit: (request: ApprovalRequest) => void) {}

  request(runId: string, input: Omit<ApprovalRequest, 'id' | 'runId'>): Promise<boolean> {
    const id = randomUUID()
    const request: ApprovalRequest = { ...input, id, runId }
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve(false)
      }, TIMEOUT_MS)
      this.pending.set(id, { runId, resolve, timer })
      this.emit(request)
    })
  }

  respond(id: string, approved: boolean): void {
    const entry = this.pending.get(id)
    if (!entry) return
    clearTimeout(entry.timer)
    this.pending.delete(id)
    entry.resolve(approved)
  }

  cancelRun(runId: string): void {
    for (const [id, entry] of this.pending) {
      if (entry.runId !== runId) continue
      clearTimeout(entry.timer)
      this.pending.delete(id)
      entry.resolve(false)
    }
  }
}
