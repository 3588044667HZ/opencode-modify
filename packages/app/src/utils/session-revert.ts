import type { CompatibleApi } from "./server-compat"

export type SessionRevertApi = Pick<CompatibleApi["session"], "interrupt" | "revert">

const RETRY_DELAYS = [200, 500, 1000]
const INTERRUPT_WAIT_MS = 1_500

export function isSessionBusyError(error: unknown): boolean {
  const pending: unknown[] = [error]
  const seen = new Set<unknown>()
  while (pending.length > 0) {
    const value = pending.pop()
    if (typeof value === "string") {
      if (/session is busy/i.test(value)) return true
      continue
    }
    if (!value || typeof value !== "object") continue
    if (seen.has(value)) continue
    seen.add(value)
    if (value instanceof Error) {
      if (/session is busy/i.test(value.message)) return true
      if (value.cause) pending.push(value.cause)
    }
    const record = Object.fromEntries(Object.entries(value))
    if (record._tag === "SessionBusyError" || record.name === "SessionBusyError") return true
    if (record.status === 409) return true
    if (typeof record.message === "string" && /session is busy/i.test(record.message)) return true
    for (const key of ["cause", "body", "data", "error", "response"]) {
      if (key in record) pending.push(record[key])
    }
  }
  return false
}

export async function interruptSession(api: SessionRevertApi, sessionID: string, timeoutMs = INTERRUPT_WAIT_MS) {
  await Promise.race([
    api.interrupt({ sessionID }).catch(() => {}),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ])
}

async function withBusyRetry<T>(run: () => Promise<T>, api: SessionRevertApi, sessionID: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (attempt >= RETRY_DELAYS.length || !isSessionBusyError(error)) throw error
      await interruptSession(api, sessionID)
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS[attempt]))
    }
  }
}

export function stageSessionRevert(api: SessionRevertApi, input: { sessionID: string; messageID: string }) {
  return withBusyRetry(() => api.revert.stage(input), api, input.sessionID)
}

export function clearSessionRevert(api: SessionRevertApi, input: { sessionID: string }) {
  return withBusyRetry(() => api.revert.clear(input), api, input.sessionID)
}
