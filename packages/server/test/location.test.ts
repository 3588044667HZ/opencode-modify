import { describe, expect, test } from "bun:test"
import { normalizeDirectory } from "../src/location"

describe("normalizeDirectory", () => {
  test("normalizes the same directory to one location key", () => {
    if (process.platform !== "win32") {
      expect(normalizeDirectory("/repo/opencode/")).toBe("/repo/opencode/")
      return
    }
    expect(normalizeDirectory("F:/opencode-source")).toBe("F:\\opencode-source")
    expect(normalizeDirectory("F:\\opencode-source")).toBe("F:\\opencode-source")
  })
})
