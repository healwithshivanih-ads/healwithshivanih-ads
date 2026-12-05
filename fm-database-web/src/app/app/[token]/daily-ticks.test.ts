import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// daily-ticks keeps module state (the debounce and the kept offline days), so
// each test loads a fresh copy.
async function load() {
  vi.resetModules();
  return await import("./daily-ticks");
}

const day = (date: string, done = true) => ({
  token: "t", date, items: [{ kind: "supplement" as const, id: "s1", name: "Magnesium", done, at: "8:30 am" }],
});

let online = true;
const fetchMock = vi.fn();

// No DOM in this test run: a plain EventTarget stands in for window and
// document, and navigator only needs onLine.
let win: EventTarget;
beforeEach(() => {
  online = true;
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true });
  win = new EventTarget();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("navigator", { get onLine() { return online; } });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const sentDates = () => fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).date);

describe("ticks made with no internet", () => {
  it("are kept and sent when the phone is back online", async () => {
    const t = await load();
    online = false;
    t.queueTicks(day("2026-12-05"));
    t.flushTicks();
    expect(fetchMock).not.toHaveBeenCalled();
    online = true;
    win.dispatchEvent(new Event("online"));
    expect(sentDates()).toEqual(["2026-12-05"]);
    // Sent once: a second "online" does not send it again.
    await Promise.resolve();
    await Promise.resolve();
    win.dispatchEvent(new Event("online"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a post that fails on the network is retried when back online", async () => {
    const t = await load();
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    t.queueTicks(day("2026-12-04"));
    t.flushTicks();
    await new Promise((r) => setTimeout(r, 0));
    t.resendUnsent();
    expect(sentDates()).toEqual(["2026-12-04", "2026-12-04"]);
  });

  it("a newer tick for the same day replaces the kept copy", async () => {
    const t = await load();
    online = false;
    t.queueTicks(day("2026-12-05", false));
    t.flushTicks();
    online = true;
    t.queueTicks(day("2026-12-05", true));
    t.flushTicks();
    t.resendUnsent();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).items[0].done).toBe(true);
  });
});
