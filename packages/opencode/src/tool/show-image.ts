import { Effect, Schema } from "effect"
import path from "path"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { InstanceState } from "@/effect/instance-state"
import { isImageAttachment, sniffAttachmentMime } from "@/util/media"
import { assertExternalDirectoryEffect } from "./external-directory"
import { preflightImage } from "./image-preflight"
import DESCRIPTION from "./show-image.txt"
import * as Tool from "./tool"

const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const SUPPORTED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

export const Parameters = Schema.Struct({
  filePath: Schema.String.annotate({ description: "Absolute path to the image file" }),
  title: Schema.optional(Schema.String).annotate({ description: "Optional heading shown above the image" }),
  caption: Schema.optional(Schema.String).annotate({ description: "Optional caption shown below the image" }),
  confirm: Schema.optional(Schema.Boolean).annotate({
    description: "Read the full image even when preflight warns that it is large. Only set after reviewing the warning.",
  }),
})

type Metadata = {
  filePath: string
  mime: string
  bytes: number
  title: string
  caption?: string
  preflight?: boolean
}

export const ShowImageTool = Tool.define<typeof Parameters, Metadata, FSUtil.Service>(
  "show_image",
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context<Metadata>) =>
        Effect.gen(function* () {
          const instance = yield* InstanceState.context
          const filepath =
            process.platform === "win32"
              ? FSUtil.normalizePath(path.resolve(instance.directory, params.filePath))
              : path.resolve(instance.directory, params.filePath)

          const stat = yield* fs.stat(filepath).pipe(
            Effect.catchIf(
              (error) => "reason" in error && error.reason._tag === "NotFound",
              () => Effect.succeed(undefined),
            ),
          )
          if (!stat) return yield* Effect.fail(new Error(`Image not found: ${filepath}`))
          if (stat.type !== "File") return yield* Effect.fail(new Error(`Not a file: ${filepath}`))
          if (Number(stat.size) > MAX_IMAGE_BYTES)
            return yield* Effect.fail(
              new Error(`Image exceeds the ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB limit: ${filepath}`),
            )

          yield* assertExternalDirectoryEffect(ctx, filepath)
          yield* ctx.ask({
            permission: "read",
            patterns: [path.relative(instance.worktree, filepath)],
            always: ["*"],
            metadata: { filePath: filepath },
          })

          const bytes = yield* fs.readFile(filepath)
          const mime = sniffAttachmentMime(bytes, FSUtil.mimeType(filepath))
          if (!isImageAttachment(mime) || !SUPPORTED_IMAGE_MIMES.has(mime))
            return yield* Effect.fail(new Error(`Unsupported image format: ${mime || "unknown"}`))

          const title = params.title?.trim() || path.basename(filepath)
          const caption = params.caption?.trim()
          const warning = preflightImage({ filepath, bytes: bytes.length, confirm: params.confirm })
          if (warning) {
            return {
              title,
              output: warning,
              metadata: {
                filePath: filepath,
                mime,
                bytes: bytes.length,
                title,
                ...(caption ? { caption } : {}),
                preflight: true,
              },
            }
          }

          return {
            title,
            output: caption || `Image: ${path.basename(filepath)}`,
            metadata: {
              filePath: filepath,
              mime,
              bytes: bytes.length,
              title,
              ...(caption ? { caption } : {}),
            },
            attachments: [
              {
                type: "file" as const,
                mime,
                filename: path.basename(filepath),
                url: `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`,
              },
            ],
          }
        }).pipe(Effect.orDie),
    }
  }),
)