import { Database } from "@opencode-ai/core/database/database"
import { Location } from "@opencode-ai/core/location"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { ProjectDirectoryTable } from "@opencode-ai/core/project/sql"
import { asc, desc, eq } from "drizzle-orm"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { Api } from "../api"

export const ProjectHandler = HttpApiBuilder.group(Api, "server.project", (handlers) =>
  Effect.succeed(
    handlers
      .handle(
        "project.list",
        Effect.fn(function* () {
          const database = yield* Database.Service
          const location = yield* Location.Service
          const rows = yield* database.db
            .select()
            .from(ProjectTable)
            .orderBy(asc(ProjectTable.time_created), asc(ProjectTable.id))
            .all()
            .pipe(Effect.orDie)
          const projects = rows.map(projectFromRow)
          if (projects.some((item) => item.id === location.project.id)) return projects
          return [...projects, currentProject(location)]
        }),
      )
      .handle(
        "project.current",
        Effect.fn(function* () {
          const location = yield* Location.Service
          return { id: location.project.id, directory: location.project.directory }
        }),
      )
      .handle(
        "project.directories",
        Effect.fn(function* (ctx) {
          const database = yield* Database.Service
          const rows = yield* database.db
            .select({
              directory: ProjectDirectoryTable.directory,
              strategy: ProjectDirectoryTable.strategy,
            })
            .from(ProjectDirectoryTable)
            .where(eq(ProjectDirectoryTable.project_id, ctx.params.projectID))
            .orderBy(desc(ProjectDirectoryTable.time_created), asc(ProjectDirectoryTable.directory))
            .all()
            .pipe(Effect.orDie)
          return rows.map((row) => ({
            directory: row.directory,
            strategy: row.strategy ?? undefined,
          }))
        }),
      ),
  ),
)

function projectFromRow(row: typeof ProjectTable.$inferSelect) {
  return {
    id: row.id,
    worktree: row.worktree,
    vcs: row.vcs === "git" ? ("git" as const) : undefined,
    name: row.name ?? undefined,
    icon:
      row.icon_url || row.icon_url_override || row.icon_color
        ? {
            url: row.icon_url ?? undefined,
            override: row.icon_url_override ?? undefined,
            color: row.icon_color ?? undefined,
          }
        : undefined,
    commands: row.commands ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      initialized: row.time_initialized ?? undefined,
    },
    sandboxes: row.sandboxes,
  }
}

function currentProject(location: Location.Interface) {
  return {
    id: location.project.id,
    worktree: location.project.directory,
    vcs: location.vcs?.type,
    sandboxes: location.directory === location.project.directory ? [] : [location.directory],
    time: { created: Date.now(), updated: Date.now() },
  }
}
