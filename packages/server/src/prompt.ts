import type { PromptRequest } from "@opencode-ai/protocol/groups/session"

export function promptInput(payload: PromptRequest) {
  return {
    text: payload.text,
    files: payload.files?.map((file) => ({
      uri: file.uri,
      name: file.name,
      description: file.description,
      source: file.mention,
    })),
    agents: payload.agents?.map((agent) => ({
      name: agent.name,
      source: agent.mention,
    })),
  }
}
