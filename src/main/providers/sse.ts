export interface SseMessage {
  event: string
  data: string
}

function parseFrame(raw: string): SseMessage | null {
  const lines = raw.split('\n')
  let event = ''
  const data: string[] = []
  for (const line of lines) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
  }
  if (!data.length) return null
  return { event, data: data.join('\n') }
}

export async function* iterateSSE(
  stream: ReadableStream<Uint8Array>
): AsyncGenerator<SseMessage> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      let index = buffer.indexOf('\n\n')
      while (index >= 0) {
        const frame = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const parsed = parseFrame(frame)
        if (parsed) yield parsed
        index = buffer.indexOf('\n\n')
      }
    }
    buffer += decoder.decode().replace(/\r\n/g, '\n')
    const tail = parseFrame(buffer)
    if (tail) yield tail
  } finally {
    reader.releaseLock()
  }
}

/** 把静态 SSE 文本按小块切片，用于本地 mock 供应商复用同一套解析逻辑。 */
export function sseStreamFromText(text: string, delayMs = 8): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const chunks: string[] = []
  for (let i = 0; i < text.length; i += 96) chunks.push(text.slice(i, i + 96))
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk))
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
      controller.close()
    }
  })
}

export function sseFrame(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}
