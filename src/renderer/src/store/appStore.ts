import { create } from 'zustand'
import type { RecentWorkspaceInfo } from '@shared/api'
import type {
  AgentEvent,
  AppSettings,
  ApprovalRequest,
  ProviderInfo,
  Session,
  SessionMeta
} from '@shared/types'

interface StreamingState {
  messageId: string
  text: string
  reasoning: string
}

/** 本轮运行的 Token 消耗与耗时（后端 CallbackHandler 统计后推送） */
interface RunMetrics {
  tokens: number
  inputTokens: number
  outputTokens: number
  timeCost: number
}

/** 超过该字符数的输入会在发送前转存为本地附件，避免超长 IPC JSON */
const LONG_TEXT_THRESHOLD = 8000

interface AppState {
  ready: boolean
  settings: AppSettings | null
  providers: ProviderInfo[]
  keyState: Record<string, boolean>
  sessions: SessionMeta[]
  activeSession: Session | null
  recent: RecentWorkspaceInfo[]
  running: boolean
  runSessionId: string | null
  streaming: StreamingState | null
  toolHint: string | null
  metrics: RunMetrics | null
  approval: ApprovalRequest | null
  notice: { type: 'error' | 'info'; text: string } | null
  settingsOpen: boolean

  bootstrap: () => Promise<void>
  refreshSessions: () => Promise<void>
  newSession: () => Promise<void>
  openSession: (id: string) => Promise<void>
  removeSession: (id: string) => Promise<void>
  send: (text: string) => Promise<void>
  abort: () => Promise<void>
  patchSettings: (patch: Partial<AppSettings>) => Promise<void>
  saveApiKey: (providerId: string, apiKey: string) => Promise<void>
  /** 仅刷新各供应商 Key 的「是否已配置」状态（网关登录后由主进程写入 Token） */
  refreshKeys: () => Promise<void>
  pickWorkspace: () => Promise<void>
  respondApproval: (approved: boolean) => Promise<void>
  handleEvent: (event: AgentEvent) => void
  setSettingsOpen: (open: boolean) => void
  clearNotice: () => void
}

const initialState = {
  ready: false,
  settings: null,
  providers: [] as ProviderInfo[],
  keyState: {} as Record<string, boolean>,
  sessions: [] as SessionMeta[],
  activeSession: null as Session | null,
  recent: [] as RecentWorkspaceInfo[],
  running: false,
  runSessionId: null as string | null,
  streaming: null as StreamingState | null,
  toolHint: null as string | null,
  metrics: null as RunMetrics | null,
  approval: null as ApprovalRequest | null,
  notice: null as AppState['notice'],
  settingsOpen: false
}

export const useAppStore = create<AppState>((set, get) => ({
  ...initialState,

  bootstrap: async () => {
    const [settings, providers, keyState, sessions, recent] = await Promise.all([
      window.coast.settings.get(),
      window.coast.providers.list(),
      window.coast.secrets.state(),
      window.coast.sessions.list(),
      window.coast.workspace.recent()
    ])
    set({ ready: true, settings, providers, keyState, sessions, recent })
    if (sessions.length) await get().openSession(sessions[0].id)
  },

  refreshSessions: async () => {
    const [sessions, keyState] = await Promise.all([
      window.coast.sessions.list(),
      window.coast.secrets.state()
    ])
    set({ sessions, keyState })
  },

  newSession: async () => {
    const session = await window.coast.sessions.create()
    set({
      activeSession: session,
      streaming: null,
      toolHint: null,
      metrics: null,
      approval: null,
      notice: null
    })
    await get().refreshSessions()
  },

  openSession: async (id) => {
    const session = await window.coast.sessions.get(id)
    if (!session) return
    set({
      activeSession: session,
      streaming: null,
      toolHint: null,
      metrics: null,
      approval: null
    })
  },

  removeSession: async (id) => {
    const sessions = await window.coast.sessions.remove(id)
    const active = get().activeSession
    set({ sessions })
    if (active?.id === id) {
      if (sessions.length) await get().openSession(sessions[0].id)
      else await get().newSession()
    }
  },

  send: async (text) => {
    const trimmed = text.trim()
    if (!trimmed || get().running) return
    let session = get().activeSession
    if (!session) {
      session = await window.coast.sessions.create()
      set({ activeSession: session })
    }

    // 超长文本：正文转存本地临时文件，只把路径交给主进程
    let attachmentPath: string | undefined
    let sentText = trimmed
    if (trimmed.length > LONG_TEXT_THRESHOLD) {
      try {
        const stashed = await window.coast.chat.stash(trimmed)
        attachmentPath = stashed.path
        sentText = `[长文本附件] 共 ${stashed.chars} 字符，正文已转存到本地临时文件，主进程将直接读取。\n\n${trimmed.slice(0, 200)}…`
      } catch {
        attachmentPath = undefined
        sentText = trimmed
      }
    }

    const optimistic = {
      id: `local_${Date.now()}`,
      role: 'user' as const,
      content: sentText,
      createdAt: Date.now(),
      status: 'done' as const
    }
    set((state) => ({
      running: true,
      streaming: null,
      toolHint: null,
      notice: null,
      runSessionId: session?.id ?? null,
      activeSession: state.activeSession
        ? { ...state.activeSession, messages: [...state.activeSession.messages, optimistic] }
        : state.activeSession
    }))
    const result = await window.coast.chat.send(session.id, sentText, attachmentPath)
    if (!result.ok) {
      set({ running: false, notice: { type: 'error', text: result.error ?? '发送失败' } })
    }
  },

  abort: async () => {
    await window.coast.chat.abort()
    set({ running: false, streaming: null, toolHint: null })
  },

  patchSettings: async (patch) => {
    const settings = await window.coast.settings.save(patch)
    const providers = await window.coast.providers.list()
    set({ settings, providers })
    const active = get().activeSession
    if (active && patch.workspaceRoot !== undefined) {
      set({ activeSession: { ...active, workspaceRoot: patch.workspaceRoot } })
    }
  },

  saveApiKey: async (providerId, apiKey) => {
    await window.coast.secrets.set(providerId, apiKey)
    const keyState = await window.coast.secrets.state()
    set({ keyState })
  },

  refreshKeys: async () => {
    set({ keyState: await window.coast.secrets.state() })
  },

  pickWorkspace: async () => {
    const picked = await window.coast.workspace.pick()
    if (!picked) return
    const recent = await window.coast.workspace.recent()
    const settings = await window.coast.settings.get()
    const active = get().activeSession
    set({
      recent,
      settings,
      activeSession: active ? { ...active, workspaceRoot: picked.root } : active
    })
  },

  respondApproval: async (approved) => {
    const approval = get().approval
    if (!approval) return
    set({ approval: null })
    await window.coast.approval.respond(approval.id, approved)
  },

  handleEvent: (event) => {
    const state = get()
    switch (event.type) {
      case 'run:start':
        set({
          running: true,
          runSessionId: event.sessionId,
          streaming: null,
          toolHint: null,
          metrics: null
        })
        break
      case 'run:metrics':
        set({
          metrics: {
            tokens: event.tokens ?? 0,
            inputTokens: event.inputTokens ?? 0,
            outputTokens: event.outputTokens ?? 0,
            timeCost: event.timeCost ?? 0
          }
        })
        break
      case 'assistant:start':
        if (state.activeSession?.id !== state.runSessionId) break
        set({ streaming: { messageId: event.messageId, text: '', reasoning: '' }, toolHint: null })
        break
      case 'assistant:delta':
        if (!state.streaming) break
        set({
          streaming: {
            ...state.streaming,
            text: state.streaming.text + event.text
          }
        })
        break
      case 'assistant:reasoning':
        if (!state.streaming) break
        set({
          streaming: {
            ...state.streaming,
            reasoning: state.streaming.reasoning + event.text
          }
        })
        break
      case 'assistant:end':
        if (state.activeSession?.id !== state.runSessionId) break
        set({
          streaming: null,
          activeSession: state.activeSession
            ? { ...state.activeSession, messages: event.messages }
            : state.activeSession
        })
        break
      case 'tool:start':
        set({ toolHint: event.tool })
        break
      case 'tool:end':
        if (state.activeSession?.id === state.runSessionId) {
          set({
            toolHint: null,
            activeSession: state.activeSession
              ? { ...state.activeSession, messages: event.messages }
              : state.activeSession
          })
        }
        break
      case 'session:title':
        set({
          activeSession:
            state.activeSession && state.activeSession.id === event.sessionId
              ? { ...state.activeSession, title: event.title }
              : state.activeSession
        })
        void get().refreshSessions()
        break
      case 'run:error':
        set({ notice: { type: 'error', text: event.message } })
        break
      case 'run:done':
        set({
          running: false,
          streaming: null,
          toolHint: null,
          activeSession:
            state.activeSession && state.activeSession.id === state.runSessionId
              ? { ...state.activeSession, messages: event.messages }
              : state.activeSession
        })
        void get().refreshSessions()
        break
      default:
        break
    }
  },

  setSettingsOpen: (open) => set({ settingsOpen: open }),
  clearNotice: () => set({ notice: null })
}))
