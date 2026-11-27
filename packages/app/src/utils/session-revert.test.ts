import { describe, expect, test } from "bun:test"
import { isSessionBusyError, stageSessionRevert, type SessionRevertApi } from "./session-revert"

describe("session busy errors", () => {
  test("detects busy errors from http status and nested client payloads", () => {
    expect(isSessionBusyError({ status: 409 })).toBe(true)
    expect(isSessionBusyError(new Error("Session is busy: ses_1"))).toBe(true)
    expect(isSessionBusyError({ cause: { body: { _tag: "SessionBusyError" } } })).toBe(true)
    expect(isSessionBusyError({ error: { name: "SessionBusyError" } })).toBe(true)
    expect(isSessionBusyError(new Error("not found"))).toBe(false)
    expect(isSessionBusyError(undefined)).toBe(false)
  })
})

describe("session revert retry", () => {
  test("interrupts and retries when the server reports a busy session", async () => {
    let stages = 0
    let interrupts = 0
    const api = {
      interrupt: async () => {
        interrupts++
      },
      revert: {
        stage: async () => {
          stages++
          if (stages === 1) throw { status: 409 }
          return { ok: true }
        },
        clear: async () => ({ ok: true }),
      },
    } as unknown as SessionRevertApi

    const result = await stageSessionRevert(api, { sessionID: "ses_1", messageID: "msg_1" })
    expect(result).toBeDefined()
    expect(stages).toBe(2)
    expect(interrupts).toBe(1)
  })
})
