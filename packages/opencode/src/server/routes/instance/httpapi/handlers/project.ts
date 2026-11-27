import * as InstanceState from "@/effect/instance-state"
import { and, eq, isNull, ne } from "drizzle-orm"
import path from "node:path"
import { Database } from "@opencode-ai/core/database/database"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { ProjectDirectories } from "@opencode-ai/core/project/directories"
import { Project } from "@/project/project"
import { ProjectV2 } from "@opencode-ai/core/project"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { ProjectNotFoundError } from "../errors"
import { markInstanceForReload } from "../lifecycle"

export const projectHandlers = HttpApiBuilder.group(InstanceHttpApi, "project", (handlers) =>
  Effect.gen(function* () {
    const svc = yield* Project.Service
    const project = yield* ProjectV2.Service
    const database = yield* Database.Service
    const projectDirectories = yield* ProjectDirectories.Service

    const list = Effect.fn("ProjectHttpApi.list")(function* () {
      return yield* svc.list()
    })

    const current = Effect.fn("ProjectHttpApi.current")(function* () {
      return (yield* InstanceState.context).project
    })

    const initGit = Effect.fn("ProjectHttpApi.initGit")(function* () {
      const ctx = yield* InstanceState.context
      const next = yield* svc.initGit({ directory: ctx.directory, project: ctx.project })
      if (next.id === ctx.project.id && next.vcs === ctx.project.vcs && next.worktree === ctx.project.worktree)
        return next
      yield* markInstanceForReload(ctx, {
        directory: ctx.directory,
        worktree: ctx.directory,
        project: next,
      })
      return next
    })

    const update = Effect.fn("ProjectHttpApi.update")(function* (ctx: {
      params: { projectID: ProjectV2.ID }
      payload: Project.UpdatePayload
    }) {
      return yield* svc.update({ ...ctx.payload, projectID: ctx.params.projectID }).pipe(
        Effect.catchTag("Project.NotFoundError", (error) =>
          Effect.fail(
            new ProjectNotFoundError({
              projectID: error.projectID,
              message: `Project not found: ${error.projectID}`,
            }),
          ),
        ),
      )
    })

    const directories = Effect.fn("ProjectHttpApi.directories")(function* (ctx: {
      params: { projectID: ProjectV2.ID }
    }) {
      const stored = yield* project.directories({ projectID: ctx.params.projectID })
      if (ctx.params.projectID !== ProjectV2.ID.global) return stored

      const rows = yield* database.db
        .select({
          directory: SessionTable.directory,
          updated: SessionTable.time_updated,
        })
        .from(SessionTable)
        .where(
          and(
            eq(SessionTable.project_id, ctx.params.projectID),
            isNull(SessionTable.time_archived),
            ne(SessionTable.directory, ""),
          ),
        )
        .all()
        .pipe(Effect.orDie)

      const seen = new Set(stored.map((item) => directoryKey(item.directory)))
      const recent = new Map<string, { directory: AbsolutePath; updated: number }>()
      for (const row of rows) {
        const key = directoryKey(row.directory)
        if (seen.has(key)) continue
        const previous = recent.get(key)
        if (!previous || row.updated > previous.updated)
          recent.set(key, { directory: AbsolutePath.make(row.directory), updated: row.updated })
      }

      return [
        ...Array.from(recent.values())
          .sort((left, right) => right.updated - left.updated)
          .map((item) => ({ directory: item.directory })),
        ...stored,
      ]
    })

    const registerDirectory = Effect.fn("ProjectHttpApi.registerDirectory")(function* (ctx: {
      params: { projectID: ProjectV2.ID }
      payload: { directory: AbsolutePath }
    }) {
      return yield* projectDirectories.create({
        projectID: ctx.params.projectID,
        directory: ctx.payload.directory,
        type: "registered",
      })
    })

    const removeDirectory = Effect.fn("ProjectHttpApi.removeDirectory")(function* (ctx: {
      params: { projectID: ProjectV2.ID }
      payload: { directory: AbsolutePath }
    }) {
      return yield* projectDirectories.remove({
        projectID: ctx.params.projectID,
        directory: ctx.payload.directory,
        type: "registered",
      })
    })

    return handlers
      .handle("list", list)
      .handle("current", current)
      .handle("initGit", initGit)
      .handle("update", update)
      .handle("directories", directories)
      .handle("registerDirectory", registerDirectory)
      .handle("removeDirectory", removeDirectory)
  }),
)

function directoryKey(directory: string) {
  const normalized = path.normalize(directory)
  return process.platform === "win32" ? normalized.toLowerCase() : normalized
}
