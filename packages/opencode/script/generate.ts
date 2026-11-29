import path from "path"
import { fileURLToPath } from "url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const dir = path.resolve(__dirname, "..")

process.chdir(dir)

const modelsUrl = process.env.MODELS_SNAPSHOT_URL ?? process.env.OPENCODE_MODELS_URL
const snapshotPath =
  process.env.MODELS_DEV_API_JSON ?? process.env.MODELS_SNAPSHOT_PATH ?? process.env.OPENCODE_MODELS_PATH

async function readModelsSnapshot() {
  if (snapshotPath) return await Bun.file(snapshotPath).text()

  if (!modelsUrl) {
    console.warn(
      "No model snapshot configured; building with an empty catalog. Set MODELS_DEV_API_JSON, MODELS_SNAPSHOT_PATH, or MODELS_SNAPSHOT_URL.",
    )
    return "{}"
  }

  try {
    const response = await fetch(`${modelsUrl}/api.json`, { signal: AbortSignal.timeout(10_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.text()
  } catch (error) {
    console.warn(
      `model snapshot fetch failed (${error instanceof Error ? error.message : String(error)}); building with an empty catalog`,
    )
    return "{}"
  }
}

export const modelsData = await readModelsSnapshot()
console.log("Loaded model catalog snapshot")
