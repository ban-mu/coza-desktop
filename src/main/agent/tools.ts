import { exec } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'
import type { ApprovalRequest } from '@shared/types'
import type { ProviderTool } from '../providers/types'

export interface ToolContext {
  workspaceRoot: string | null
  runId: string
  signal: AbortSignal
  requestApproval(input: Omit<ApprovalRequest, 'id' | 'runId'>): Promise<boolean>
}

export interface AgentTool {
  spec: ProviderTool
  risk: 'low' | 'medium' | 'high'
  requiresApproval: boolean
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<string>
}

export const IGNORED_DIRS = new Set([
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

function requireRoot(ctx: ToolContext): string {
  if (!ctx.workspaceRoot) throw new Error('尚未选择主工作区，请先在输入框下方选择工作区')
  return ctx.workspaceRoot
}

function safeResolve(root: string, input: string): string {
  const target = isAbsolute(input) ? normalize(input) : resolve(root, input)
  const rel = relative(root, target)
  if (rel === '') return target
  if (rel.startsWith('..') || rel.includes(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`路径越界：${input} 不在主工作区内`)
  }
  return target
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(Math.max(Math.trunc(num), min), max)
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size}B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)}KB`
  return `${(size / 1024 / 1024).toFixed(1)}MB`
}

async function walk(
  dir: string,
  visit: (file: string) => Promise<boolean>,
  depth = 0,
  counter = { files: 0 }
): Promise<void> {
  if (counter.files > 3000) return
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (counter.files > 3000) return
    if (entry.name.startsWith('.') && entry.isDirectory()) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue
      if (depth >= 8) continue
      await walk(full, visit, depth + 1, counter)
    } else if (entry.isFile()) {
      counter.files += 1
      const stop = await visit(full)
      if (stop) return
    }
  }
}

const listDir: AgentTool = {
  risk: 'low',
  requiresApproval: false,
  spec: {
    name: 'list_dir',
    description: '列出工作区内某个目录的文件与子目录（默认顶层）。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作区的目录路径，默认 "."' },
        limit: { type: 'number', description: '最多返回条目数，默认 200' }
      }
    }
  },
  async run(args, ctx) {
    const root = requireRoot(ctx)
    const target = safeResolve(root, String(args.path ?? '.'))
    const limit = clampNumber(args.limit, 200, 1, 500)
    const entries = await fs.readdir(target, { withFileTypes: true })
    const rows: string[] = []
    const dirs = entries.filter((item) => item.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))
    const files = entries.filter((item) => item.isFile()).sort((a, b) => a.name.localeCompare(b.name))
    for (const dir of dirs) {
      if (rows.length >= limit) break
      rows.push(`${dir.name}/`)
    }
    for (const file of files) {
      if (rows.length >= limit) break
      const stat = await fs.stat(join(target, file.name))
      rows.push(`${file.name}  (${formatBytes(stat.size)})`)
    }
    const rel = relative(root, target) || '.'
    return `目录 ${rel} 共 ${entries.length} 项：\n${rows.join('\n') || '(空目录)'}`
  }
}

const readFile: AgentTool = {
  risk: 'low',
  requiresApproval: false,
  spec: {
    name: 'read_file',
    description: '读取工作区内文本文件内容，带行号，超过 20 万字符会截断。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作区的文件路径' },
        offset: { type: 'number', description: '起始行，从 1 开始' },
        limit: { type: 'number', description: '最多读取行数，默认 2000' }
      },
      required: ['path']
    }
  },
  async run(args, ctx) {
    const root = requireRoot(ctx)
    const target = safeResolve(root, String(args.path ?? ''))
    const stat = await fs.stat(target)
    if (stat.size > 2 * 1024 * 1024) throw new Error(`文件过大（${formatBytes(stat.size)}），超出读取上限`)
    const raw = await fs.readFile(target, 'utf-8')
    const offset = clampNumber(args.offset, 1, 1, Number.MAX_SAFE_INTEGER)
    const limit = clampNumber(args.limit, 2000, 1, 4000)
    const lines = raw.split('\n').slice(offset - 1, offset - 1 + limit)
    const numbered = lines.map((line, index) => `${offset + index}\t${line}`).join('\n')
    const truncated = raw.split('\n').length > offset - 1 + limit
    return `文件 ${relative(root, target)}（${lines.length} 行${truncated ? '，已截断' : ''}）：\n${numbered}`
  }
}

const writeFile: AgentTool = {
  risk: 'medium',
  requiresApproval: true,
  spec: {
    name: 'write_file',
    description: '在工作区内创建或覆盖写入文本文件（会先请求用户审批）。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作区的文件路径' },
        content: { type: 'string', description: '完整文件内容' }
      },
      required: ['path', 'content']
    }
  },
  async run(args, ctx) {
    const root = requireRoot(ctx)
    const target = safeResolve(root, String(args.path ?? ''))
    const content = String(args.content ?? '')
    const approved = await ctx.requestApproval({
      tool: 'write_file',
      title: `写入文件 ${relative(root, target)}`,
      detail: content.length > 1200 ? `${content.slice(0, 1200)}\n…（共 ${content.length} 字符）` : content,
      risk: 'medium',
      cwd: root
    })
    if (!approved) return '用户拒绝了本次写入操作。'
    await fs.mkdir(join(target, '..'), { recursive: true })
    await fs.writeFile(target, content, 'utf-8')
    return `已写入 ${relative(root, target)}（${content.length} 字符）`
  }
}

const searchText: AgentTool = {
  risk: 'low',
  requiresApproval: false,
  spec: {
    name: 'search_text',
    description: '在工作区内按关键字搜索文本（最多返回 100 条命中）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '要搜索的关键字或正则片段' },
        limit: { type: 'number', description: '最多命中数，默认 80' }
      },
      required: ['query']
    }
  },
  async run(args, ctx) {
    const root = requireRoot(ctx)
    const query = String(args.query ?? '')
    if (!query) throw new Error('query 不能为空')
    const limit = clampNumber(args.limit, 80, 1, 100)
    const hits: string[] = []
    await walk(root, async (file) => {
      let content = ''
      try {
        const stat = await fs.stat(file)
        if (stat.size > 512 * 1024) return false
        content = await fs.readFile(file, 'utf-8')
      } catch {
        return false
      }
      if (!content.includes(query)) return false
      const lines = content.split('\n')
      for (let i = 0; i < lines.length; i += 1) {
        if (!lines[i].includes(query)) continue
        hits.push(`${relative(root, file)}:${i + 1}: ${lines[i].trim().slice(0, 200)}`)
        if (hits.length >= limit) return true
      }
      return false
    })
    return hits.length ? hits.join('\n') : `未找到包含「${query}」的内容`
  }
}

const runCommand: AgentTool = {
  risk: 'high',
  requiresApproval: true,
  spec: {
    name: 'run_command',
    description: '在主工作区目录执行一条 shell 命令（会先请求用户审批，默认 60 秒超时）。',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的命令' },
        timeoutMs: { type: 'number', description: '超时毫秒数，默认 60000' }
      },
      required: ['command']
    }
  },
  async run(args, ctx) {
    const root = requireRoot(ctx)
    const command = String(args.command ?? '').trim()
    if (!command) throw new Error('command 不能为空')
    const timeout = clampNumber(args.timeoutMs, 60000, 1000, 300000)
    const approved = await ctx.requestApproval({
      tool: 'run_command',
      title: '执行命令',
      detail: command,
      risk: 'high',
      cwd: root
    })
    if (!approved) return '用户拒绝了本次命令执行。'
    return new Promise<string>((resolvePromise, rejectPromise) => {
      exec(
        command,
        { cwd: root, timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
        (error, stdout, stderr) => {
          if (ctx.signal.aborted) {
            rejectPromise(new Error('已取消'))
            return
          }
          const output = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n')
          const clipped = output.length > 6000 ? `${output.slice(0, 6000)}\n…（输出已截断）` : output
          if (error && !output) {
            rejectPromise(new Error(error.message))
            return
          }
          resolvePromise(`$ ${command}\n${clipped || '(无输出)'}${error ? `\n(exit ${error.code ?? 'error'})` : ''}`)
        }
      )
    })
  }
}

export const PLAN_APPROVED = '用户已确认执行计划，可以继续。'
export const PLAN_REJECTED = '用户拒绝了该执行计划，请停止执行并询问用户。'

/**
 * Plan 模式的落地工具：先把计划原文抛给用户审批，
 * 审批通过才允许后续修改类工具执行（由 loop.ts 统一拦截）。
 */
const proposePlan: AgentTool = {
  risk: 'low',
  requiresApproval: false,
  spec: {
    name: 'propose_plan',
    description:
      'Plan 模式下提交执行计划：把将要执行的步骤、涉及文件与风险列清楚，等待用户确认后再动手修改。',
    inputSchema: {
      type: 'object',
      properties: {
        plan: { type: 'string', description: '结构化的执行计划（步骤、涉及文件、预期改动）' }
      },
      required: ['plan']
    }
  },
  async run(args, ctx) {
    const plan = String(args.plan ?? '').trim()
    if (!plan) throw new Error('plan 不能为空')
    const approved = await ctx.requestApproval({
      tool: 'propose_plan',
      title: '执行计划确认',
      detail: plan,
      risk: 'medium',
      cwd: ctx.workspaceRoot ?? undefined
    })
    return approved ? PLAN_APPROVED : PLAN_REJECTED
  }
}

export const BUILTIN_TOOLS: AgentTool[] = [
  listDir,
  readFile,
  writeFile,
  searchText,
  runCommand,
  proposePlan
]
