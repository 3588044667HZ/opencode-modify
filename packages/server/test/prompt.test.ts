import { describe, expect, test } from "bun:test"
import { promptInput } from "../src/prompt"

describe("promptInput", () => {
  test("maps app flat mentions to core prompt sources", () => {
    expect(
      promptInput({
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
      }),
    ).toEqual({
      text: "inspect @src/index.ts",
      files: [
        {
          uri: "file:///repo/src/index.ts",
          name: "index.ts",
          description: undefined,
          source: { start: 8, end: 20, text: "@src/index.ts" },
        },
      ],
      agents: [{ name: "explore", source: { start: 0, end: 7, text: "@explore" } }],
    })
  })
})
