#!/usr/bin/env node
/**
 * 星火画布视频生产专项验收（Stage A / G1 模拟）：独立临时 profile + 测试端口，
 * 拦截外部请求，合成素材（ffmpeg 灰片/彩片），禁止真实付费调用与真实项目素材。
 * 场景：6 镜（镜3 双候选采用第二版、参考图缺失）、重开切候选、原片包逐镜
 * manifest 对账、剪映草稿严格交付、删一条视频后严格拦截、存档损坏不回写、
 * 空 profile 恢复项目 ZIP。调序/倒序完成/单镜失败重做由 A3 单测覆盖。
 * 运行：node tests/browser/video-production.mjs（EVIDENCE_DIR 指定证据目录）
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(SCRIPT_DIR, "../..");
const EVIDENCE_DIR = process.env.EVIDENCE_DIR || path.join(WEB_ROOT, "video-production-evidence");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const require = createRequire(import.meta.url);
const { unzipSync, zipSync } = require(path.join(WEB_ROOT, "node_modules/fflate"));

function loadChromium() {
    for (const c of [process.env.PLAYWRIGHT_CORE_PATH, "playwright-core", "/home/hatch/workspace/goals/xinghuo-canvas-local-run-and-mcp-connection/hidden_files/audit-run/node_modules/playwright-core"].filter(Boolean)) {
        try { return require(c).chromium; } catch { /* next */ }
    }
    throw new Error("找不到 playwright-core：设置 PLAYWRIGHT_CORE_PATH");
}
function findChromium() {
    if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
    const root = path.join(os.homedir(), ".cache/ms-playwright");
    for (const dir of (fs.existsSync(root) ? fs.readdirSync(root).sort().reverse() : [])) {
        for (const rel of ["chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux/chrome", "chrome-linux64/chrome"]) {
            const p = path.join(root, dir, rel);
            if (fs.existsSync(p)) return p;
        }
    }
    throw new Error("找不到 Chromium：设置 CHROMIUM_PATH");
}
async function ensureServer() {
    if (process.env.BASE_URL) return { base: process.env.BASE_URL, stop: () => {} };
    const port = Number(process.env.VIDEO_PRODUCTION_PORT || 3107);
    const base = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, [path.join(WEB_ROOT, "node_modules/vite/bin/vite.js"), "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { cwd: WEB_ROOT, stdio: "ignore", detached: true });
    const deadline = Date.now() + 90000;
    for (;;) {
        try { const r = await fetch(base); if (r.ok) break; } catch { /* wait */ }
        if (Date.now() > deadline) throw new Error(`等待测试服务超时：${base}`);
        await sleep(500);
    }
    return { base, stop: () => { try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill("SIGTERM"); } } };
}

const results = [];
function check(name, ok, extra = "") {
    results.push({ name, ok: Boolean(ok) });
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` — ${extra}` : ""}`);
}

// 合成素材：每镜不同颜色，镜3 两版不同颜色，字节可区分串版。
function makeClips(dir) {
    const colors = { v1: "red", v2: "green", v3a: "blue", v3b: "yellow", v4: "magenta", v5: "cyan", v6: "gray" };
    const out = {};
    for (const [key, color] of Object.entries(colors)) {
        const file = path.join(dir, `${key}.mp4`);
        execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", `color=c=${color}:s=320x180:r=12:d=5`, "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", file], { stdio: "ignore" });
        out[key] = fs.readFileSync(file);
    }
    return out;
}

const SEQUENCE = { version: 1, order: [], durationOverridesSec: {}, disabledShotKeys: [], transitions: {}, clipEdits: {}, splits: {}, disabledSegments: [], trackStates: {}, detachedAudioShotKeys: [], textClips: [] };
function seedProject() {
    const now = new Date().toISOString();
    const shots = [1, 2, 3, 4, 5, 6].map((no) => ({
        id: `shot-${no}`, no, title: `镜${no}`, state: "video_done", duration: 5,
        imageNodeId: `img${no}`, videoNodeId: `v${no}`, dialogue: `台词${no}`,
    }));
    const board = { id: "board", type: "text", title: "分镜表", position: { x: 40, y: 40 }, width: 340, height: 240, metadata: { status: "success", content: "分镜表", storyboard: { version: 1, step: 4, confirmedSteps: [], shots } } };
    const videos = [1, 2, 3, 4, 5, 6].map((no) => ({
        id: `v${no}`, type: "video", title: `镜${no}视频`, position: { x: 460 + (no - 1) * 380, y: 40 }, width: 340, height: 220,
        metadata: no === 3
            ? { status: "success", content: "blob:dead", storageKey: "video:v3b", durationMs: 5000, naturalWidth: 320, naturalHeight: 180, primaryVideoId: "s3b",
                videos: [
                    { id: "s3a", status: "success", content: "blob:dead-a", storageKey: "video:v3a", durationMs: 5000, naturalWidth: 320, naturalHeight: 180 },
                    { id: "s3b", status: "success", content: "blob:dead-b", storageKey: "video:v3b", durationMs: 5000, naturalWidth: 320, naturalHeight: 180 },
                ] }
            : { status: "success", content: "blob:dead", storageKey: `video:v${no}`, durationMs: 5000, naturalWidth: 320, naturalHeight: 180 },
    }));
    return { id: "g1-six", title: "G1 六镜试片", createdAt: now, updatedAt: now, nodes: [board, ...videos], connections: [], chatSessions: [], activeChatId: null, backgroundMode: "dots", showImageInfo: false, sequence: SEQUENCE, viewport: { x: 0, y: 0, k: 0.6 } };
}

async function idb(page, fn, arg) { return page.evaluate(fn, arg); }
const writeStore = (page, key, value) => idb(page, async ([k, v]) => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open("xhcy-canvas"); r.onsuccess = () => res(r.result); r.onerror = rej; });
    await new Promise((res, rej) => { const t = db.transaction("app_state", "readwrite").objectStore("app_state").put(v, k); t.onsuccess = res; t.onerror = rej; });
    db.close();
}, [key, value]);
const readStore = (page, key) => idb(page, async (k) => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open("xhcy-canvas"); r.onsuccess = () => res(r.result); r.onerror = rej; });
    const val = await new Promise((res, rej) => { const t = db.transaction("app_state").objectStore("app_state").get(k); t.onsuccess = () => res(t.result); t.onerror = rej; });
    db.close(); return val ?? null;
}, key);
// 经应用自己的 file-storage 模块写媒体（确保 localforage 建表口径一致）。
const putMedia = (page, entries) => idb(page, async (list) => {
    const m = await import("/src/services/file-storage.ts");
    for (const [key, b64] of list) {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        await m.setMediaBlob(key, new Blob([bytes], { type: "video/mp4" }));
    }
}, entries);
const deleteMedia = (page, key) => idb(page, async (k) => {
    const m = await import("/src/services/file-storage.ts");
    await m.deleteStoredMedia([k]);
}, key);

async function videoBytes(page, nodeId) {
    // 以落盘镜像为准：主槽 content/storageKey 必须指向当前候选，且 blob 可读。
    await sleep(900);
    const raw = await readStore(page, "xhcy-canvas:canvas_store");
    if (!raw) return null;
    const project = JSON.parse(raw).state.projects[0];
    const node = project?.nodes.find((n) => n.id === nodeId);
    const url = node?.metadata?.content;
    if (!url) return null;
    return page.evaluate(async (u) => {
        try {
            const buf = await (await fetch(u)).arrayBuffer();
            return Array.from(new Uint8Array(buf).slice(0, 64)).join(",") + ":" + buf.byteLength;
        } catch { return null; }
    }, url);
}
const fingerprint = (buf) => Array.from(buf.slice(0, 64)).join(",") + ":" + buf.length;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "video-production-"));
const clips = makeClips(tmp);
const { base: BASE, stop } = await ensureServer();
const chromium = loadChromium();
async function newProfilePage() {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "video-production-profile-"));
    const ctx = await chromium.launchPersistentContext(profile, { executablePath: findChromium(), args: ["--no-sandbox"], viewport: { width: 1600, height: 950 }, acceptDownloads: true });
    const page = ctx.pages()[0] || (await ctx.newPage());
    await page.route("**/*", (route) => {
        const url = route.request().url();
        if (url.startsWith(BASE) || url.startsWith("blob:") || url.startsWith("data:")) return route.continue();
        return route.abort();
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
    return { ctx, page, profile, errors };
}

let main;
try {
    main = await newProfilePage();
    const { page } = main;
    await page.goto(`${BASE}/canvas`, { waitUntil: "domcontentloaded" });
    await sleep(2500);
    const project = seedProject();
    await writeStore(page, "xhcy-canvas:canvas_store", JSON.stringify({ state: { projects: [project], deletedProjects: [] }, version: 0 }));
    await putMedia(page, Object.entries(clips).map(([k, buf]) => [`video:${k}`, buf.toString("base64")]));
    await page.goto(`${BASE}/canvas/g1-six`, { waitUntil: "domcontentloaded" });
    try {
        await page.waitForSelector('[data-node-id="v3"]', { timeout: 30000 });
    } catch (error) {
        fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
        await page.screenshot({ path: path.join(EVIDENCE_DIR, "g1-debug-open.png") }).catch(() => {});
        console.log("DEBUG body:", (await page.locator("body").innerText().catch(() => "")).slice(0, 800).replace(/\n/g, " | "));
        console.log("DEBUG nodes:", await page.locator("[data-node-id]").count().catch(() => -1), "errors:", main.errors.join(" | "));
        throw error;
    }
    await sleep(2000);
    const firstBytes = await videoBytes(page, "v3");
    check("G1 六镜项目打开，镜3 主槽为第二版字节", firstBytes === fingerprint(clips.v3b), `got=${firstBytes} want=${fingerprint(clips.v3b)}`);
    // 切到第一版再切回第二版（候选槽重开恢复）。
    const v3 = page.locator('[data-node-id="v3"]');
    await v3.getByRole("button", { name: /上一个结果|Previous/ }).first().click();
    await sleep(800);
    check("镜3 切第一版字节正确", (await videoBytes(page, "v3")) === fingerprint(clips.v3a));
    await v3.getByRole("button", { name: /下一个结果|Next/ }).first().click();
    await sleep(800);
    check("镜3 切回第二版字节正确", (await videoBytes(page, "v3")) === fingerprint(clips.v3b));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-node-id="v3"]', { timeout: 30000 });
    await sleep(2000);
    check("重开后镜3 仍为第二版（主槽保留）", (await videoBytes(page, "v3")) === fingerprint(clips.v3b));
    await page.screenshot({ path: path.join(EVIDENCE_DIR, "g1-canvas.png") }).catch(() => {});

    // 原片包：侧栏勾选 6 条视频导出。
    await page.getByRole("button", { name: "选择", exact: true }).first().click();
    await sleep(600);
    for (let no = 1; no <= 6; no += 1) {
        await page.locator("[data-node-item]", { hasText: `镜${no}视频` }).first().click();
        await sleep(250);
    }
    const [rawDownload] = await Promise.all([
        page.waitForEvent("download", { timeout: 30000 }),
        page.getByRole("button", { name: /导出选中/ }).first().click(),
    ]);
    const rawPath = path.join(tmp, "raw.zip");
    await rawDownload.saveAs(rawPath);
    const rawFiles = unzipSync(new Uint8Array(fs.readFileSync(rawPath)));
    const manifest = JSON.parse(new TextDecoder().decode(rawFiles["manifest.json"]));
    check("原片包 6 条 + manifest 逐镜对应", manifest.clips.length === 6 && manifest.skipped.length === 0 && manifest.clips.every((c, i) => c.shotNo === i + 1 && rawFiles[c.file]), JSON.stringify(manifest.clips.map((c) => [c.shotNo, c.file])));
    const expected = [clips.v1, clips.v2, clips.v3b, clips.v4, clips.v5, clips.v6];
    check("原片字节与所选版本逐一一致（镜3=第二版）", manifest.clips.every((c, i) => Buffer.from(rawFiles[c.file]).equals(expected[i])));

    // 剪映草稿（参考图全部缺失但视频可用，应可交）。原片导出后已退出选择模式，重新勾选。
    await page.getByRole("button", { name: "选择", exact: true }).first().click();
    await sleep(600);
    for (let no = 1; no <= 6; no += 1) { await page.locator("[data-node-item]", { hasText: `镜${no}视频` }).first().click(); await sleep(250); }
    await page.getByRole("button", { name: /剪映/ }).first().click();
    await sleep(1500);
    const dialogText = await page.locator(".ant-modal").innerText().catch(() => "");
    check("剪映弹窗明示按分镜表模式与范围", dialogText.includes("按分镜表") && dialogText.includes("6"), dialogText.slice(0, 160).replace(/\n/g, " "));
    const [draftDownload] = await Promise.all([
        page.waitForEvent("download", { timeout: 30000 }),
        page.locator(".ant-modal").getByRole("button", { name: /剪映|Jianying/ }).first().click(),
    ]);
    const draftPath = path.join(tmp, "draft.zip");
    await draftDownload.saveAs(draftPath);
    const draftFiles = unzipSync(new Uint8Array(fs.readFileSync(draftPath)));
    const resources = Object.keys(draftFiles).filter((n) => n.startsWith("Resources/"));
    check("剪映草稿含 6 条素材与 draft_content", resources.length === 6 && Boolean(draftFiles["draft_content.json"]), resources.join(","));
    await page.screenshot({ path: path.join(EVIDENCE_DIR, "g1-jianying.png") }).catch(() => {});
    await page.keyboard.press("Escape");
    await sleep(600);

    // 删一条测试视频文件：严格交付必须拦住、不下载。
    await deleteMedia(page, "video:v2");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-node-id="v1"]', { timeout: 30000 });
    await sleep(2000);
    await page.getByRole("button", { name: "选择", exact: true }).first().click();
    await sleep(600);
    for (let no = 1; no <= 6; no += 1) { await page.locator("[data-node-item]", { hasText: `镜${no}视频` }).first().click(); await sleep(250); }
    await page.getByRole("button", { name: /剪映/ }).first().click();
    await sleep(1500);
    let downloaded = false;
    page.once("download", () => { downloaded = true; });
    await page.locator(".ant-modal").getByRole("button", { name: /剪映|Jianying/ }).first().click();
    await sleep(3500);
    const blockedText = await page.locator(".ant-modal").innerText().catch(() => "");
    check("缺一条视频时严格交付拦截且不下载", !downloaded && (blockedText.includes("镜2") || blockedText.includes("第 2 镜")), blockedText.slice(-300).replace(/\n/g, " "));
    await page.screenshot({ path: path.join(EVIDENCE_DIR, "g1-strict-blocked.png") }).catch(() => {});
    check("主流程无未捕获页面错误", main.errors.length === 0, main.errors.join(" | "));

    // 项目 ZIP 恢复到空 profile。
    const projectZip = zipSync({
        "projects.json": new TextEncoder().encode(JSON.stringify({
            app: "xhcy-canvas", version: 3, exportedAt: new Date().toISOString(),
            projects: [{ project, files: Object.keys(clips).map((k) => ({ storageKey: `video:${k}`, path: `projects/g1-six/files/video_${k}.mp4`, mimeType: "video/mp4", bytes: clips[k].length })) }],
        })),
        ...Object.fromEntries(Object.entries(clips).map(([k, buf]) => [`projects/g1-six/files/video_${k}.mp4`, new Uint8Array(buf)])),
    });
    const zipFile = path.join(tmp, "project.zip");
    fs.writeFileSync(zipFile, projectZip);
    const second = await newProfilePage();
    await second.page.goto(`${BASE}/canvas`, { waitUntil: "domcontentloaded" });
    await sleep(2500);
    await second.page.locator('input[type="file"]').first().setInputFiles(zipFile);
    await sleep(2500);
    const restoredRaw = await readStore(second.page, "xhcy-canvas:canvas_store");
    const restored = restoredRaw ? JSON.parse(restoredRaw).state.projects : [];
    check("空 profile 恢复项目 ZIP 后项目与 6 镜在", restored.length === 1 && restored[0].nodes.filter((n) => n.type === "video").length === 6);
    if (restored[0]) {
        await second.page.goto(`${BASE}/canvas/${restored[0].id}`, { waitUntil: "domcontentloaded" });
        await second.page.waitForSelector('[data-node-id="v3"]', { timeout: 30000 });
        await sleep(2000);
        check("恢复后镜3 第二版可读", (await videoBytes(second.page, "v3")) === fingerprint(clips.v3b));
    }
    await second.ctx.close().catch(() => {});
    fs.rmSync(second.profile, { recursive: true, force: true });

    // ---- Stage B / G2：100 镜两场模拟 + 205 入队 + 恢复计划（假数据，零付费）----
    const g2 = await page.evaluate(async (clipB64) => {
        const seq = await import("/src/lib/canvas/sequence-model.ts");
        const exp = await import("/src/lib/canvas/canvas-export.ts");
        const zipLib = await import("/src/lib/zip.ts");
        const recovery = await import("/src/lib/canvas/video-recovery.ts");
        const jianying = await import("/src/lib/canvas/jianying-project.ts");
        const draft = await import("/src/lib/canvas/jianying-draft.ts");
        const fileStorage = await import("/src/services/file-storage.ts");
        const bytes = Uint8Array.from(atob(clipB64), (c) => c.charCodeAt(0));
        const mkBoard = (boardId, prefix) => {
            const shots = Array.from({ length: 50 }, (_, i) => ({ id: `shot-${i + 1}`, no: i + 1, title: `${prefix}镜${i + 1}`, state: "video_done", duration: 5, imageNodeId: `${prefix}-img-${i + 1}`, videoNodeId: `${prefix}-v-${i + 1}`, dialogue: `${prefix}台词${i + 1}` }));
            const board = { id: boardId, type: "text", title: boardId, position: { x: 0, y: 0 }, width: 340, height: 240, metadata: { status: "success", content: boardId, storyboard: { version: 1, step: 4, confirmedSteps: [], shots } } };
            const videos = shots.map((sh) => ({ id: sh.videoNodeId, type: "video", title: sh.title, position: { x: 0, y: 0 }, width: 340, height: 220, metadata: { status: "success", content: "blob:x", storageKey: `video:${sh.videoNodeId}`, durationMs: 5000, naturalWidth: 320, naturalHeight: 180, bytes: bytes.length } }));
            return { board, videos };
        };
        const A = mkBoard("board-A", "a");
        const B = mkBoard("board-B", "b");
        const nodes = [A.board, B.board, ...A.videos, ...B.videos];
        // 100 个不同存储键写入本地媒体库并重读。
        const t0 = performance.now();
        for (const node of [...A.videos, ...B.videos]) await fileStorage.setMediaBlob(node.metadata.storageKey, new Blob([bytes], { type: "video/mp4" }));
        let readable = 0;
        for (const node of [...A.videos, ...B.videos]) { const blob = await fileStorage.getMediaBlob(node.metadata.storageKey); if (blob && blob.size === bytes.length) readable += 1; }
        const mediaMs = Math.round(performance.now() - t0);
        const noSelection = seq.assembleFilmSequence(nodes);
        const filmA = seq.assembleFilmSequence(nodes, undefined, "board-A");
        const filmB = seq.assembleFilmSequence(nodes, { version: 1, boardNodeId: "board-B", order: [...filmA.shots.map((sh) => sh.key)].reverse(), durationOverridesSec: {}, disabledShotKeys: [], transitions: {} }, "board-B");
        const projA = jianying.buildProjectFromFilmSequence(filmA, nodes, "A场");
        const projB = jianying.buildProjectFromFilmSequence(filmB, nodes, "B场");
        const pkgB = draft.buildJianyingDraftPackage(projB.project, projB.project.clips.map((clip, i) => `Resources/clip-${i + 1}.mp4`), "jianying");
        const draftContent = JSON.parse(pkgB.files.find((f) => f.name === "draft_content.json").content);
        const assetManifest = JSON.parse(pkgB.files.find((f) => f.name === "asset_manifest.json").content);
        // 按场原片包 + 全项目归档。
        const rawB = exp.boardRawVideoNodes(nodes, "board-B");
        const rawBuilt = await exp.buildRawVideoExport(rawB.nodes, { shotByNodeId: rawB.shotByNodeId });
        const project = { id: "g2-100", title: "G2 百镜", createdAt: "", updatedAt: "", nodes, connections: [], chatSessions: [], activeChatId: null, backgroundMode: "dots", showImageInfo: false };
        const archive = await exp.buildCanvasProjectsArchive([project]);
        const unpacked = await zipLib.readZip(archive.zip);
        // 恢复计划：主槽成功/备槽已受理/第三槽未提交。
        const recNode = { id: "rv", type: "video", title: "恢复", position: { x: 0, y: 0 }, width: 340, height: 220, metadata: { status: "success", content: "blob:a", storageKey: "video:a", primaryVideoId: "s1", videos: [
            { id: "s1", status: "success", content: "blob:a", storageKey: "video:a" },
            { id: "s2", status: "loading", content: "", videoTaskId: "u2" },
            { id: "s3", status: "loading", content: "" },
        ] } };
        const recTasks = [
            { id: "t2", nodeId: "rv", slotId: "s2", status: "running", upstreamTaskId: "u2" },
            { id: "t3", nodeId: "rv", slotId: "s3", status: "queued" },
        ];
        const plan = recovery.planVideoRecovery([recNode], recTasks);
        // 205 入队（现行 200 保留限制如实计数，待决策）。
        const scheduler = await import("/src/lib/canvas/generation-scheduler.ts");
        const taskStore = await import("/src/stores/use-generation-task-store.ts");
        taskStore.useGenerationTaskStore.setState({ tasks: [] });
        let rejected = 0; let succeeded = 0;
        // 分片入队模拟真实派发节奏（同步连发 205 次会触发 React 更新深度上限，见 Stage B 报告风险）。
        const ids = [];
        for (let i = 0; i < 205; i += 1) {
            ids.push(taskStore.useGenerationTaskStore.getState().startTask({ source: "canvas", kind: "image", status: "queued" }).id);
            if (i % 10 === 9) await new Promise((r) => setTimeout(r, 0));
        }
        const jobs = [];
        for (let i = 0; i < ids.length; i += 1) {
            const id = ids[i];
            jobs.push(scheduler.acquireGenerationSlot(id).then(() => {
                try { taskStore.useGenerationTaskStore.getState().finishTask(id, { status: "succeeded" }); succeeded += 1; }
                finally { scheduler.releaseGenerationSlot(id); }
            }, () => { rejected += 1; }));
            if (i % 10 === 9) await new Promise((r) => setTimeout(r, 0));
        }
        await Promise.all(jobs);
        const snapshot = scheduler.getGenerationSchedulerSnapshot();
        return {
            readable, mediaMs, clipBytes: bytes.length,
            noSelectionNull: noSelection === null,
            filmAShots: filmA.shots.length, filmBShots: filmB.shots.length,
            filmAFirst: filmA.shots[0].productNodeId, filmBFirstNo: filmB.shots[0].no,
            clipsA: projA.project.clips.length, clipsB: projB.project.clips.length,
            draftTracks: draftContent.tracks?.length ?? -1,
            manifestAssets: Array.isArray(assetManifest.assets) ? assetManifest.assets.length : Object.keys(assetManifest).length,
            rawClips: rawBuilt.manifest.clips.length, rawSkipped: rawBuilt.manifest.skipped.length, rawBytes: rawBuilt.stats.totalBytes,
            archiveFiles: archive.stats.fileCount, archiveMissing: archive.stats.missingCount, unpackedSize: unpacked.size,
            plan: plan.map((entry) => entry.action),
            queue: { succeeded, rejected, active: snapshot.activeTaskIds.length, queued: snapshot.queuedTaskIds.length },
            heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1024 / 1024) : null,
        };
    }, clips.v1.toString("base64"));
    console.log("G2 detail:", JSON.stringify(g2));
    check("G2 100 存储键写入重读全部可读", g2.readable === 100, `mediaMs=${g2.mediaMs} clipBytes=${g2.clipBytes} heapMB=${g2.heapMB}`);
    check("G2 两场各 50 镜显式选表不串、多表无选择不组装", g2.noSelectionNull && g2.filmAShots === 50 && g2.filmBShots === 50 && g2.filmAFirst === "a-v-1" && g2.filmBFirstNo === 50);
    check("G2 两场剪映工程各 50 片段、草稿包可解析", g2.clipsA === 50 && g2.clipsB === 50 && g2.draftTracks > 0, `manifestAssets=${g2.manifestAssets}`);
    check("G2 按场原片包 50 条无跳过、全项目归档 100 媒体解包一致", g2.rawClips === 50 && g2.rawSkipped === 0 && g2.archiveFiles === 100 && g2.archiveMissing === 0 && g2.unpackedSize === 101);
    check("G2 恢复计划只续查已受理备槽", JSON.stringify(g2.plan) === JSON.stringify(["reconcile", "poll", "not-sent"]), g2.plan.join(","));
    check("G2 205 入队现行限制计数（待 B1 决策）", g2.queue.succeeded === 200 && g2.queue.rejected === 5 && g2.queue.active === 0 && g2.queue.queued === 0, JSON.stringify(g2.queue));


    // ---- Stage C / G3：生产清单 + 连续审片定版 + 交付快照/补交（假素材，零付费）----
    const cProject = seedProject();
    cProject.id = "c-six";
    cProject.title = "C 六镜定版";
    const cShots = cProject.nodes[0].metadata.storyboard.shots;
    for (const shot of cShots) {
        if (shot.no !== 3) shot.review = { adopted: { nodeId: `v${shot.no}`, slotId: undefined, storageKey: `video:v${shot.no}` } };
    }
    const cV3 = cProject.nodes.find((n) => n.id === "v3");
    cV3.metadata.primaryVideoId = "s3a";
    cV3.metadata.storageKey = "video:v3a";
    cV3.metadata.videos = [
        { id: "s3a", status: "success", content: "blob:dead-a", storageKey: "video:v3a", durationMs: 5000, naturalWidth: 320, naturalHeight: 180 },
        { id: "s3b", status: "success", content: "blob:dead-b", storageKey: "video:v3b", durationMs: 5000, naturalWidth: 320, naturalHeight: 180 },
        { id: "s3c", status: "success", content: "blob:dead-c", storageKey: "video:v3c", durationMs: 5000, naturalWidth: 320, naturalHeight: 180 },
    ];
    await writeStore(page, "xhcy-canvas:canvas_store", JSON.stringify({ state: { projects: [cProject], deletedProjects: [] }, version: 0 }));
    await putMedia(page, [["video:v2", clips.v2.toString("base64")], ["video:v3c", clips.v4.toString("base64")]]);
    await page.goto(`${BASE}/canvas/c-six`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-node-id="v3"]', { timeout: 30000 });
    await sleep(2000);
    await page.getByRole("button", { name: "故事板", exact: true }).first().click();
    await sleep(1000);
    let boardText = await page.locator("body").innerText();
    check("C1 生产清单统计（已选未交 5 / 待审 1）", boardText.includes("生产清单") && boardText.includes("已选未交 5") && boardText.includes("待审 1"), boardText.slice(0, 400).replace(/\n/g, " | "));
    await page.getByRole("button", { name: "连续审片", exact: true }).click();
    await sleep(1000);
    const review = page.getByRole("region", { name: "连续审片" });
    check("C2 审片区含前镜尾部/当前候选/后镜起始", (await review.innerText()).includes("前镜尾部") && (await review.innerText()).includes("当前候选") && (await review.innerText()).includes("后镜起始"));
    // 跳到镜3（下一镜 x2），候选 V1 -> V2 后采用。
    await review.getByRole("button", { name: "下一镜", exact: true }).click();
    await sleep(400);
    await review.getByRole("button", { name: "下一镜", exact: true }).click();
    await sleep(600);
    await review.getByRole("button", { name: "下一候选", exact: true }).click();
    await sleep(400);
    // 快捷键焦点隔离：补拍输入框内按空格/右箭头不截键。
    const reshootInput = review.getByLabel("标记补拍", { exact: true });
    await reshootInput.click();
    await page.keyboard.press(" ");
    await page.keyboard.press("ArrowRight");
    await sleep(300);
    const inputValue = await reshootInput.inputValue();
    const reviewTextAfterKeys = await review.innerText();
    check("C2 快捷键不截输入框（空格入框、候选未变）", inputValue.includes(" ") && reviewTextAfterKeys.includes("候选 V2"), `value=${JSON.stringify(inputValue)}`);
    await reshootInput.fill("");
    await review.getByRole("button", { name: "采用此版", exact: true }).click();
    await sleep(800);
    check("C2 采用第二版显形", (await review.innerText()).includes("已采用 V2"));
    // 预览第三版不改采用版。
    await review.getByRole("button", { name: "下一候选", exact: true }).click();
    await sleep(400);
    const previewText = await review.innerText();
    check("C2 预览 V3 后采用仍 V2", previewText.includes("候选 V3") && previewText.includes("已采用 V2"), previewText.slice(0, 200).replace(/\n/g, " | "));
    await page.screenshot({ path: path.join(EVIDENCE_DIR, "g3-review.png") }).catch(() => {});
    await review.getByRole("button", { name: "退出审片", exact: true }).click();
    await sleep(600);
    // 刷新后采用保留，生产清单全已选未交；点击筛选定位到表格。
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-node-id="v3"]', { timeout: 30000 });
    await sleep(2000);
    await page.getByRole("button", { name: "故事板", exact: true }).first().click();
    await sleep(1000);
    boardText = await page.locator("body").innerText();
    check("C1/C2 刷新后已选未交 6、镜3 已采用 V2", boardText.includes("已选未交 6") && boardText.includes("已采用 V2"));
    await page.getByRole("button", { name: /已选未交 6/ }).first().click();
    await sleep(800);
    boardText = await page.locator("body").innerText();
    check("C1 点击筛选进表格且生产列可见", boardText.includes("分镜表") && boardText.includes("已采用 V2"));
    // 交付已采用镜头：原片包交 V2（黄），生成包不等于交接，确认后基线落盘。
    await page.getByRole("button", { name: "选择", exact: true }).first().click();
    await sleep(600);
    for (let no = 1; no <= 6; no += 1) { await page.locator("[data-node-item]", { hasText: `镜${no}视频` }).first().click(); await sleep(250); }
    await page.getByRole("button", { name: /剪映/ }).first().click();
    await sleep(1500);
    let modalText = await page.locator(".ant-modal").innerText();
    check("C3 交付区清单 6 镜问题 0", modalText.includes("交付已采用镜头") && modalText.includes("采用清单 6 镜") && modalText.includes("问题 0 条"), modalText.slice(-500).replace(/\n/g, " | "));
    const [deliveryDownload] = await Promise.all([
        page.waitForEvent("download", { timeout: 30000 }),
        page.locator(".ant-modal").getByRole("button", { name: "交付已采用镜头（原片包）", exact: true }).click(),
    ]);
    const deliveryPath = path.join(tmp, "delivery.zip");
    await deliveryDownload.saveAs(deliveryPath);
    const deliveryFiles = unzipSync(new Uint8Array(fs.readFileSync(deliveryPath)));
    const deliveryManifest = JSON.parse(new TextDecoder().decode(deliveryFiles["delivery-manifest.json"]));
    const shot3Row = deliveryManifest.rows.find((row) => row.shotNo === 3);
    check("C3 原片交付包镜3 交采用 V2 字节", shot3Row.storageKey === "video:v3b" && Buffer.from(deliveryFiles[shot3Row.path]).equals(clips.v3b) && deliveryManifest.rows.length === 6);
    await sleep(600);
    let storeRaw = JSON.parse(await readStore(page, "xhcy-canvas:canvas_store"));
    check("C3 已生成包不推进基线", !storeRaw.state.projects[0].deliveryBaselines);
    await page.locator(".ant-modal").getByRole("button", { name: "确认已交接", exact: true }).click();
    await sleep(1000);
    storeRaw = JSON.parse(await readStore(page, "xhcy-canvas:canvas_store"));
    check("C3 确认交接后基线落盘 6 行", storeRaw.state.projects[0].deliveryBaselines?.board?.rows?.length === 6);
    await page.locator(".ant-modal").getByRole("button", { name: /取\s*消/ }).first().click();
    await sleep(600);
    // 换版确认：镜3 V2 -> V3，差异恰 1 条，补交只发变化文件，草稿同源交 V3。
    // Esc 关弹窗时可能连带关故事板面板：按钮不在则重开。
    if ((await page.getByRole("button", { name: "连续审片", exact: true }).count()) === 0) {
        await page.getByRole("button", { name: "故事板", exact: true }).first().click();
        await sleep(1000);
    }
    await page.getByRole("button", { name: "连续审片", exact: true }).click();
    await sleep(800);
    const review2 = page.getByRole("region", { name: "连续审片" });
    await review2.getByRole("button", { name: "下一镜", exact: true }).click();
    await sleep(300);
    await review2.getByRole("button", { name: "下一镜", exact: true }).click();
    await sleep(500);
    await review2.getByRole("button", { name: "下一候选", exact: true }).click();
    await sleep(300);
    await review2.getByRole("button", { name: "采用此版", exact: true }).click();
    await sleep(500);
    check("C2 已有定版换版须确认", (await review2.innerText()).includes("确认换版"));
    await review2.getByRole("button", { name: "确认换版", exact: true }).click();
    await sleep(800);
    check("C2 换版后已采用 V3", (await review2.innerText()).includes("已采用 V3"));
    await review2.getByRole("button", { name: "退出审片", exact: true }).click();
    await sleep(600);
    // 关故事板面板；侧栏可能仍在选择模式（勾选保留），则直接进剪映弹窗。
    await page.getByRole("button", { name: "故事板", exact: true }).first().click();
    await sleep(800);
    if ((await page.getByRole("button", { name: "选择", exact: true }).count()) > 0) {
        await page.getByRole("button", { name: "选择", exact: true }).first().click();
        await sleep(600);
        for (let no = 1; no <= 6; no += 1) { await page.locator("[data-node-item]", { hasText: `镜${no}视频` }).first().click(); await sleep(250); }
    }
    await page.getByRole("button", { name: /剪映/ }).first().click();
    await sleep(1500);
    modalText = await page.locator(".ant-modal").innerText();
    check("C3 换一镜差异恰 1 条", modalText.includes("差异 1 条") && modalText.includes("第 3 镜换版"), modalText.slice(-500).replace(/\n/g, " | "));
    const [changesDownload] = await Promise.all([
        page.waitForEvent("download", { timeout: 30000 }),
        page.locator(".ant-modal").getByRole("button", { name: "补交变化文件", exact: true }).click(),
    ]);
    const changesPath = path.join(tmp, "changes.zip");
    await changesDownload.saveAs(changesPath);
    const changesFiles = unzipSync(new Uint8Array(fs.readFileSync(changesPath)));
    const changesManifest = JSON.parse(new TextDecoder().decode(changesFiles["delivery-manifest.json"]));
    const changesDiff = JSON.parse(new TextDecoder().decode(changesFiles["delivery-diff.json"]));
    check("C3 补交只发变化文件+完整清单+差异", Object.keys(changesFiles).length === 3 && changesManifest.rows.length === 6 && changesDiff.diff.length === 1 && Buffer.from(changesFiles[changesManifest.rows.find((r) => r.shotNo === 3).path]).equals(clips.v4));
    const [adoptedDraftDownload] = await Promise.all([
        page.waitForEvent("download", { timeout: 30000 }),
        page.locator(".ant-modal").getByRole("button", { name: "已采用版草稿包", exact: true }).click(),
    ]);
    const adoptedDraftPath = path.join(tmp, "adopted-draft.zip");
    await adoptedDraftDownload.saveAs(adoptedDraftPath);
    const adoptedDraftFiles = unzipSync(new Uint8Array(fs.readFileSync(adoptedDraftPath)));
    const assetManifest = JSON.parse(new TextDecoder().decode(adoptedDraftFiles["asset_manifest.json"]));
    const draftShot3 = assetManifest.assets.find((asset) => asset.shotNo === 3);
    check("C3 剪映草稿与原片同源交 V3 且可追溯", draftShot3?.storageKey === "video:v3c" && draftShot3?.slotId === "s3c" && Buffer.from(adoptedDraftFiles[draftShot3.packedPath]).equals(clips.v4));
    await page.screenshot({ path: path.join(EVIDENCE_DIR, "g3-delivery.png") }).catch(() => {});
    await page.keyboard.press("Escape");
    await sleep(600);
    check("C 阶段无未捕获页面错误", main.errors.length === 0, main.errors.join(" | "));

    // 存档损坏：不回写空列表，显形未保存 + 救援入口。
    await writeStore(page, "xhcy-canvas:canvas_store", "{corrupt-json");
    await page.goto(`${BASE}/canvas`, { waitUntil: "domcontentloaded" });
    await sleep(3000);
    const bodyText = await page.locator("body").innerText();
    check("存档损坏显形保存失败与救援导出", bodyText.includes("保存失败") && bodyText.includes("导出救援副本"));
    check("损坏存档未被空列表回写", (await readStore(page, "xhcy-canvas:canvas_store")) === "{corrupt-json");
    await page.screenshot({ path: path.join(EVIDENCE_DIR, "g1-corrupt-save.png") }).catch(() => {});
} finally {
    if (main) { await main.ctx.close().catch(() => {}); fs.rmSync(main.profile, { recursive: true, force: true }); }
    stop();
    fs.rmSync(tmp, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) { console.log("FAILED:", failed.map((r) => r.name).join("; ")); process.exit(1); }
