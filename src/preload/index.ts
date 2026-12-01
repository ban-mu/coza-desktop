/**
 * Preload 脚本
 *
 * 位置：渲染进程加载页面前执行，是唯一能同时访问 DOM 和 Node API 的地方。
 * 作用：把主进程的能力经过白名单包装后，通过 contextBridge 暴露给渲染进程，
 *      渲染进程只能调用 `window.coast.*`，不能直接 require('fs') 等。
 *
 * 安全设计：
 *   - contextIsolation: true → 渲染进程的 JS 拿不到 preload 的作用域。
 *   - 只暴露具体方法，不暴露 ipcRenderer 本体（否则等于把整个主进程送出去）。
 *   - 通道名来自 shared/ipc.ts，保证和主进程一致。
 */
import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc'
import type { CoastApi } from '@shared/api'
import type { AgentEvent, ApprovalRequest } from '@shared/types'

/**
 * 事件订阅封装：给 ipcRenderer.on 套一层，
 * 返回一个 unsubscribe 函数，方便 React useEffect 清理。
 */
function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: unknown, payload: T): void => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

/**
 * 暴露给渲染进程的 API 对象（window.coast）。
 * 每个方法最终都走 ipcRenderer.invoke（请求-响应）或 subscribe（事件订阅）。
 */
const api: CoastApi = {
  /* ===== 窗口控制 ===== */
  window: {
    minimize: () => ipcRenderer.invoke(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.invoke(IPC.windowToggleMaximize),
    close: () => ipcRenderer.invoke(IPC.windowClose),
    state: () => ipcRenderer.invoke(IPC.windowState)
  },

  /* ===== 应用信息 ===== */
  app: {
    info: () => ipcRenderer.invoke(IPC.appInfo)
  },

  /* ===== 设置 ===== */
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    save: (patch) => ipcRenderer.invoke(IPC.settingsSave, patch)
  },

  /* ===== 密钥 ===== */
  secrets: {
    set: (providerId, apiKey) => ipcRenderer.invoke(IPC.secretSet, providerId, apiKey),
    state: () => ipcRenderer.invoke(IPC.secretState)
  },

  /* ===== 供应商 ===== */
  providers: {
    list: () => ipcRenderer.invoke(IPC.providersList)
  },

  /* ===== 企业网关 ===== */
  gateway: {
    login: (payload) => ipcRenderer.invoke(IPC.gatewayLogin, payload)
  },

  /* ===== 工作区 ===== */
  workspace: {
    pick: () => ipcRenderer.invoke(IPC.workspacePick),
    recent: () => ipcRenderer.invoke(IPC.workspaceRecent),
    tree: (relPath) => ipcRenderer.invoke(IPC.workspaceTree, relPath)
  },

  /* ===== 会话 ===== */
  sessions: {
    list: () => ipcRenderer.invoke(IPC.sessionsList),
    create: () => ipcRenderer.invoke(IPC.sessionCreate),
    get: (id) => ipcRenderer.invoke(IPC.sessionGet, id),
    remove: (id) => ipcRenderer.invoke(IPC.sessionDelete, id),
    rename: (id, title) => ipcRenderer.invoke(IPC.sessionRename, id, title)
  },

  /* ===== 对话 ===== */
  chat: {
    send: (sessionId, text, attachmentPath) =>
      ipcRenderer.invoke(IPC.chatSend, { sessionId, text, attachmentPath }),
    abort: () => ipcRenderer.invoke(IPC.chatAbort),
    // 长文本转存为本地临时附件，只传路径给主进程
    stash: (text) => ipcRenderer.invoke(IPC.chatStash, text),
    // 流式输出事件（token 增量、工具调用、运行状态）
    onEvent: (listener) => subscribe<AgentEvent>(IPC.chatEvent, listener)
  },

  /* ===== 审批 ===== */
  approval: {
    respond: (id, approved) => ipcRenderer.invoke(IPC.approvalRespond, id, approved),
    // 主进程推来的工具审批请求
    onRequest: (listener) => subscribe<ApprovalRequest>(IPC.approvalRequest, listener)
  },

  /* ===== MCP ===== */
  mcp: {
    status: () => ipcRenderer.invoke(IPC.mcpStatus),
    reload: () => ipcRenderer.invoke(IPC.mcpReload)
  },

  /* ===== 本地知识库（RAG） ===== */
  rag: {
    list: () => ipcRenderer.invoke(IPC.ragList),
    import: () => ipcRenderer.invoke(IPC.ragImport),
    remove: (id) => ipcRenderer.invoke(IPC.ragRemove, id),
    clear: () => ipcRenderer.invoke(IPC.ragClear)
  },

  /* ===== 长期记忆 ===== */
  memory: {
    get: () => ipcRenderer.invoke(IPC.memoryGet),
    save: (text) => ipcRenderer.invoke(IPC.memorySave, text)
  }
}

/** 把 api 挂到 window.coast，渲染进程即可通过 window.coast.xxx 调用 */
contextBridge.exposeInMainWorld('coast', api)
