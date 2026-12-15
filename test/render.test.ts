import { describe, expect, test } from "bun:test"
import { renderActivity, type ActivityState } from "../index.ts"

const options = {
  clientId: "123456789012345678",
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

const working: ActivityState = {
  working: true,
  agent: "build",
  model: "deepseek-v4.1-flash-free",
  tool: "read",
  since: 1_700_000_000_000,
}

const idle: ActivityState = { working: false, model: "deepseek-v4.1-flash-free", since: 1_700_000_000_000 }

describe("renderActivity", () => {
  test("working state carries project, agent, model, tool and elapsed time", () => {
    const activity = renderActivity(options, working, "Downloads")
    expect(activity).toEqual({
      instance: false,
      details: "Working on Downloads",
      state: "build · deepseek-v4.1-flash-free · → read",
      timestamps: { start: 1_700_000_000_000 },
    })
  })

  test("idle state drops the tool and the elapsed timer", () => {
    const activity = renderActivity(options, idle, "Downloads")
    expect(activity).toEqual({
      instance: false,
      details: "Idle",
      state: "in Downloads · deepseek-v4.1-flash-free",
    })
  })

  test("hidden project name never leaks into the payload", () => {
    const activity = renderActivity({ ...options, showProject: false }, working, "secret-repo")
    expect(activity?.details).toBe("Working")
    expect(JSON.stringify(activity)).not.toContain("secret-repo")
  })

  test("session title replaces the details line when enabled", () => {
    const activity = renderActivity(
      { ...options, showSessionTitle: true },
      { ...working, title: "Fix Discord presence" },
      "Downloads",
    )
    expect(activity?.details).toBe("Fix Discord presence")
  })

  test("disabled presence renders nothing", () => {
    expect(renderActivity({ ...options, enabled: false }, working, "Downloads")).toBeNull()
  })

  test("long strings are clipped to Discord's 128 character limit", () => {
    const activity = renderActivity(
      { ...options, showSessionTitle: true },
      { ...working, title: "x".repeat(400), tool: "y".repeat(400) },
      "Downloads",
    )
    expect(activity?.details).toHaveLength(128)
    expect(activity?.state!.length).toBeLessThanOrEqual(128)
  })

  test("assets and buttons are only sent when configured", () => {
    const bare = renderActivity(options, working, "Downloads")
    expect(bare?.assets).toBeUndefined()
    expect(bare?.buttons).toBeUndefined()

    const rich = renderActivity(
      {
        ...options,
        largeImage: "opencode",
        largeText: "OpenCode",
        buttons: [{ label: "OpenCode", url: "https://opencode.ai" }],
      },
      working,
      "Downloads",
    )
    expect(rich?.assets).toEqual({ large_image: "opencode", large_text: "OpenCode" })
    expect(rich?.buttons).toEqual([{ label: "OpenCode", url: "https://opencode.ai" }])
  })
})
