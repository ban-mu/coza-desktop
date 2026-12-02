import { create } from 'zustand'
import type { RecentWorkspaceInfo } from '@shared/api'
import type {
  AgentEvent,
  AppSettings,
  AuthSession,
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
  authStatus: 'checking' | 'unauthenticated' | 'authenticated'
  authSession: AuthSession | null
  loginBusy: boolean
  loginError: string | null
  ready: boolean
  settings: AppSettings | null
  providers: ProviderInfo[]
  sessions: SessionMeta[]
  activeSession: Session | null
  recent: RecentWorkspaceInfo[]
  running: boolean
  runSessionId: string | null
  streaming: StreamingState | null
  toolHint: string | null
  metrics: RunMetrics | null
  notice: { type: 'error' | 'info'; text: string } | null
  settingsOpen: boolean

  bootstrap: () => Promise<void>
  login: (credentials: { username: string; password: string }) => Promise<void>
  logout: () => Promise<void>
  handleUnauthorized: (payload: { reason?: string; message?: string }) => void
  loadAuthenticatedData: () => Promise<void>
  refreshSessions: () => Promise<void>
  newSession: () => Promise<void>
  openSession: (id: string) => Promise<void>
  removeSession: (id: string) => Promise<void>
  send: (text: string) => Promise<void>
  abort: () => Promise<void>
  patchSettings: (patch: Partial<AppSettings>) => Promise<void>
  pickWorkspace: () => Promise<void>
  handleEvent: (event: AgentEvent) => void
  setSettingsOpen: (open: boolean) => void
  clearNotice: () => void
}

const initialState = {
  authStatus: 'checking' as AppState['authStatus'],
  authSession: null as AuthSession | null,
  loginBusy: false,
  loginError: null as string | null,
  ready: false,
  settings: null,
  providers: [] as ProviderInfo[],
  sessions: [] as SessionMeta[],
  activeSession: null as Session | null,
  recent: [] as RecentWorkspaceInfo[],
  running: false,
  runSessionId: null as string | null,
  streaming: null as StreamingState | null,
  toolHint: null as string | null,
  metrics: null as RunMetrics | null,
  notice: null as AppState['notice'],
  settingsOpen: false
}

const loggedOutState = (loginError: string | null = null): Partial<AppState> => ({
  ...initialState,
  authStatus: 'unauthenticated',
  loginError
})

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback

export const useAppStore = create<AppState>((set, get) => ({
  ...initialState,

  bootstrap: async () => {
    set({ authStatus: 'checking', loginError: null, ready: false })
    try {
      const authSession = await window.coast.auth.session()
      if (!authSession) {
        set(loggedOutState())
        return
      }
      set({ authStatus: 'authenticated', authSession })
      await get().loadAuthenticatedData()
    } catch (error) {
      set(loggedOutState(errorMessage(error, '无法连接 Coast 企业网关，请检查网络后重试')))
    }
  },

  login: async (credentials) => {
    if (get().loginBusy) return
    set({ loginBusy: true, loginError: null })
    try {
      const authSession = await window.coast.auth.login(credentials)
      set({ authStatus: 'authenticated', authSession, loginError: null })
      await get().loadAuthenticatedData()
      set({ loginBusy: false })
    } catch (error) {
      set(loggedOutState(errorMessage(error, '登录失败，请检查账号、密码和网络连接')))
    }
  },

  logout: async () => {
    let loginError: string | null = null
    try {
      await window.coast.auth.logout()
    } catch (error) {
      loginError = errorMessage(error, '退出登录时网络异常，本地会话已清除')
    }
    set(loggedOutState(loginError))
  },

  handleUnauthorized: (payload) => {
    set(loggedOutState(payload.message ?? '登录会话已失效，请重新登录'))
  },

  loadAuthenticatedData: async () => {
    set({ ready: false })
    const [settings, providers, sessions, recent] = await Promise.all([
      window.coast.settings.get(),
      window.coast.providers.list(),
      window.coast.sessions.list(),
      window.coast.workspace.recent()
    ])
    if (get().authStatus !== 'authenticated') return
    set({ ready: true, settings, providers, sessions, recent })
    if (sessions.length) await get().openSession(sessions[0].id)
  },

  refreshSessions: async () => {
    const sessions = await window.coast.sessions.list()
    set({ sessions })
  },

  newSession: async () => {
    const session = await window.coast.sessions.create()
    set({
      activeSession: session,
      streaming: null,
      toolHint: null,
      metrics: null,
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
      metrics: null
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

  handleEvent: (event) => {
    const state = get()
    if (state.authStatus !== 'authenticated') return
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
