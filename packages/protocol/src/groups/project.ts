import { Project } from "@opencode-ai/schema/project"
import { AbsolutePath, optional } from "@opencode-ai/schema/schema"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { LocationQuery, locationQueryOpenApi } from "./location"

export const ProjectCurrent = Schema.Struct({
  id: Project.ID,
  directory: AbsolutePath,
}).annotate({ identifier: "ProjectCurrent" })

export const ProjectDirectory = Schema.Struct({
  directory: AbsolutePath,
  strategy: optional(Schema.String),
}).annotate({ identifier: "ProjectDirectory" })

export const ProjectDirectories = Schema.Array(ProjectDirectory).annotate({
  identifier: "ProjectDirectories",
})

export const ProjectGroup = HttpApiGroup.make("server.project")
  .add(
    HttpApiEndpoint.get("project.list", "/api/project", {
      success: Schema.Array(Project.Info),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.project.list",
        summary: "List projects",
        description: "Retrieve projects that have been opened with OpenCode.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("project.current", "/api/project/current", {
      query: LocationQuery,
      success: ProjectCurrent,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.project.current",
          summary: "Get current project",
          description: "Resolve the project for the requested location.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("project.directories", "/api/project/:projectID/directories", {
      params: { projectID: Project.ID },
      query: LocationQuery,
      success: ProjectDirectories,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.project.directories",
          summary: "List project directories",
          description: "List known absolute directories for a project.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "projects",
      description: "Project identity and directory routes.",
    }),
  )
