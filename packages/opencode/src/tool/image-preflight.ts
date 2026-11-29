export const IMAGE_PREFLIGHT_BYTES = 2 * 1024 * 1024

export function preflightImage(input: { filepath: string; bytes: number; confirm?: boolean }) {
  if (input.confirm || input.bytes <= IMAGE_PREFLIGHT_BYTES) return

  const megabytes = (input.bytes / 1024 / 1024).toFixed(2)
  const base64Megabytes = ((Math.ceil(input.bytes / 3) * 4) / 1024 / 1024).toFixed(2)
  return [
    `This image is large: ${megabytes} MB (about ${base64Megabytes} MB as base64): ${input.filepath}`,
    "Reading it into the main context may exceed the provider request limit and trigger compaction. The image was not attached.",
    "",
    "Choose one:",
    "1. Read it fully here: call the same tool again with confirm=true.",
    "2. Delegate: use task for one image, or dispatch for several views or crops. Ask the subagent to inspect the image at its absolute path and return concise prose. Do not require structured output; keep the returned task_id for follow-up questions. If the subagent's context fills, start a fresh one.",
  ].join("\n")
}
