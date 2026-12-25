// @ts-ignore bun:test 仅在 bun test 运行时可用。
import { describe, expect, test } from "bun:test";

import { createZip, readZip } from "./zip";

function track<T>(promise: Promise<T>) {
    const state = { rejected: false, error: null as Error | null, value: undefined as T | undefined };
    const done = promise.then((value) => { state.value = value; }, (error: Error) => { state.rejected = true; state.error = error; });
    return { state, done };
}

describe("zip (B5)", () => {
    test("100 files pack/unpack byte-identical", async () => {
        const files = Array.from({ length: 100 }, (_, i) => ({ name: `scene/clip-${String(i + 1).padStart(3, "0")}.mp4`, data: new Blob([`clip-${i + 1}-`.repeat(64)], { type: "video/mp4" }) }));
        const started = Date.now();
        const zip = await createZip(files);
        const unpacked = await readZip(zip);
        const elapsedMs = Date.now() - started;
        expect(unpacked.size).toBe(files.length);
        for (const file of files) {
            expect(unpacked.get(file.name)?.size).toBe(file.data.size);
            expect(await unpacked.get(file.name)?.text()).toBe(await file.data.text());
        }
        // 小样耗时只作记录，不外推数 GB 可用性。
        expect(elapsedMs).toBeLessThan(30000);
    });

    test("duplicate paths rejected instead of silently overwriting", async () => {
        const tracked = track(createZip([{ name: "a.mp4", data: "one" }, { name: "a.mp4", data: "two" }]));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toContain("a.mp4");
    });
});
