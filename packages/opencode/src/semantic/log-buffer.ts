export const LogStreams = ["stdout", "stderr", "system"] as const
export type LogStream = (typeof LogStreams)[number]

export type LogLine = {
  readonly time: number
  readonly stream: LogStream
  readonly line: string
}

export type LogSnapshot = {
  readonly lines: LogLine[]
  readonly truncated: boolean
  readonly updatedAt: number
}

const DEFAULT_MAX_LINES = 400
const DEFAULT_VISIBLE_LINES = 200
const MAX_LINE_LENGTH = 8_000

export class LogBuffer {
  private lines: LogLine[] = []
  private dropped = 0
  private updatedAt = 0

  constructor(
    private readonly maxLines = DEFAULT_MAX_LINES,
    private readonly now: () => number = Date.now,
  ) {}

  append(stream: LogStream, line: string) {
    const value = line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH)} [truncated]` : line
    const time = this.now()
    this.lines.push({ time, stream, line: value })
    this.updatedAt = time
    while (this.lines.length > this.maxLines) {
      this.lines.shift()
      this.dropped++
    }
  }

  snapshot(limit = DEFAULT_VISIBLE_LINES): LogSnapshot {
    const visible = Math.max(0, Math.min(limit, this.lines.length))
    return {
      lines: visible === 0 ? [] : this.lines.slice(-visible),
      truncated: this.dropped > 0 || visible < this.lines.length,
      updatedAt: this.updatedAt,
    }
  }
}