import { afterEach, describe, expect } from "bun:test"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Effect, Layer } from "effect"
import { HttpClientResponse } from "effect/unstable/http"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceStore } from "@/project/instance-store"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { httpApiLayer, requestInDirectory } from "./httpapi-layer"

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

const noopBootstrap = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))
const testInstanceStore = AppNodeBuilder.build(InstanceStore.node, [[InstanceStore.bootstrapNode, noopBootstrap]])
const it = testEffect(
  Layer.mergeAll(AppNodeBuilder.build(LayerNode.group([FSUtil.node, Database.node])), testInstanceStore, httpApiLayer),
)

function json<T>(response: HttpClientResponse.HttpClientResponse) {
  return response.json.pipe(Effect.map((value) => value as T))
}

describe("project directories from sessions", () => {
  it.instance(
    "returns active non-git session directories for the global project",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const created = yield* requestInDirectory("/session", test.directory, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        })
        expect(created.status).toBe(200)

        const response = yield* requestInDirectory("/project/global/directories", test.directory)
        expect(response.status).toBe(200)
        expect(yield* json<Array<{ directory: string }>>(response)).toContainEqual({
          directory: test.directory,
        })

        const registered = `${test.directory}-registered`
        const register = yield* requestInDirectory("/project/global/directories", test.directory, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ directory: registered }),
        })
        expect(register.status).toBe(200)
        expect(yield* json<boolean>(register)).toBe(true)
        expect(yield* json<Array<{ directory: string; type?: string }>>(yield* requestInDirectory("/project/global/directories", test.directory))).toContainEqual({
          directory: registered,
          type: "registered",
        })

        const removed = yield* requestInDirectory("/project/global/directories", test.directory, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ directory: registered }),
        })
        expect(removed.status).toBe(200)
        expect(yield* json<boolean>(removed)).toBe(true)
        expect(yield* json<Array<{ directory: string }>>(yield* requestInDirectory("/project/global/directories", test.directory))).not.toContainEqual({
          directory: registered,
        })
      }),
    { git: false },
  )
})