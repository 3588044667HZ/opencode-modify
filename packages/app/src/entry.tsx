// @refresh reload

import * as Sentry from "@sentry/solid"
import { render } from "solid-js/web"
import { AppBaseProviders, AppInterface } from "@/app"
import { loadInitialLocale } from "@/context/language"
import { type Platform, PlatformProvider } from "@/context/platform"
import { createBrowserDraftStore } from "@/utils/draft-store"
import { dict as en } from "@/i18n/en"
import { dict as zh } from "@/i18n/zh"
import { authFromToken } from "@/utils/server"
import pkg from "../package.json"
import { ServerConnection } from "./context/server"

const DEFAULT_SERVER_URL_KEY = "opencode.settings.dat:defaultServerUrl"

const getLocale = () => {
  if (typeof navigator !== "object") return "en" as const
  const languages = navigator.languages?.length ? navigator.languages : [navigator.language]
  for (const language of languages) {
    if (!language) continue
    if (language.toLowerCase().startsWith("zh")) return "zh" as const
  }
  return "en" as const
}

const getRootNotFoundError = () => {
  const key = "error.dev.rootNotFound" as const
  const locale = getLocale()
  return locale === "zh" ? (zh[key] ?? en[key]) : en[key]
}

const getStorage = (key: string) => {
  if (typeof localStorage === "undefined") return null
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const setStorage = (key: string, value: string | null) => {
  if (typeof localStorage === "undefined") return
  try {
    if (value !== null) {
      localStorage.setItem(key, value)
      return
    }
    localStorage.removeItem(key)
  } catch {
    return
  }
}

const readDefaultServerUrl = () => getStorage(DEFAULT_SERVER_URL_KEY)
const writeDefaultServerUrl = (url: string | null) => setStorage(DEFAULT_SERVER_URL_KEY, url)

const SHELL_SERVER_STORAGE_KEY = "opencode.shell-server.v1"

const readShellServer = (storage: Storage) => {
  try {
    const value = JSON.parse(storage.getItem(SHELL_SERVER_STORAGE_KEY) ?? "null") as unknown
    if (!value || typeof value !== "object" || !("http" in value)) return
    const server = value as ServerConnection.Http
    if (server.type !== "http" || !server.http?.url) return
    return server
  } catch {
    return
  }
}

const readStoredShellServer = () => {
  if (typeof localStorage === "object") {
    const server = readShellServer(localStorage)
    if (server) return server
  }
  if (typeof sessionStorage === "object") return readShellServer(sessionStorage)
}

const writeStoredShellServer = (server: ServerConnection.Http) => {
  const value = JSON.stringify(server)
  if (typeof localStorage === "object") {
    try {
      localStorage.setItem(SHELL_SERVER_STORAGE_KEY, value)
    } catch {}
  }
  if (typeof sessionStorage === "object") {
    try {
      sessionStorage.setItem(SHELL_SERVER_STORAGE_KEY, value)
    } catch {}
  }
}

const notify: Platform["notify"] = async (title, description, onClick) => {
  if (!("Notification" in window)) return

  const permission =
    Notification.permission === "default"
      ? await Notification.requestPermission().catch(() => "denied")
      : Notification.permission

  if (permission !== "granted") return

  const inView = document.visibilityState === "visible" && document.hasFocus()
  if (inView) return

  const notification = new Notification(title, {
    body: description ?? "",
    icon: "https://opencode.ai/favicon-96x96-v3.png",
  })

  notification.onclick = () => {
    window.focus()
    onClick?.()
    notification.close()
  }
}

const openExternal: Platform["openExternal"] = (value) => {
  if (!URL.canParse(value)) return
  const url = new URL(value)
  if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "mailto:") return
  window.open(url.href, "_blank", "noopener,noreferrer")
}

const restart: Platform["restart"] = async () => {
  window.location.reload()
}

const openAppWindow: NonNullable<Platform["openAppWindow"]> = ({ route }) => {
  if (!route.startsWith("/") || route.startsWith("//")) return
  const url = new URL(route, window.location.origin)
  // Reuse one browser tab per app route, mirroring the desktop route window
  // registry. Team panel views share the same pathname, so switching view
  // focuses and reuses the existing tab instead of stacking duplicates.
  const tab = window.open(url.href, `opencode:${url.pathname}`)
  if (!tab) {
    window.location.assign(url.href)
    return
  }
  tab.opener = null
}

const root = document.getElementById("root")
if (!(root instanceof HTMLElement) && import.meta.env.DEV) {
  throw new Error(getRootNotFoundError())
}

const getCurrentUrl = () => {
  if (location.hostname.includes("opencode.ai")) return "http://localhost:4096"
  if (import.meta.env.DEV)
    return `http://${import.meta.env.VITE_OPENCODE_SERVER_HOST ?? "localhost"}:${import.meta.env.VITE_OPENCODE_SERVER_PORT ?? "4096"}`
  return location.origin
}

const getShellServer = (): ServerConnection.Http | undefined => {
  if (typeof location === "undefined") return
  const params = new URLSearchParams(location.search)
  const value = params.get("server")
  if (!value) return readStoredShellServer()
  const url = (/^https?:\/\//i.test(value) ? value : `http://${value}`).replace(/\/+$/, "")
  try {
    new URL(url)
  } catch {
    return
  }
  const stored = readStoredShellServer()
  const server: ServerConnection.Http = {
    type: "http",
    http: {
      ...(stored?.http.url === url ? stored.http : {}),
      url,
      ...(authFromToken(params.get("auth_token")) ?? {}),
    },
  }
  writeStoredShellServer(server)
  return server
}

const getDefaultUrl = () => {
  const shell = getShellServer()
  if (shell) return shell.http.url
  const lsDefault = readDefaultServerUrl()
  if (lsDefault) return lsDefault
  return getCurrentUrl()
}

const clearAuthToken = () => {
  const params = new URLSearchParams(location.search)
  if (!params.has("auth_token")) return
  params.delete("auth_token")
  history.replaceState(null, "", location.pathname + (params.size ? `?${params}` : "") + location.hash)
}

const platform: Platform = {
  platform: "web",
  draftStore: createBrowserDraftStore(),
  version: pkg.version,
  openExternal,
  openAppWindow,
  restart,
  notify,
  getDefaultServer: async () => {
    const shell = getShellServer()
    if (shell) return ServerConnection.Key.make(shell.http.url)
    const stored = readDefaultServerUrl()
    return stored ? ServerConnection.Key.make(stored) : null
  },
  setDefaultServer: writeDefaultServerUrl,
}

if (import.meta.env.VITE_SENTRY_DSN) {
  Sentry.init({
    dsn: import.meta.env.VITE_SENTRY_DSN,
    environment: import.meta.env.VITE_SENTRY_ENVIRONMENT ?? import.meta.env.MODE,
    release: import.meta.env.VITE_SENTRY_RELEASE ?? `web@${pkg.version}`,
    initialScope: {
      tags: {
        platform: "web",
      },
    },
    integrations: (integrations) => {
      return integrations.filter(
        (i) =>
          i.name !== "Breadcrumbs" && !(import.meta.env.OPENCODE_CHANNEL === "prod" && i.name === "GlobalHandlers"),
      )
    },
  })
}

if (root instanceof HTMLElement) {
  void loadInitialLocale().then((locale) => {
    const shellServer = getShellServer()
    const auth = authFromToken(new URLSearchParams(location.search).get("auth_token"))
    clearAuthToken()
    const server: ServerConnection.Http = {
      type: "http",
      authToken: !!auth,
      http: {
        url: getCurrentUrl(),
        ...auth,
      },
    }
    render(
      () => (
        <PlatformProvider value={platform}>
          <AppBaseProviders locale={locale}>
            <AppInterface
              defaultServer={shellServer ? ServerConnection.key(shellServer) : ServerConnection.Key.make(getDefaultUrl())}
              canonicalLocalServer={ServerConnection.key(server)}
              servers={
                shellServer && ServerConnection.key(shellServer) !== ServerConnection.key(server)
                  ? [server, shellServer]
                  : [server]
              }
              disableHealthCheck
            />
          </AppBaseProviders>
        </PlatformProvider>
      ),
      root,
    )
  })
}
