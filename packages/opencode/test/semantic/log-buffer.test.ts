import { describe, expect, test } from "bun:test"
import { LogBuffer } from "../../src/semantic/log-buffer"

describe("semantic LogBuffer", () => {
  test("keeps recent lines and marks truncation", () => {
    let now = 100
    const buffer = new LogBuffer(3, () => now++)

    buffer.append("system", "start")
    buffer.append("stdout", "one")
    buffer.append("stderr", "two")
    buffer.append("system", "three")

    expect(buffer.snapshot()).toMatchObject({
      truncated: true,
      updatedAt: 103,
    })
    expect(buffer.snapshot().lines.map((line) => line.line)).toEqual(["one", "two", "three"])
    expect(buffer.snapshot().lines[2]).toMatchObject({ stream: "system", time: 103 })
  })

  test("truncates oversized individual lines", () => {
    const buffer = new LogBuffer(10, () => 1)
    buffer.append("stdout", "x".repeat(9_000))
    expect(buffer.snapshot().lines[0]?.line.endsWith(" [truncated]")).toBe(true)
  })
})