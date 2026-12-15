import { describe, expect, test } from "bun:test"
import { pickActivity, type Activity, type HubEntry } from "../index.ts"

const activity = (details: string): Activity => ({ details })

const entry = (details: string, working: boolean, at: number): HubEntry => ({
  activity: activity(details),
  working,
  at,
})

describe("pickActivity", () => {
  test("an empty hub renders nothing", () => {
    expect(pickActivity([])).toBeNull()
  })

  test("entries without an activity (disabled locations) are ignored", () => {
    const idle = entry("idle", false, 1)
    const blank: HubEntry = { activity: null, working: true, at: 99 }
    expect(pickActivity([blank, idle])?.details).toBe("idle")
  })

  test("a working location beats a newer idle one", () => {
    const working = entry("working", true, 1)
    const idle = entry("idle", false, 50)
    expect(pickActivity([working, idle])?.details).toBe("working")
  })

  test("the most recent working location wins", () => {
    expect(pickActivity([entry("old", true, 1), entry("new", true, 2)])?.details).toBe("new")
  })

  test("with no working location the most recent idle one wins", () => {
    expect(pickActivity([entry("a", false, 1), entry("b", false, 7), entry("c", false, 3)])?.details).toBe("b")
  })
})
