export * as McpOwnership from "./ownership"

interface Registry {
  readonly owners: Map<string, object>
}

const registryKey = Symbol.for("@opencode/McpOwnership")
const registry: Registry = ((globalThis as Record<symbol, Registry | undefined>)[registryKey] ??= { owners: new Map() })

function key(name: string, scope: string | undefined) {
  return scope === undefined ? name : `${scope}\0${name}`
}

/**
 * Claims a configured server for one runtime in this process. The scope is the
 * project location: the same server name in different projects is independent,
 * while duplicate runtimes inside one location still cannot own it twice.
 */
export function claim(owner: object, name: string, scope?: string) {
  const current = registry.owners.get(key(name, scope))
  if (current !== undefined && current !== owner) return false
  registry.owners.set(key(name, scope), owner)
  return true
}

export function release(owner: object, name: string, scope?: string) {
  if (registry.owners.get(key(name, scope)) === owner) registry.owners.delete(key(name, scope))
}

export function releaseAll(owner: object) {
  for (const [name, current] of registry.owners) {
    if (current === owner) registry.owners.delete(name)
  }
}

export function owner(name: string, scope?: string) {
  return registry.owners.get(key(name, scope))
}
