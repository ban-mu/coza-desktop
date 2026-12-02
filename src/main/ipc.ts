/**
 * 主进程 IPC 注册 + Agent 运行编排
 *
 * 职责（两层）：
 *   1. 协议层：用 ipcMain.handle 注册所有渲染进程可调用的接口，
 *      和 preload / shared/ipc.ts 三方对齐。
 *   2. 编排层：chat:send 触发后，负责供应商解析、流式事件推送、运行中断。
 *      Agent 循环、工具调用与知识库检索统一由 coza-server 完成（agent/remote.ts）。
 *
 * 约定：
 *   - 请求-响应类走 ipcMain.handle，事件推送类走 broadcast(IPC.xxx)。
 *   - 任何主进程异常都会被 executeRun 的 catch 转为 run:error 事件推回渲染层，
 *     不让渲染层因 IPC 超时而卡住。
 */
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as fs, readFileSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { IPC } from '@shared/ipc'
import type {
  AgentEvent,
  AppSettings,
  AuthSession,
  FileNode,
  McpStatus,
  RagDocMeta,
  SendPayload,
  Session
} from '@shared/types'
import {
  addRecentWorkspace,
  attachmentsDir,
  createSession,
  deleteSession,
  getMemory,
  getRecentWorkspaces,
  getSession,
  getSettings,
  listSessions,
  renameSession,
  saveMemory,
  saveSession,
  saveSettings
} from './store'
import { clearGatewayToken, getGatewayToken, setGatewayToken } from './secrets'
import { providerCatalog, createProvider, findProviderInfo } from './providers'
import { runRemoteAgentTurn } from './agent/remote'
import { dropSummary } from './agent/context'
import { mcpManager } from './mcp/manager'
import { clearRagDocs, listRagDocs, removeRagDoc, uploadRagFiles } from './knowledge'

/** 文件树与目录遍历时跳过的目录（标识符保留，供工作区展示使用） */
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'out',
  'build',
  'release',
  '.next',
  '.turbo',
  'coverage',
  '__pycache__',
  '.venv',
  'venv'
])

/** 当前正在运行的 Agent 任务（单会话单任务，新任务会中断旧任务） */
let activeRun: { runId: string; controller: AbortController } | null = null

/** 向所有窗口广播事件（流式 token、审批请求等） */
function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.send(channel, payload)
  }
}

const GATEWAY_ORIGIN = 'http://127.0.0.1:8787'
let authExpiryTimer: ReturnType<typeof setTimeout> | null = null

/** 清理本地会话并按需通知渲染层；网络故障不能调用这里 */
function clearAuthSession(message?: string, notify = true): void {
  const hadToken = Boolean(getGatewayToken())
  clearGatewayToken()
  if (authExpiryTimer) clearTimeout(authExpiryTimer)
  authExpiryTimer = null
  if (activeRun) {
    activeRun.controller.abort()
    activeRun = null
  }
  if (notify && hadToken && message) {
    broadcast(IPC.authUnauthorized, { reason: 'expired', message })
  }
}

function scheduleAuthExpiry(expiresAt: number | null): void {
  if (authExpiryTimer) clearTimeout(authExpiryTimer)
  authExpiryTimer = null
  if (!expiresAt) return
  const delay = expiresAt - Date.now()
  if (delay <= 0) {
    clearAuthSession('登录已过期，请重新登录')
    return
  }
  authExpiryTimer = setTimeout(
    () => clearAuthSession('登录已过期，请重新登录'),
    Math.min(delay, 2_000_000_000)
  )
}

async function gatewayError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: string; error?: { message?: string } }
    return body.detail || body.error?.message || `${fallback}：HTTP ${res.status}`
  } catch {
    return `${fallback}：HTTP ${res.status}`
  }
}

// ======================= 本地 Agent 内核（已移除） =======================
// 本地 ReAct 循环、内置工具与审批桥均已删除；Agent 循环与工具调用统一由 coza-server 完成。

/** 所有对话固定使用企业网关；厂商 Key 由网关加密池映射，桌面端只持 JWT */
function resolveProvider(settings: AppSettings) {
  const info = findProviderInfo(settings, 'gateway')
  if (!info) throw new Error('企业网关模型目录不可用')
  const apiKey = getGatewayToken()
  if (!apiKey) throw new Error('登录已失效，请重新登录')
  const model =
    settings.model && settings.model !== 'auto' && info.models.includes(settings.model)
      ? settings.model
      : 'agent-chat'
  return { info, model, apiKey, reason: '统一企业网关' }
}

/**
 * 执行一次完整的远端 Agent 回合：单次流式请求 coza-server，
 * 由服务端跑 ReAct 循环与工具调用；客户端本地 ReAct 内核注释保留在下方。
 * 所有增量通过 emit（即 broadcast chat:event）推给渲染层。
 */
/** 读取长文本附件；路径必须位于 userData/data/tmp/attachments 下 */
function readAttachment(path?: string): { name: string; content: string } | undefined {
  if (!path) return undefined
  const dir = attachmentsDir()
  const target = resolve(path)
  const rel = relative(dir, target)
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('附件路径非法')
  const raw = readFileSync(target, 'utf-8')
  return { name: basename(target), content: raw.slice(0, 200_000) }
}

async function executeRun(
  runId: string,
  session: Session,
  settings: AppSettings,
  text: string,
  controller: AbortController,
  attachmentPath?: string
): Promise<void> {
  // emit 是流式推送的统一出口，把 AgentEvent 广播给渲染层
  const emit = (event: AgentEvent): void => broadcast(IPC.chatEvent, event)
  const save = (): void => saveSession(session)
  const run = activeRun
  // 全局超时熔断：到点强制中断本轮，避免单次任务无限挂起
  const timeoutMs = Math.max(30000, settings.runTimeoutMs || 300000)
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    // 会话没绑工作区时，用全局设置里的工作区兜底
    if (!session.workspaceRoot && settings.workspaceRoot) {
      session.workspaceRoot = settings.workspaceRoot
    }

    // 模型请求发往 coza-server，多步工具调用在服务端闭环
    const resolved = resolveProvider(settings)
    const provider = createProvider(resolved.info)
    emit({
      type: 'run:start',
      runId,
      sessionId: session.id,
      providerId: resolved.info.id,
      model: resolved.model
    })

    // 远端 Agent：只发一次流式请求，服务端完成「思考 → 调工具 → 再思考」的全部循环；
    // 知识库检索也在服务端由 search_knowledge_base 工具完成。
    await runRemoteAgentTurn(
      {
        runId,
        session,
        settings,
        provider,
        providerId: resolved.info.id,
        model: resolved.model,
        apiKey: resolved.apiKey,
        memory: getMemory(),
        emit,
        save,
        abort: controller,
        onUnauthorized: () => clearAuthSession('登录已过期，请重新登录')
      },
      text,
      readAttachment(attachmentPath)
    )
  } catch (error) {
    // 任何异常都转为 run:error 事件，渲染层弹 toast，不让对话卡死
    const message = error instanceof Error ? error.message : String(error)
    emit({ type: 'run:error', runId, message })
    emit({ type: 'run:done', runId, messages: session.messages })
  } finally {
    clearTimeout(timer)
    // 清理运行标记（只清自己这次的，不误清后来的任务）
    if (activeRun === run) activeRun = null
    if (timedOut) {
      emit({
        type: 'run:error',
        runId,
        message: `执行超过 ${Math.round(timeoutMs / 1000)} 秒，已触发全局超时熔断（可在设置中调整）。`
      })
    }
  }
}

/**
 * 注册所有 ipcMain.handle。
 * 按功能域分组，顺序对应 shared/ipc.ts 的通道定义。
 */
export function registerIpc(): void {
  /* ===== 窗口控制 ===== */
  ipcMain.handle(IPC.windowMinimize, (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  })
  ipcMain.handle(IPC.windowToggleMaximize, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return false
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
    return win.isMaximized()
  })
  ipcMain.handle(IPC.windowClose, (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
  ipcMain.handle(IPC.windowState, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return { maximized: win?.isMaximized() ?? false }
  })

  /* ===== 应用信息 ===== */
  ipcMain.handle(IPC.appInfo, () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    node: process.versions.node,
    userData: app.getPath('userData')
  }))

  /* ===== 设置 ===== */
  ipcMain.handle(IPC.settingsGet, () => getSettings())
  ipcMain.handle(IPC.settingsSave, (_event, patch: Partial<AppSettings>) => saveSettings(patch))

  /* ===== 企业网关：只暴露公开模型，不暴露厂商密钥 ===== */
  ipcMain.handle(IPC.providersList, () => providerCatalog(getSettings()))

  ipcMain.handle(
    IPC.authLogin,
    async (_event, payload: { username: string; password: string }): Promise<AuthSession> => {
      let res: Response
      try {
        res = await fetch(`${GATEWAY_ORIGIN}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: payload.username, password: payload.password })
        })
      } catch {
        throw new Error('无法连接企业网关，请确认 coza-gateway 已启动后重试')
      }
      if (!res.ok) throw new Error(await gatewayError(res, '登录失败'))
      const data = (await res.json()) as {
        token?: string
        user: AuthSession['user']
        expiresAt: number | null
      }
      if (!data.token || !data.user) throw new Error('网关登录响应不完整，请稍后重试')
      // JWT 只保存在主进程 safeStorage，绝不在 IPC 返回值中交给渲染层
      setGatewayToken(data.token)
      scheduleAuthExpiry(data.expiresAt)
      return { user: data.user, expiresAt: data.expiresAt }
    }
  )

  ipcMain.handle(IPC.authSession, async (): Promise<AuthSession | null> => {
    const token = getGatewayToken()
    if (!token) return null
    let res: Response
    try {
      res = await fetch(`${GATEWAY_ORIGIN}/api/auth/me`, {
        headers: { authorization: `Bearer ${token}` }
      })
    } catch {
      // 网络故障不代表登录失效：保留本地 Token，允许稍后重试恢复
      throw new Error('暂时无法连接企业网关，请检查服务后重试')
    }
    if (res.status === 401) {
      clearAuthSession('登录已过期，请重新登录')
      return null
    }
    if (!res.ok) throw new Error(await gatewayError(res, '登录状态校验失败'))
    const data = (await res.json()) as AuthSession
    scheduleAuthExpiry(data.expiresAt)
    return { user: data.user, expiresAt: data.expiresAt }
  })

  ipcMain.handle(IPC.authLogout, () => {
    clearAuthSession(undefined, false)
  })

  /* ===== 工作区 ===== */
  ipcMain.handle(IPC.workspacePick, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    // 弹系统目录选择框（必须在主进程调，渲染层没权限）
    const result = win
      ? await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: '选择主工作区' })
      : await dialog.showOpenDialog({ properties: ['openDirectory'], title: '选择主工作区' })
    if (result.canceled || !result.filePaths.length) return null
    const root = result.filePaths[0]
    saveSettings({ workspaceRoot: root })
    addRecentWorkspace(root)
    const name = root.split(/[\\/]/).filter(Boolean).pop() ?? root
    return { root, name }
  })
  ipcMain.handle(IPC.workspaceRecent, () => getRecentWorkspaces())

  /* ===== 工作区文件树（惰性列目录） ===== */
  ipcMain.handle(IPC.workspaceTree, async (_event, relPath: string): Promise<FileNode[]> => {
    const root = getSettings().workspaceRoot
    if (!root) throw new Error('尚未选择主工作区，请先选择主工作区')
    const target = resolve(root, String(relPath || '.'))
    const rel = relative(root, target)
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('路径越界')
    const entries = await fs.readdir(target, { withFileTypes: true })
    const nodes: FileNode[] = []
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name)) continue
      } else if (!entry.isFile()) {
        continue
      }
      nodes.push({
        name: entry.name,
        path: rel ? join(rel, entry.name) : entry.name,
        type: entry.isDirectory() ? 'dir' : 'file'
      })
    }
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    return nodes.slice(0, 400)
  })

  /* ===== 会话 ===== */
  ipcMain.handle(IPC.sessionsList, () => listSessions())
  ipcMain.handle(IPC.sessionCreate, () => createSession(getSettings()))
  ipcMain.handle(IPC.sessionGet, (_event, id: string) => getSession(id))
  ipcMain.handle(IPC.sessionDelete, (_event, id: string) => {
    // 删除时若有正在运行的任务，先中断它
    if (activeRun) {
      activeRun.controller.abort()
      activeRun = null
    }
    deleteSession(id)
    dropSummary(id)
    return listSessions()
  })
  ipcMain.handle(IPC.sessionRename, (_event, id: string, title: string) => renameSession(id, title))

  /* ===== 对话：发起一次 Agent 运行 ===== */
  ipcMain.handle(IPC.chatSend, (_event, payload: SendPayload) => {
    const session = getSession(payload.sessionId)
    if (!session) throw new Error('会话不存在，请新建会话')
    if (!payload.text.trim()) return { ok: false, error: '内容为空' }

    // 单会话单任务：新任务到来时先中断旧任务
    if (activeRun) {
      activeRun.controller.abort()
    }

    const runId = randomUUID()
    const controller = new AbortController()
    activeRun = { runId, controller }
    const settings = getSettings()

    // 异步执行，不阻塞 invoke 返回（渲染层靠事件流拿增量）
    // 长文本只传 attachmentPath，正文由主进程读取，避免超长 JSON 序列化
    void executeRun(runId, session, settings, payload.text, controller, payload.attachmentPath)
    return { ok: true, runId }
  })

  /* ===== 对话：中断当前生成 ===== */
  ipcMain.handle(IPC.chatAbort, () => {
    if (!activeRun) return false
    activeRun.controller.abort()
    activeRun = null
    return true
  })

  /* ===== 对话：长文本转存为本地附件 ===== */
  ipcMain.handle(IPC.chatStash, (_event, text: string) => {
    if (typeof text !== 'string' || !text.trim()) throw new Error('内容为空')
    const file = join(attachmentsDir(), `paste-${Date.now()}-${randomUUID().slice(0, 8)}.txt`)
    writeFileSync(file, text, 'utf-8')
    return { path: file, chars: text.length }
  })

  /* ===== MCP ===== */
  ipcMain.handle(IPC.mcpStatus, (): McpStatus[] => mcpManager.getStatuses())
  ipcMain.handle(IPC.mcpReload, (): Promise<McpStatus[]> => mcpManager.reload())

  /* ===== 企业知识库（服务端 RAG） ===== */
  ipcMain.handle(IPC.ragList, (): Promise<RagDocMeta[]> => listRagDocs())
  ipcMain.handle(IPC.ragImport, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: '选择要导入知识库的文档',
      properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
      filters: [
        {
          name: '文档（PDF 与文本）',
          extensions: ['md', 'markdown', 'txt', 'json', 'log', 'csv', 'ts', 'tsx', 'js', 'py', 'java', 'go', 'sql', 'pdf']
        }
      ]
    }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths.length) {
      return { ok: false, message: '已取消', docs: await listRagDocs() }
    }
    try {
      const { added, docs } = await uploadRagFiles(result.filePaths)
      return { ok: true, message: `已上传 ${added.length} 个文档`, docs }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        docs: await listRagDocs().catch(() => [])
      }
    }
  })
  ipcMain.handle(IPC.ragRemove, (_event, id: string) => removeRagDoc(id))
  ipcMain.handle(IPC.ragClear, () => clearRagDocs())

  /* ===== 长期记忆 ===== */
  ipcMain.handle(IPC.memoryGet, () => getMemory())
  ipcMain.handle(IPC.memorySave, (_event, text: string) => {
    saveMemory(String(text ?? ''))
    return true
  })
}
