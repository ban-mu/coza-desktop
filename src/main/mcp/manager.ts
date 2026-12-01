import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { McpConfig, McpStatus, McpToolInfo } from '@shared/types'
import { dataDir } from '../store'

interface McpSdkClient {
  connect(transport: unknown): Promise<void>
  listTools(): Promise<{
    tools: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>
  }>
  callTool(params: {
    name: string
    arguments?: Record<string, unknown>
  }): Promise<{ content?: Array<{ type: string; text?: string }>; isError?: boolean }>
  close(): Promise<void>
}

interface ServerTools {
  tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>
}

const EMPTY_CONFIG: McpConfig = { servers: {} }

export class McpManager {
  private clients = new Map<string, McpSdkClient>()
  private serverTools = new Map<string, ServerTools>()
  private statuses = new Map<string, McpStatus>()

  configPath(): string {
    return join(dataDir(), 'mcp.json')
  }

  readConfig(): McpConfig {
    const file = this.configPath()
    if (!existsSync(file)) {
      writeFileSync(file, JSON.stringify(EMPTY_CONFIG, null, 2), 'utf-8')
      return { ...EMPTY_CONFIG }
    }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf-8')) as McpConfig
      return { servers: parsed.servers ?? {} }
    } catch {
      return { ...EMPTY_CONFIG }
    }
  }

  getStatuses(): McpStatus[] {
    return [...this.statuses.values()]
  }

  allTools(): McpToolInfo[] {
    const list: McpToolInfo[] = []
    for (const [server, data] of this.serverTools) {
      for (const tool of data.tools) {
        list.push({ server, name: tool.name, description: tool.description })
      }
    }
    return list
  }

  toolSchema(server: string, name: string): Record<string, unknown> {
    const found = this.serverTools.get(server)?.tools.find((item) => item.name === name)
    return found?.inputSchema ?? { type: 'object', properties: {} }
  }

  async reload(): Promise<McpStatus[]> {
    await this.disposeAll()
    const config = this.readConfig()
    const entries = Object.entries(config.servers).filter(([, cfg]) => cfg.enabled !== false)

    await Promise.all(
      entries.map(async ([server, cfg]) => {
        this.statuses.set(server, { server, state: 'connecting', tools: [] })
        try {
          const sdk = (await import('@modelcontextprotocol/sdk/client/index.js')) as any
          const stdio = (await import('@modelcontextprotocol/sdk/client/stdio.js')) as any
          const client = new sdk.Client(
            { name: 'coast-desktop', version: '0.1.0' },
            { capabilities: {} }
          ) as McpSdkClient
          const env: Record<string, string> = {}
          for (const [key, value] of Object.entries({ ...process.env, ...(cfg.env ?? {}) })) {
            if (typeof value === 'string') env[key] = value
          }
          const transport = new stdio.StdioClientTransport({
            command: cfg.command,
            args: cfg.args ?? [],
            env
          })
          await client.connect(transport)
          const listed = await client.listTools()
          const tools = (listed.tools ?? []).map((tool: any) => ({
            name: tool.name,
            description: tool.description ?? '',
            inputSchema: tool.inputSchema ?? { type: 'object', properties: {} }
          }))
          this.clients.set(server, client)
          this.serverTools.set(server, { tools })
          this.statuses.set(server, {
            server,
            state: 'ready',
            tools: tools.map((tool: any) => ({
              server,
              name: tool.name,
              description: tool.description
            }))
          })
        } catch (error) {
          this.statuses.set(server, {
            server,
            state: 'error',
            message: error instanceof Error ? error.message : String(error),
            tools: []
          })
        }
      })
    )
    return this.getStatuses()
  }

  async callTool(server: string, name: string, args: Record<string, unknown>): Promise<string> {
    const client = this.clients.get(server)
    if (!client) throw new Error(`MCP 服务 ${server} 未连接`)
    const result = await client.callTool({ name, arguments: args })
    const text = (result.content ?? [])
      .map((item) => (item.type === 'text' ? item.text ?? '' : `[${item.type}]`))
      .join('\n')
    if (result.isError) throw new Error(text || 'MCP 工具返回错误')
    return text || '(无输出)'
  }

  async disposeAll(): Promise<void> {
    for (const client of this.clients.values()) {
      try {
        await client.close()
      } catch {
        /* ignore */
      }
    }
    this.clients.clear()
    this.serverTools.clear()
    this.statuses.clear()
  }
}

export const mcpManager = new McpManager()
