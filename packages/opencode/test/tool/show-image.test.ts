import { afterEach, describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Agent } from "../../src/agent/agent"
import { Truncate } from "@/tool/truncate"
import { Effect, Layer } from "effect"
import path from "path"
import { MessageID, SessionID } from "../../src/session/schema"
import { ShowImageTool } from "../../src/tool/show-image"
import type { Tool } from "../../src/tool/tool"
import { disposeAllInstances, provideInstance, testInstanceStoreLayer, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

afterEach(async () => {
  await disposeAllInstances()
})

const ctx: Tool.Context = {
  sessionID: SessionID.make("ses_show_image"),
  messageID: MessageID.make("msg_show_image"),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const it = testEffect(
  Layer.mergeAll(LayerNode.compile(LayerNode.group([Agent.node, FSUtil.node, CrossSpawnSpawner.node, Truncate.node])), testInstanceStoreLayer),
)

describe("show_image", () => {
  it.live("returns a renderable image attachment", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const fs = yield* FSUtil.Service
      const file = path.join(dir, "pixel.png")
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      )
      yield* fs.writeWithDirs(file, png)

      const info = yield* ShowImageTool
      const tool = yield* info.init()
      const result = yield* tool.execute({ filePath: file, caption: "pixel" }, ctx).pipe(provideInstance(dir))

      expect(result.output).toBe("pixel")
      expect(result.metadata).toMatchObject({ mime: "image/png", bytes: png.length, caption: "pixel" })
      expect(result.attachments).toHaveLength(1)
      expect(result.attachments?.[0]).toMatchObject({
        type: "file",
        mime: "image/png",
        filename: "pixel.png",
      })
      expect(result.attachments?.[0]?.url).toStartWith("data:image/png;base64,")
    }),
  )
})