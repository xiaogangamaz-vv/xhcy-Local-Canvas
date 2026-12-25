// @ts-ignore bun:test 仅在 bun test 运行时可用。
import { afterEach, describe, expect, test } from "bun:test";

import { localForageStorage, onStorageWriteResult, readCanvasPrimary, setStorageBackendsForTest, writeCanvasPrimary } from "./localforage-storage";

function track<T>(promise: Promise<T>) {
    const state: { settled: boolean; value?: T; error?: unknown } = { settled: false };
    promise.then(
        (value) => { state.settled = true; state.value = value; },
        (error) => { state.settled = true; state.error = error; },
    );
    return state;
}

function fakeBackends() {
    const primary = new Map<string, string>();
    const local = new Map<string, string>();
    const flags = { failPrimaryWrite: false, failPrimaryRead: false };
    setStorageBackendsForTest({
        primary: {
            getItem: async (name: string) => { if (flags.failPrimaryRead) throw new Error("primary read boom"); return primary.get(name) ?? null; },
            setItem: async (name: string, value: string) => { if (flags.failPrimaryWrite) throw new Error("primary write boom"); primary.set(name, value); return value; },
            removeItem: async (name: string) => { primary.delete(name); },
        },
        local: {
            getItem: (name: string) => local.get(name) ?? null,
            setItem: (name: string, value: string) => { local.set(name, value); },
            removeItem: (name: string) => { local.delete(name); },
        },
    });
    return { primary, local, flags };
}

afterEach(() => setStorageBackendsForTest(null));

describe("A1 canvas primary storage", () => {
    test("primary write failure rejects, never falls back to localStorage, notifies error (no fake success)", async () => {
        const { primary, local, flags } = fakeBackends();
        primary.set("k", "A");
        const events: (Error | null)[] = [];
        const off = onStorageWriteResult((name, error) => { if (name === "k") events.push(error); });
        flags.failPrimaryWrite = true;
        const tracked = track(writeCanvasPrimary("k", "B"));
        await new Promise((r) => setTimeout(r, 10));
        off();
        expect(tracked.settled).toBe(true);
        expect(tracked.error).toBeInstanceOf(Error);
        expect(local.has("k")).toBe(false);
        expect(await readCanvasPrimary("k")).toBe("A");
        expect(events).toHaveLength(1);
        expect(events[0]).toBeInstanceOf(Error);
    });

    test("primary read failure propagates instead of stale localStorage value", async () => {
        const { local, flags } = fakeBackends();
        local.set("k", "stale");
        flags.failPrimaryRead = true;
        const tracked = track(readCanvasPrimary("k"));
        await new Promise((r) => setTimeout(r, 10));
        expect(tracked.error).toBeInstanceOf(Error);
    });

    test("non-canvas keys keep localStorage fallback behaviour", async () => {
        const { local, flags } = fakeBackends();
        flags.failPrimaryWrite = true;
        await localForageStorage.setItem("cfg", "v");
        expect(local.get("cfg")).toBe("v");
    });
});
