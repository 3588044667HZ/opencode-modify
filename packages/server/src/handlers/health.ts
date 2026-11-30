import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstallationBuild, InstallationBuildTime, InstallationVersion } from "@opencode-ai/core/installation/version"
import { Api } from "../api"
import { device } from "../device"

export const HealthHandler = HttpApiBuilder.group(Api, "server.health", (handlers) =>
  handlers.handle("health.get", () =>
    Effect.succeed({
      healthy: true as const,
      pid: process.pid,
      version: InstallationVersion,
      build: InstallationBuild,
      ...(InstallationBuildTime === "local" ? {} : { buildTime: InstallationBuildTime }),
      device: device(),
    }),
  ),
)
