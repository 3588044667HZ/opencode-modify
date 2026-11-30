import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { PromptRequest } from "../src/groups/session"

describe("session prompt request", () => {
  test("accepts the flat payload sent by the current app client", () => {
    const input = {
      text: "inspect @src/index.ts",
      files: [
        {
          uri: "file:///repo/src/index.ts",
          name: "index.ts",
          mention: { start: 8, end: 20, text: "@src/index.ts" },
        },
      ],
      agents: [
        {
          name: "explore",
          mention: { start: 0, end: 7, text: "@explore" },
        },
      ],
      delivery: "steer" as const,
    }

    expect(Schema.decodeUnknownSync(PromptRequest)(input)).toEqual(input)
  })
})
