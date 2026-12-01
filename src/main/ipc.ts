/**
 * 主进程 IPC 注册 + Agent 运行编排
 *
 * 职责（两层）：
 *   1. 协议层：用 ipcMain.handle 注册所有渲染进程可调用的接口，
 *      和 preload / shared/ipc.ts 三方对齐。
 *   2. 编排层：chat:send 触发后，负责供应商解析、工具组装、Agent 循环执行、
 *      流式事件推送、审批桥接、运行中断。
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
  ApprovalRequest,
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
import { getApiKey, hasApiKey, setApiKey } from './secrets'
import { providerCatalog, createProvider, findProviderInfo, routeModel } from './providers'
import { ApprovalBroker } from './agent/approval'
import { BUILTIN_TOOLS, IGNORED_DIRS, type AgentTool } from './agent/tools'
import { runAgentTurn } from './agent/loop'
import { dropSummary } from './agent/context'
import { runClaudeCliTurn } from './agent/claudeCli'
import { mcpManager } from './mcp/manager'
import { clearDocs, listDocs, removeDoc } from './rag/store'
import { importDocuments, retrieveContext } from './rag/service'

/** 当前正在运行的 Agent 任务（单会话单任务，新任务会中断旧任务） */
let activeRun: { runId: string; controller: AbortController } | null = null

/** 向所有窗口广播事件（流式 token、审批请求等） */
function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.send(channel, payload)
  }
}

/**
 * 审批桥：主进程需要用户决策时，broadcast 审批请求并挂起等待，
 * 渲染层调 approval:respond 后 resolve。带超时兜底。
 */
const approvalBroker = new ApprovalBroker((request: ApprovalRequest) =>
  broadcast(IPC.approvalRequest, request)
)

/**
 * 把 MCP 管理器里的所有工具包装成 Agent 可用的工具。
 * 工具名格式：mcp__<server>__<tool>，强制走审批。
 */
function mcpAgentTools(): AgentTool[] {
  return mcpManager.allTools().map((info) => {
    const name = `mcp__${info.server}__${info.name}`
    return {
      risk: 'medium',
      requiresApproval: true,
      spec: {
        name,
        description: `[MCP/${info.server}] ${info.description || info.name}`,
        inputSchema: mcpManager.toolSchema(info.server, info.name)
      },
      run: async (args, ctx) => {
        // MCP 工具调用前必须经用户审批
        const approved = await ctx.requestApproval({
          tool: name,
          title: `调用 MCP 工具 ${info.server}/${info.name}`,
          detail: JSON.stringify(args ?? {}, null, 2),
          risk: 'medium',
          cwd: ctx.workspaceRoot ?? undefined
        })
        if (!approved) return '用户拒绝了本次 MCP 工具调用。'
        return mcpManager.callTool(info.server, info.name, args ?? {})
      }
    }
  })
}

/**
 * 解析本次对话用哪个供应商/模型/Key。
 * - providerId === 'auto'：走 routeModel 按任务文本自动选。
 * - 手动指定：直接用 settings 里的 providerId，没配 Key 时抛错让渲染层提示。
 */
function resolveProvider(settings: AppSettings, text: string) {
  if (settings.providerId === 'auto') {
    const decision = routeModel(settings, text, hasApiKey)
    const info = findProviderInfo(settings, decision.providerId)
    if (!info) throw new Error(`未找到供应商 ${decision.providerId}`)
    return {
      info,
      model: decision.model,
      apiKey: getApiKey(info.id),
      reason: decision.reason
    }
  }

  const info = findProviderInfo(settings, settings.providerId)
  if (!info) throw new Error(`未找到供应商 ${settings.providerId}`)
  const apiKey = getApiKey(info.id)
  if (info.needsKey && !apiKey) {
    throw new Error(`请先在设置中填写「${info.label}」的 API Key，或切换到本地 Mock 供应商。`)
  }
  const model =
    settings.model && settings.model !== 'auto' && info.models.includes(settings.model)
      ? settings.model
      : info.models[0]
  return { info, model, apiKey, reason: '手动指定模型' }
}

/**
 * 执行一次完整的 Agent 回合。
 * 两条分支：
 *   - agentKernel === 'claude-code-cli'：调用本地 Claude Code CLI 子进程。
 *   - 否则：内置 ReAct 循环（支持工具调用 + 审批 + MCP）。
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

    // 分支一：Claude Code CLI 内核
    if (settings.agentKernel === 'claude-code-cli') {
      emit({
        type: 'run:start',
        runId,
        sessionId: session.id,
        providerId: 'claude-code-cli',
        model: settings.claudeCliPath || 'claude'
      })
      await runClaudeCliTurn(
        {
          runId,
          session,
          cliPath: settings.claudeCliPath,
          workspaceRoot: session.workspaceRoot,
          emit,
          save,
          abort: controller
        },
        text
      )
      return
    }

    // 分支二：内置 ReAct 循环
    const resolved = resolveProvider(settings, text)
    const provider = createProvider(resolved.info)
    emit({
      type: 'run:start',
      runId,
      sessionId: session.id,
      providerId: resolved.info.id,
      model: resolved.model
    })

    // 轻量 RAG：检索失败（未配 Key / 网络异常）不阻断对话，静默降级
    let ragContext = ''
    if (settings.ragEnabled) {
      try {
        ragContext = await retrieveContext(text)
      } catch {
        ragContext = ''
      }
    }

    await runAgentTurn(
      {
        runId,
        session,
        settings,
        provider,
        providerId: resolved.info.id,
        model: resolved.model,
        apiKey: resolved.apiKey,
        tools: [...BUILTIN_TOOLS, ...mcpAgentTools()], // 内置工具 + MCP 工具
        memory: getMemory(),
        ragContext,
        emit,
        save,
        abort: controller,
        requestApproval: (input) => approvalBroker.request(runId, input)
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

  /* ===== 密钥 ===== */
  ipcMain.handle(IPC.secretSet, (_event, providerId: string, apiKey: string) => {
    setApiKey(providerId, apiKey)
    return true
  })
  ipcMain.handle(IPC.secretState, () => {
    const state: Record<string, boolean> = {}
    for (const info of providerCatalog(getSettings())) {
      // 只返回是否已配置，不返回 Key 明文
      state[info.id] = info.needsKey ? hasApiKey(info.id) : true
    }
    return state
  })

  /* ===== 供应商 ===== */
  ipcMain.handle(IPC.providersList, () => providerCatalog(getSettings()))

  /* ===== 企业网关 / AI 服务登录 ===== */
  ipcMain.handle(
    IPC.gatewayLogin,
    async (
      _event,
      payload: { providerId?: string; baseURL: string; username: string; password: string }
    ) => {
      const origin = new URL(payload.baseURL).origin
      const res = await fetch(`${origin}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: payload.username, password: payload.password })
      })
      const text = await res.text()
      if (!res.ok) {
        let message = `登录失败：HTTP ${res.status}`
        try {
          const body = JSON.parse(text) as { detail?: string; error?: { message?: string } }
          message = body.detail || body.error?.message || message
        } catch {
          /* 保持默认文案 */
        }
        throw new Error(message)
      }
      const data = JSON.parse(text) as {
        token: string
        user: { username: string; displayName: string; role: string; tokenQuota: number; tokensUsed: number }
      }
      // JWT 只落在主进程（safeStorage 加密），渲染层只能拿到用户信息
      setApiKey(payload.providerId || 'gateway', data.token)
      return { user: data.user }
    }
  )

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
      approvalBroker.cancelRun(activeRun.runId)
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
      approvalBroker.cancelRun(activeRun.runId)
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
    approvalBroker.cancelRun(activeRun.runId)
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

  /* ===== 审批：用户回传结果 ===== */
  ipcMain.handle(IPC.approvalRespond, (_event, id: string, approved: boolean) => {
    approvalBroker.respond(id, approved)
  })

  /* ===== MCP ===== */
  ipcMain.handle(IPC.mcpStatus, (): McpStatus[] => mcpManager.getStatuses())
  ipcMain.handle(IPC.mcpReload, (): Promise<McpStatus[]> => mcpManager.reload())

  /* ===== 本地知识库（RAG） ===== */
  ipcMain.handle(IPC.ragList, (): RagDocMeta[] => listDocs())
  ipcMain.handle(IPC.ragImport, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: '选择要导入知识库的文档',
      properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
      filters: [
        {
          name: '文本类文档',
          extensions: ['md', 'markdown', 'txt', 'json', 'log', 'csv', 'ts', 'tsx', 'js', 'py', 'java', 'go', 'sql']
        }
      ]
    }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths.length) {
      return { ok: false, message: '已取消', docs: listDocs() }
    }
    try {
      const added = await importDocuments(result.filePaths)
      return { ok: true, message: `已导入 ${added.length} 个文档`, docs: listDocs() }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        docs: listDocs()
      }
    }
  })
  ipcMain.handle(IPC.ragRemove, (_event, id: string) => removeDoc(id))
  ipcMain.handle(IPC.ragClear, () => clearDocs())

  /* ===== 长期记忆 ===== */
  ipcMain.handle(IPC.memoryGet, () => getMemory())
  ipcMain.handle(IPC.memorySave, (_event, text: string) => {
    saveMemory(String(text ?? ''))
    return true
  })
}
