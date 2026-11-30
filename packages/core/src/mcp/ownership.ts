export * as McpOwnership from "./ownership"

interface Registry {
  readonly owners: Map<string, object>
}

const key = Symbol.for("@opencode/McpOwnership")
const registry: Registry = ((globalThis as Record<symbol, Registry | undefined>)[key] ??= { owners: new Map() })

/**
 * Claims a configured server for one runtime in this process. A claim is
 * intentionally process-wide: duplicate V1 and V2 connections would spawn the
 * same stdio server and open the same OAuth callback port twice.
 */
export function claim(owner: object, name: string) {
  const current = registry.owners.get(name)
  if (current !== undefined && current !== owner) return false
  registry.owners.set(name, owner)
  return true
}

export function release(owner: object, name: string) {
  if (registry.owners.get(name) === owner) registry.owners.delete(name)
}

export function releaseAll(owner: object) {
  for (const [name, current] of registry.owners) {
    if (current === owner) registry.owners.delete(name)
  }
}

export function owner(name: string) {
  return registry.owners.get(name)
}
