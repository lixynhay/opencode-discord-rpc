/**
 * opencode-discord-rpc — Discord Rich Presence for OpenCode.
 *
 * The plugin talks to the running Discord desktop client over its local IPC
 * socket (`discord-ipc-0` … `discord-ipc-9`, a named pipe on Windows) and has
 * no npm dependencies, so it loads from a plugin directory without an install
 * step.
 *
 * Rich Presence is bound to a Discord Application, so the plugin needs the
 * "Application ID" of an app you own:
 * https://discord.com/developers/applications → New Application → copy ID.
 *
 * Configuration (first match wins):
 *   1. plugin options in opencode.json(c)
 *   2. ~/.config/opencode/discord-rpc.json
 *   3. OPENCODE_DISCORD_CLIENT_ID / DISCORD_RPC_CLIENT_ID environment variable
 *
 * @see https://opencode.ai/docs/build/plugins/server
 * @see https://discord.com/developers/docs/topics/rpc
 */

import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { createConnection, type Socket } from "node:net"
import { homedir, tmpdir } from "node:os"
import { basename, join } from "node:path"

const PREFIX = "[discord-rpc]"
const CONFIG_FILE = join(homedir(), ".config", "opencode", "discord-rpc.json")

const log = (message: string) => console.log(`${PREFIX} ${message}`)
const warn = (message: string) => console.error(`${PREFIX} ${message}`)

/** Discord RPC opcodes. */
const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 } as const

export type Activity = {
  details?: string
  state?: string
  timestamps?: { start?: number; end?: number }
  assets?: { large_image?: string; large_text?: string; small_image?: string; small_text?: string }
  buttons?: { label: string; url: string }[]
  instance?: boolean
  type?: number
}

type RpcFrame = {
  cmd?: string
  evt?: string | null
  data?: unknown
  code?: number
  message?: string
  nonce?: string | null
}

type Options = {
  clientId?: string
  enabled: boolean
  showProject: boolean
  showSessionTitle: boolean
  showAgent: boolean
  showModel: boolean
  showTool: boolean
  showElapsed: boolean
  idleText: string
  workingText: string
  largeImage?: string
  largeText?: string
  smallImage?: string
  smallText?: string
  buttons?: { label: string; url: string }[]
  minUpdateIntervalMs: number
  reconnectMaxDelayMs: number
}

const DEFAULTS: Omit<Options, "clientId"> = {
  enabled: true,
  showProject: true,
  showSessionTitle: false,
  showAgent: true,
  showModel: true,
  showTool: true,
  showElapsed: true,
  idleText: "Idle",
  workingText: "Working",
  minUpdateIntervalMs: 4500,
  reconnectMaxDelayMs: 60_000,
}

/** Discord caps details/state at 128 characters and rejects short strings. */
function clip(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined
  const text = value.replace(/\s+/g, " ").trim()
  if (text.length < 2) return undefined
  return text.length <= 128 ? text : `${text.slice(0, 127)}…`
}

function readConfigFile(): Record<string, unknown> {
  try {
    if (!existsSync(CONFIG_FILE)) return {}
    const parsed = JSON.parse(readFileSync(CONFIG_FILE, "utf8"))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch (error) {
    warn(`cannot read ${CONFIG_FILE}: ${(error as Error).message}`)
    return {}
  }
}

function resolveOptions(raw: unknown): Options {
  const fromFile = readConfigFile()
  const fromPlugin = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  const fromEnv: Record<string, unknown> = {}
  const envClientId = process.env.OPENCODE_DISCORD_CLIENT_ID ?? process.env.DISCORD_RPC_CLIENT_ID
  if (envClientId) fromEnv.clientId = envClientId

  const merged: Record<string, unknown> = { ...DEFAULTS, ...fromFile, ...fromEnv }
  // Plugin options are explicit user intent, so they win over everything else.
  for (const [key, value] of Object.entries(fromPlugin)) if (value !== undefined) merged[key] = value

  const bool = (key: string, fallback: boolean) =>
    typeof merged[key] === "boolean" ? (merged[key] as boolean) : fallback
  const text = (key: string, fallback: string) =>
    typeof merged[key] === "string" && (merged[key] as string).trim() ? (merged[key] as string).trim() : fallback

  return {
    clientId: typeof merged.clientId === "string" ? merged.clientId.trim() : undefined,
    enabled: bool("enabled", DEFAULTS.enabled),
    showProject: bool("showProject", DEFAULTS.showProject),
    showSessionTitle: bool("showSessionTitle", DEFAULTS.showSessionTitle),
    showAgent: bool("showAgent", DEFAULTS.showAgent),
    showModel: bool("showModel", DEFAULTS.showModel),
    showTool: bool("showTool", DEFAULTS.showTool),
    showElapsed: bool("showElapsed", DEFAULTS.showElapsed),
    idleText: text("idleText", DEFAULTS.idleText),
    workingText: text("workingText", DEFAULTS.workingText),
    largeImage: typeof merged.largeImage === "string" ? merged.largeImage : undefined,
    largeText: typeof merged.largeText === "string" ? merged.largeText : undefined,
    smallImage: typeof merged.smallImage === "string" ? merged.smallImage : undefined,
    smallText: typeof merged.smallText === "string" ? merged.smallText : undefined,
    buttons: Array.isArray(merged.buttons)
      ? (merged.buttons as { label: string; url: string }[])
          .filter((button) => button && typeof button.label === "string" && typeof button.url === "string")
          .slice(0, 2)
      : undefined,
    minUpdateIntervalMs:
      typeof merged.minUpdateIntervalMs === "number" && merged.minUpdateIntervalMs > 0
        ? merged.minUpdateIntervalMs
        : DEFAULTS.minUpdateIntervalMs,
    reconnectMaxDelayMs:
      typeof merged.reconnectMaxDelayMs === "number" && merged.reconnectMaxDelayMs > 0
        ? merged.reconnectMaxDelayMs
        : DEFAULTS.reconnectMaxDelayMs,
  }
}

/** What the presence needs to know about the current session. */
export type ActivityState = {
  working: boolean
  title?: string
  agent?: string
  model?: string
  tool?: string
  /** When the current (working or idle) phase started, used for elapsed time. */
  since: number
}

/**
 * Turn OpenCode state into a Discord activity payload. Pure on purpose: the
 * mapping is the part worth testing without Discord running.
 */
export function renderActivity(options: Options, state: ActivityState, project: string): Activity | null {
  if (!options.enabled) return null

  const activity: Activity = { instance: false }
  const line: string[] = []

  if (state.working) {
    const details =
      options.showSessionTitle && state.title
        ? state.title
        : options.showProject
          ? `${options.workingText} on ${project}`
          : options.workingText
    activity.details = clip(details)
    if (options.showAgent && state.agent) line.push(state.agent)
    if (options.showModel && state.model) line.push(state.model)
    if (options.showTool && state.tool) line.push(`→ ${state.tool}`)
    if (options.showElapsed) activity.timestamps = { start: state.since }
  } else {
    activity.details = clip(options.idleText)
    if (options.showProject) line.push(`in ${project}`)
    if (options.showModel && state.model) line.push(state.model)
  }

  activity.state = clip(line.join(" · "))

  const assets: NonNullable<Activity["assets"]> = {}
  if (options.largeImage) assets.large_image = options.largeImage
  if (options.largeText) assets.large_text = clip(options.largeText)
  if (options.smallImage) assets.small_image = options.smallImage
  if (options.smallText) assets.small_text = clip(options.smallText)
  if (Object.keys(assets).length > 0) activity.assets = assets

  if (options.buttons && options.buttons.length > 0) activity.buttons = options.buttons

  return activity
}

function* pipeCandidates(): Generator<string> {
  if (process.platform === "win32") {
    for (let index = 0; index < 10; index++) yield `\\\\?\\pipe\\discord-ipc-${index}`
    return
  }

  const bases: string[] = []
  if (process.platform === "darwin") {
    bases.push(tmpdir())
  } else {
    const runtime = process.env.XDG_RUNTIME_DIR
    if (runtime) {
      bases.push(runtime)
      bases.push(join(runtime, "snap.discord"))
      bases.push(join(runtime, "app/com.discordapp.Discord"))
    }
    for (const directory of [process.env.TMPDIR, process.env.TMP, process.env.TEMP, tmpdir(), "/tmp"]) {
      if (directory) bases.push(directory)
    }
  }

  for (const base of bases) {
    for (let index = 0; index < 10; index++) yield join(base, `discord-ipc-${index}`)
  }
}

function encodeFrame(op: number, payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), "utf8")
  const header = Buffer.allocUnsafe(8)
  header.writeInt32LE(op, 0)
  header.writeInt32LE(body.byteLength, 4)
  return Buffer.concat([header, body])
}

function tryConnect(path: string): Promise<Socket | null> {
  return new Promise((resolve) => {
    let settled = false
    const socket = createConnection(path)

    const timer = setTimeout(() => finish(null), 1200)
    const onError = () => finish(null)

    function finish(result: Socket | null) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.off("error", onError)
      if (!result) socket.destroy()
      resolve(result)
    }

    socket.once("error", onError)
    socket.once("connect", () => finish(socket))
  })
}

async function openPipe(): Promise<{ socket: Socket; path: string } | null> {
  for (const path of pipeCandidates()) {
    const socket = await tryConnect(path)
    if (socket) return { socket, path }
  }
  return null
}

/**
 * Minimal Discord IPC client: handshake, keepalive and SET_ACTIVITY.
 * Exported for the standalone tests in `test/`.
 */
export class DiscordIpc {
  #socket: Socket | null = null
  #buffer: Buffer = Buffer.alloc(0)
  #ready = false
  #stopped = false
  #connecting = false
  #fatal = false
  #reportedOffline = false
  #retryTimer: ReturnType<typeof setTimeout> | null = null
  #handshakeTimer: ReturnType<typeof setTimeout> | null = null
  #retryDelay = 3000
  #activity: Activity | null = null

  constructor(
    private readonly clientId: string,
    private readonly options: { reconnectMaxDelayMs: number },
  ) {}

  start(): void {
    this.#stopped = false
    this.#fatal = false
    void this.#connect()
  }

  stop(): void {
    this.#stopped = true
    this.#clearTimers()
    if (this.#socket) {
      // Leave no stale presence behind when the plugin unloads.
      this.#write(OP.FRAME, { cmd: "SET_ACTIVITY", args: { pid: process.pid, activity: null }, nonce: randomUUID() })
      const socket = this.#socket
      setTimeout(() => socket.destroy(), 150)
    }
    this.#socket = null
    this.#ready = false
  }

  setActivity(activity: Activity | null): void {
    this.#activity = activity
    if (!this.#ready) return
    this.#write(OP.FRAME, { cmd: "SET_ACTIVITY", args: { pid: process.pid, activity }, nonce: randomUUID() })
  }

  get ready(): boolean {
    return this.#ready
  }

  async #connect(): Promise<void> {
    if (this.#stopped || this.#fatal || this.#connecting || this.#socket) return
    this.#connecting = true
    try {
      const opened = await openPipe()
      if (!opened) {
        if (!this.#reportedOffline) {
          this.#reportedOffline = true
          log("Discord desktop client not found, retrying in the background")
        }
        this.#scheduleRetry()
        return
      }

      this.#reportedOffline = false
      this.#socket = opened.socket
      this.#buffer = Buffer.alloc(0)
      // No setNoDelay here: on a Windows named pipe Bun accepts the call but
      // then never delivers "data" events, so the READY frame is lost.
      opened.socket.on("data", (chunk: Buffer) => this.#onData(chunk))
      opened.socket.on("error", (error: Error) => log(`IPC error: ${error.message}`))
      opened.socket.on("close", () => this.#onClose())

      this.#write(OP.HANDSHAKE, { v: 1, client_id: this.clientId })
      this.#handshakeTimer = setTimeout(() => {
        warn("handshake timed out, reconnecting")
        opened.socket.destroy()
      }, 10_000)

      log(`connected to Discord over ${opened.path}`)
    } finally {
      this.#connecting = false
    }
  }

  #onClose(): void {
    this.#clearTimers()
    this.#ready = false
    this.#socket = null
    this.#scheduleRetry()
  }

  #clearTimers(): void {
    if (this.#retryTimer) clearTimeout(this.#retryTimer)
    if (this.#handshakeTimer) clearTimeout(this.#handshakeTimer)
    this.#retryTimer = null
    this.#handshakeTimer = null
  }

  #scheduleRetry(): void {
    if (this.#stopped || this.#fatal || this.#retryTimer) return
    const base = this.#retryDelay
    // Jitter keeps several OpenCode servers (TUI + Desktop) from retrying in
    // lockstep; Discord throttles repeated handshakes for the same app id.
    const delay = Math.round(base + base * 0.2 * Math.random())
    this.#retryDelay = Math.min(Math.round(base * 2), this.options.reconnectMaxDelayMs)
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null
      void this.#connect()
    }, delay)
  }

  #write(op: number, payload: unknown): void {
    if (!this.#socket) return
    try {
      this.#socket.write(encodeFrame(op, payload))
    } catch (error) {
      log(`cannot write to Discord: ${(error as Error).message}`)
    }
  }

  #onData(chunk: Buffer): void {
    this.#buffer = Buffer.concat([this.#buffer, chunk])
    while (this.#buffer.length >= 8) {
      const op = this.#buffer.readInt32LE(0)
      const length = this.#buffer.readInt32LE(4)
      if (length < 0 || this.#buffer.length < 8 + length) break
      const body = this.#buffer.subarray(8, 8 + length).toString("utf8")
      this.#buffer = this.#buffer.subarray(8 + length)

      let frame: RpcFrame = {}
      try {
        frame = body ? (JSON.parse(body) as RpcFrame) : {}
      } catch {
        warn("received a frame that is not JSON, ignoring")
        continue
      }

      if (op === OP.PING) {
        this.#write(OP.PONG, frame)
        continue
      }

      if (op === OP.CLOSE) {
        if (frame.code === 4000) {
          this.#fatal = true
          warn(`Discord rejected the client id (${frame.message ?? "Invalid Client ID"})`)
          warn(
            `create an application at https://discord.com/developers/applications and put its Application ID in ${CONFIG_FILE}`,
          )
        } else {
          warn(`Discord closed the connection: ${frame.code ?? "?"} ${frame.message ?? ""}`.trim())
        }
        this.#socket?.destroy()
        continue
      }

      if (op === OP.FRAME && frame.evt === "READY") {
        this.#ready = true
        this.#retryDelay = 3000
        if (this.#handshakeTimer) clearTimeout(this.#handshakeTimer)
        this.#handshakeTimer = null
        log("Rich Presence is live")
        if (this.#activity) this.setActivity(this.#activity)
      }
    }
  }
}

type Registration = { dispose(): Promise<void> }

export type HubEntry = { activity: Activity | null; working: boolean; at: number }

/**
 * Which location's presence wins: a working location beats an idle one, and
 * the most recent update wins inside that group.
 */
export function pickActivity(entries: Iterable<HubEntry>): Activity | null {
  const visible = [...entries].filter((entry) => entry.activity)
  if (visible.length === 0) return null
  const working = visible.filter((entry) => entry.working)
  const pool = working.length > 0 ? working : visible
  return pool.reduce((best, entry) => (entry.at > best.at ? entry : best)).activity
}

/**
 * One Discord connection per OpenCode server. The server hosts several
 * locations at once and each one runs its own plugin instance, so a shared
 * hub keeps a single socket and shows the location that is actually working
 * instead of letting instances overwrite each other.
 */
class PresenceHub {
  #ipc: DiscordIpc
  #entries = new Map<string, HubEntry>()
  #timer: ReturnType<typeof setTimeout> | null = null
  #lastSentAt = 0
  #sequence = 0

  constructor(clientId: string, private readonly minUpdateIntervalMs: number, reconnectMaxDelayMs: number) {
    this.#ipc = new DiscordIpc(clientId, { reconnectMaxDelayMs })
    this.#ipc.start()
  }

  get size(): number {
    return this.#entries.size
  }

  register(id: string): void {
    this.#entries.set(id, { activity: null, working: false, at: ++this.#sequence })
  }

  update(id: string, activity: Activity | null, working: boolean): void {
    if (!this.#entries.has(id)) return
    this.#entries.set(id, { activity, working, at: ++this.#sequence })
    this.#flush()
  }

  unregister(id: string): void {
    this.#entries.delete(id)
    if (this.#entries.size === 0) this.stop()
    else this.#flush()
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = null
    this.#ipc.stop()
  }

  #winner(): Activity | null {
    return pickActivity(this.#entries.values())
  }

  // Discord allows 5 presence updates per 20 seconds; coalesce bursts.
  #flush(): void {
    const now = Date.now()
    const wait = this.minUpdateIntervalMs - (now - this.#lastSentAt)
    if (wait <= 0) {
      if (this.#timer) clearTimeout(this.#timer)
      this.#timer = null
      this.#lastSentAt = now
      this.#ipc.setActivity(this.#winner())
      return
    }
    if (this.#timer) return
    this.#timer = setTimeout(() => {
      this.#timer = null
      this.#flush()
    }, wait)
  }
}

// Every location loads its own copy of this module, so the registry must live
// on the process, not in module scope. Otherwise each location opens its own
// Discord connection and the app id gets throttled.
const HUB_KEY = Symbol.for("opencode.discord-rpc.hubs")
const hubs: Map<string, PresenceHub> = ((globalThis as Record<symbol, Map<string, PresenceHub>>)[HUB_KEY] ??= new Map())

function acquireHub(clientId: string, options: Options): PresenceHub {
  let hub = hubs.get(clientId)
  if (!hub) {
    hub = new PresenceHub(clientId, options.minUpdateIntervalMs, options.reconnectMaxDelayMs)
    hubs.set(clientId, hub)
  }
  return hub
}

function releaseHub(clientId: string, hub: PresenceHub): void {
  if (hub.size > 0) return
  hub.stop()
  if (hubs.get(clientId) === hub) hubs.delete(clientId)
}

/**
 * OpenCode 2 plugin. `id` and `setup` are read from the default export; the
 * file is loaded straight from `~/.config/opencode/plugins/discord-rpc/`.
 */
export default {
  id: "discord-rpc",

  async setup(ctx: any) {
    const options = resolveOptions(ctx?.options)

    if (!options.enabled) {
      log("disabled by configuration")
      return
    }

    const clientId = options.clientId
    if (!clientId || !/^\d{15,25}$/.test(clientId)) {
      warn(
        clientId
          ? `"${clientId}" does not look like a Discord Application ID, presence disabled`
          : `no Discord Application ID: set options.clientId, ${CONFIG_FILE}, or OPENCODE_DISCORD_CLIENT_ID (presence disabled)`,
      )
      return
    }

    const project =
      basename(ctx?.location?.project?.directory ?? ctx?.location?.directory ?? process.cwd()) || "a project"
    const state: ActivityState & { busy: Set<string>; sessionID?: string } = {
      working: false,
      busy: new Set(),
      since: Date.now(),
    }
    const titles = new Map<string, string>()

    let enabled = true
    const instanceID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const hub = acquireHub(clientId, options)
    hub.register(instanceID)

    const publish = () => hub.update(instanceID, enabled ? renderActivity(options, state, project) : null, state.working && enabled)
    publish()

    const markBusy = (sessionID?: string) => {
      if (sessionID) {
        state.busy.add(sessionID)
        state.sessionID = sessionID
      }
      if (!state.working) {
        state.working = true
        state.since = Date.now()
      }
      publish()
    }

    const markIdle = (sessionID?: string) => {
      if (sessionID) state.busy.delete(sessionID)
      else state.busy.clear()
      if (state.busy.size === 0 && state.working) {
        state.working = false
        state.since = Date.now()
        state.tool = undefined
      }
      publish()
    }

    const loadTitle = async (sessionID?: string) => {
      if (!sessionID || !options.showSessionTitle) return
      const cached = titles.get(sessionID)
      if (cached) {
        if (state.sessionID === sessionID && state.title !== cached) {
          state.title = cached
          publish()
        }
        return
      }
      try {
        const session = await ctx.session.get({ sessionID })
        const title = typeof session?.title === "string" ? clip(session.title) : undefined
        if (!title) return
        titles.set(sessionID, title)
        if (state.sessionID === sessionID && state.working) {
          state.title = title
          publish()
        }
      } catch {
        // A title is a nice-to-have; never fail presence because of it.
      }
    }

    const registrations: Registration[] = []

    registrations.push(
      await ctx.tool.hook("execute.before", (event: any) => {
        if (event?.sessionID) state.sessionID = event.sessionID
        state.tool = typeof event?.tool === "string" ? event.tool : undefined
        markBusy(event?.sessionID)
      }),
    )

    registrations.push(
      await ctx.tool.hook("execute.after", () => {
        state.tool = undefined
        publish()
      }),
    )

    registrations.push(
      await ctx.session.hook("prompt", (event: any) => {
        markBusy(event?.sessionID)
        void loadTitle(event?.sessionID)
      }),
    )

    registrations.push(
      await ctx.session.hook("context", (event: any) => {
        if (event?.sessionID) state.sessionID = event.sessionID
        if (typeof event?.agent === "string" && event.agent !== state.agent) state.agent = event.agent
        if (event?.model?.id && String(event.model.id) !== state.model) state.model = String(event.model.id)
        markBusy(event?.sessionID)
      }),
    )

    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: [
            "session.execution.started",
            "session.execution.succeeded",
            "session.execution.failed",
            "session.execution.interrupted",
            "session.idle",
          ],
          signal: controller.signal,
        })) {
          const payload = (event as any)?.data ?? {}
          const sessionID = typeof payload.sessionID === "string" ? payload.sessionID : undefined
          switch ((event as any)?.type) {
            case "session.execution.started":
              markBusy(sessionID)
              void loadTitle(sessionID)
              break
            case "session.execution.succeeded":
            case "session.execution.failed":
            case "session.execution.interrupted":
            case "session.idle":
              markIdle(sessionID)
              break
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) warn(`event stream stopped: ${(error as Error).message}`)
      }
    })()

    // `/discord-rpc [on|off|status]` toggles presence without a reload.
    try {
      await ctx.command.transform((editor: any) => {
        editor.add({
          name: "discord-rpc",
          description: "Turn Discord Rich Presence on or off",
          execute: async ({ sessionID, prompt }: any) => {
            const argument = String(prompt?.text ?? "").trim().toLowerCase()
            if (argument === "on" || argument === "off") enabled = argument === "on"
            else if (argument !== "status") enabled = !enabled

            publish()
            const text =
              argument === "status"
                ? `Discord Rich Presence is ${enabled ? "on" : "off"}.`
                : `Discord Rich Presence is now ${enabled ? "on" : "off"}.`
            try {
              await ctx.session.synthetic({ sessionID, text })
            } catch {
              log(text)
            }
          },
        })
      })
    } catch (error) {
      warn(`cannot register /discord-rpc command: ${(error as Error).message}`)
    }

    return async () => {
      controller.abort()
      for (const registration of registrations) {
        try {
          await registration.dispose()
        } catch {
          // Disposal failures must not block plugin unload.
        }
      }
      hub.unregister(instanceID)
      releaseHub(clientId, hub)
      log("unloaded")
    }
  },
}
