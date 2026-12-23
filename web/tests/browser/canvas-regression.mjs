#!/usr/bin/env node
/**
 * 画布浏览器回归脚本：撤销/重做、图层/层级命中、节点搜索。
 *
 * 为什么这三项是浏览器脚本而不是 bun 单测：
 * - 撤销/重做的历史栈（historyRef + 180ms 防抖提交 + applyHistory）整体内嵌在
 *   画布页组件 project.tsx（3000+ 行）里，没有抽到 store/lib 层，仓库也没有
 *   DOM 组件测试环境，单测层够不到这段真实逻辑；
 * - 层级的同档遮挡由 DOM 顺序与 z 分档（canvas-node.tsx 的 z-[5]/z-10/z-50）
 *   在浏览器里合成，命中选择只能在真实 DOM 里验；
 * - 节点搜索的过滤逻辑内嵌在侧栏组件的 useMemo 里，未导出为纯函数，
 *   且「定位跳转」是视口动画，只能端到端验。
 * 能下沉到单测的部分已经下沉（见 canvas-node-order.test.ts 的顺序不变量、
 * canvas-shortcuts-consistency.test.ts 的快捷键对账），本脚本只补 DOM 层。
 *
 * 运行：
 *   bun run test:browser            # 自动起 vite dev（3100 端口）并跑完三套件
 *   BASE_URL=http://127.0.0.1:3000 node tests/browser/canvas-regression.mjs
 * 前置：playwright-core 与 Chromium。解析顺序：
 *   PLAYWRIGHT_CORE_PATH 环境变量 → 本仓库 node_modules → 工作区审计环境目录；
 *   Chromium 取 CHROMIUM_PATH 或 ~/.cache/ms-playwright 下的 headless shell。
 * 退出码：全部断言通过为 0，任一失败为 1。失败截图落在 EVIDENCE_DIR
 * （默认 ./canvas-regression-evidence）。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(SCRIPT_DIR, "../..");
const EVIDENCE_DIR = process.env.EVIDENCE_DIR || path.join(WEB_ROOT, "canvas-regression-evidence");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// playwright-core / chromium 解析
// ---------------------------------------------------------------------------
function loadChromium() {
    const require = createRequire(import.meta.url);
    const candidates = [
        process.env.PLAYWRIGHT_CORE_PATH,
        "playwright-core",
        "/home/hatch/workspace/goals/xinghuo-canvas-local-run-and-mcp-connection/hidden_files/audit-run/node_modules/playwright-core",
        "/home/hatch/workspace/goals/xinghuo-canvas-local-run-and-mcp-connection/hidden_files/phase2-work/node_modules/playwright-core",
    ].filter(Boolean);
    for (const candidate of candidates) {
        try {
            return require(candidate).chromium;
        } catch {
            /* try next */
        }
    }
    throw new Error("找不到 playwright-core：请设置 PLAYWRIGHT_CORE_PATH 或在 web/ 下安装 playwright-core");
}

function findChromium() {
    if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
    const root = path.join(os.homedir(), ".cache/ms-playwright");
    const dirs = fs.existsSync(root) ? fs.readdirSync(root).sort().reverse() : [];
    for (const dir of dirs) {
        for (const rel of ["chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux/chrome", "chrome-linux64/chrome"]) {
            const candidate = path.join(root, dir, rel);
            if (fs.existsSync(candidate)) return candidate;
        }
    }
    throw new Error("找不到 Chromium：请设置 CHROMIUM_PATH");
}

// ---------------------------------------------------------------------------
// dev server（BASE_URL 未给时自起）
// ---------------------------------------------------------------------------
async function waitForHttp(url, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const response = await fetch(url);
            if (response.ok) return;
        } catch {
            /* not up yet */
        }
        await sleep(500);
    }
    throw new Error(`等待服务超时：${url}`);
}

async function ensureServer() {
    if (process.env.BASE_URL) return { base: process.env.BASE_URL, stop: () => {} };
    const port = 3100;
    const base = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, [path.join(WEB_ROOT, "node_modules/vite/bin/vite.js"), "--host", "127.0.0.1", "--port", String(port)], {
        cwd: WEB_ROOT,
        stdio: "ignore",
        detached: true,
    });
    await waitForHttp(base, 90000);
    return {
        base,
        stop: () => {
            try {
                process.kill(-child.pid, "SIGTERM");
            } catch {
                child.kill("SIGTERM");
            }
        },
    };
}

// ---------------------------------------------------------------------------
// 断言收集
// ---------------------------------------------------------------------------
const results = [];
let currentSuite = "";
function check(name, condition, extra = "") {
    results.push({ suite: currentSuite, name, ok: Boolean(condition) });
    console.log(`${condition ? "PASS" : "FAIL"} [${currentSuite}] ${name}${extra ? ` — ${extra}` : ""}`);
}
async function shot(page, name) {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${name}.png`) }).catch(() => {});
}

// ---------------------------------------------------------------------------
// 页面驱动助手（形状与审计轮 adrv.mjs 一致：IndexedDB xhcy-canvas/app_state）
// ---------------------------------------------------------------------------
async function readAppState(page, key) {
    return page.evaluate(async (k) => {
        const db = await new Promise((res, rej) => {
            const r = indexedDB.open("xhcy-canvas");
            r.onsuccess = () => res(r.result);
            r.onerror = rej;
        });
        const val = await new Promise((res, rej) => {
            const t = db.transaction("app_state").objectStore("app_state").get(k);
            t.onsuccess = () => res(t.result);
            t.onerror = rej;
        });
        db.close();
        return val ?? null;
    }, key);
}

async function writeAppState(page, key, value) {
    return page.evaluate(
        async ([k, v]) => {
            const db = await new Promise((res, rej) => {
                const r = indexedDB.open("xhcy-canvas");
                r.onsuccess = () => res(r.result);
                r.onerror = rej;
            });
            await new Promise((res, rej) => {
                const t = db.transaction("app_state", "readwrite").objectStore("app_state").put(v, k);
                t.onsuccess = () => res();
                t.onerror = rej;
            });
            db.close();
            return true;
        },
        [key, value],
    );
}

const nodeIds = (page) => page.locator("[data-node-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-node-id")));
const nodeBox = (page, id) => page.locator(`[data-node-id="${id}"]`).boundingBox();
const connectionCount = (page) => page.locator("[data-connection-id]").count();

async function getProject(page, projectId) {
    const raw = await readAppState(page, "xhcy-canvas:canvas_store");
    if (!raw) return null;
    return JSON.parse(raw).state.projects.find((p) => p.id === projectId) || null;
}

const persistedShape = (project) =>
    JSON.stringify({
        nodes: (project?.nodes || []).map((n) => [n.id, Math.round(n.position.x), Math.round(n.position.y)]),
        connections: (project?.connections || []).length,
    });

async function dragNode(page, id, dx, dy, steps = 14) {
    const box = await nodeBox(page, id);
    if (!box) return null;
    const sx = box.x + box.width / 2;
    const sy = box.y + 14;
    await page.mouse.move(sx, sy);
    await sleep(120);
    await page.mouse.down();
    await page.mouse.move(sx + dx, sy + dy, { steps });
    await page.mouse.up();
    await sleep(500);
    return nodeBox(page, id);
}

/** 历史提交有 180ms 防抖：每个会进历史的操作后都要等它落账。 */
const waitHistory = () => sleep(750);

// ---------------------------------------------------------------------------
// 种子数据
// ---------------------------------------------------------------------------
const textNode = (id, x, y, title, content = title, w = 260, h = 150) => ({
    id,
    type: "text",
    title,
    position: { x, y },
    width: w,
    height: h,
    metadata: { content, status: "success" },
});
const mkProject = (id, title, nodes, viewport = { x: 0, y: 0, k: 1 }) => {
    const now = new Date().toISOString();
    return { id, title, createdAt: now, updatedAt: now, nodes, connections: [], chatSessions: [], activeChatId: null, backgroundMode: "dots", showImageInfo: false, viewport };
};

function seedProjects() {
    const undo = mkProject(
        "tg-undo",
        "TG 撤销重做",
        [
            textNode("u1", 80, 80, "撤销一"),
            textNode("u2", 460, 80, "撤销二"),
            { id: "u5", type: "image", title: "图片五", position: { x: 840, y: 80 }, width: 260, height: 150, metadata: { status: "success" } },
            { id: "u4", type: "config", title: "生成配置", position: { x: 460, y: 360 }, width: 300, height: 200, metadata: { status: "idle", generationMode: "image" } },
        ],
        { x: 40, y: 40, k: 1 },
    );
    const zorder = mkProject("tg-z", "TG 层级", [
        textNode("za", 100, 100, "底层A", "底层A", 300, 200),
        textNode("zb", 250, 150, "上层B", "上层B", 300, 200),
        textNode("zt", 700, 100, "文本T", "文本T", 300, 200),
        { id: "zg", type: "group", title: "分组G", position: { x: 800, y: 150 }, width: 300, height: 200, metadata: { status: "idle" } },
    ]);
    const search = mkProject("tg-search", "TG 搜索", [
        textNode("s1", 60, 60, "苹果香蕉", "hello world"),
        textNode("s2", 400, 60, "香蕉派", "nothing here"),
        { id: "s3", type: "image", title: "苹果图", position: { x: 740, y: 60 }, width: 260, height: 150, metadata: { status: "success" } },
        { id: "s4", type: "config", title: "Config [v1.0]", position: { x: 60, y: 300 }, width: 300, height: 200, metadata: { status: "idle", generationMode: "image", prompt: "生成.*测试" } },
    ]);
    const focus = mkProject("tg-focus", "TG 定位", [textNode("f1", 60, 60, "近处节点"), textNode("f2", 4200, 3000, "远方节点")]);
    const bulkNodes = [];
    for (let i = 1; i <= 500; i += 1) {
        bulkNodes.push(textNode(`b${i}`, (i % 25) * 340, Math.floor(i / 25) * 240, `批量节点 ${String(i).padStart(3, "0")}`, `内容 ${i}`));
    }
    bulkNodes.push(textNode("uniq500", 0, 5200, "唯一目标ZZZ", "唯一内容"));
    const bulk = mkProject("tg-500", "TG 五百节点", bulkNodes);
    return [undo, zorder, search, focus, bulk];
}

// ---------------------------------------------------------------------------
// 套件 1：撤销/重做
// ---------------------------------------------------------------------------
async function suiteUndoRedo(page) {
    currentSuite = "undo-redo";
    await page.goto(`${BASE}/canvas/tg-undo`, { waitUntil: "networkidle" });
    await sleep(2000);
    const initial = persistedShape(await getProject(page, "tg-undo"));
    check("seeded project loads with 4 nodes", (await nodeIds(page)).length === 4);

    // 空历史时 Ctrl+Z 是无操作（不报错、不改状态）。
    await page.mouse.click(1200, 800);
    await page.keyboard.press("Control+z");
    await sleep(600);
    check("undo on empty history is a no-op", persistedShape(await getProject(page, "tg-undo")) === initial);

    // 移动：撤销恢复原位、重做再移动、Ctrl+Y 同样可重做。
    const before = await nodeBox(page, "u1");
    const moved = await dragNode(page, "u1", 120, 60);
    check("drag moves the node", Boolean(before && moved && Math.abs(moved.x - before.x - 120) < 16 && Math.abs(moved.y - before.y - 60) < 16));
    await waitHistory();
    await page.keyboard.press("Control+z");
    await sleep(600);
    const undone = await nodeBox(page, "u1");
    check("undo restores the pre-drag position", Boolean(before && undone && Math.abs(undone.x - before.x) < 16 && Math.abs(undone.y - before.y) < 16));
    await page.keyboard.press("Control+Shift+z");
    await sleep(600);
    const redone = await nodeBox(page, "u1");
    check("redo (Ctrl+Shift+Z) reapplies the drag", Boolean(moved && redone && Math.abs(redone.x - moved.x) < 16 && Math.abs(redone.y - moved.y) < 16));
    await page.keyboard.press("Control+z");
    await sleep(600);
    await page.keyboard.press("Control+y");
    await sleep(600);
    const redoneY = await nodeBox(page, "u1");
    check("redo (Ctrl+Y) also reapplies the drag", Boolean(moved && redoneY && Math.abs(redoneY.x - moved.x) < 16));

    // 连线：撤销删除连线、重做恢复连线。
    async function connect(fromId, toId) {
        const a = await nodeBox(page, fromId);
        const b = await nodeBox(page, toId);
        if (!a || !b) return false;
        await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
        await sleep(250);
        await page.mouse.move(a.x + a.width, a.y + a.height / 2);
        await page.mouse.down();
        await sleep(150);
        await page.mouse.move(b.x, b.y + b.height / 2, { steps: 12 });
        await sleep(150);
        await page.mouse.up();
        await sleep(600);
        return true;
    }
    check("no connections initially", (await connectionCount(page)) === 0);
    await connect("u5", "u4");
    check("connect creates one connection", (await connectionCount(page)) === 1);
    await waitHistory();
    await page.keyboard.press("Control+z");
    await sleep(600);
    check("undo removes the connection", (await connectionCount(page)) === 0);
    await page.keyboard.press("Control+Shift+z");
    await sleep(600);
    check("redo restores the connection", (await connectionCount(page)) === 1);

    // 删除：撤销恢复节点。
    const u5 = await nodeBox(page, "u5");
    await page.mouse.click(u5.x + u5.width / 2, u5.y + 14);
    await sleep(400);
    await page.keyboard.press("Delete");
    await sleep(700);
    check("delete removes the node", !(await nodeIds(page)).includes("u5"));
    await waitHistory();
    await page.keyboard.press("Control+z");
    await sleep(600);
    check("undo restores the deleted node", (await nodeIds(page)).includes("u5"));

    // 批量操作（框选复制粘贴出 2 个节点）只占一条历史：一次撤销整批消失。
    // 工具切换按钮的 aria-label 是当前工具名（ToolbarButton 的 id 只用于悬停态、不落 DOM），
    // 当前为「移动」时点它切到「选择」。
    await page.evaluate(() => document.querySelector('button[aria-label="移动"]')?.click());
    await sleep(500);
    const b1 = await nodeBox(page, "u1");
    const b2 = await nodeBox(page, "u2");
    const X0 = Math.min(b1.x, b2.x) - 40;
    const Y0 = Math.min(b1.y, b2.y) - 40;
    const X1 = Math.max(b1.x + b1.width, b2.x + b2.width) + 40;
    const Y1 = Math.max(b1.y + b1.height, b2.y + b2.height) + 40;
    await page.mouse.move(X0, Y0);
    await page.mouse.down();
    await page.mouse.move(X1, Y1, { steps: 14 });
    await page.mouse.up();
    await sleep(600);
    const selectedCount = await page.locator("[data-node-id]").evaluateAll((els) => els.filter((e) => (e.className || "").includes("z-50")).length);
    check("box select selects both nodes", selectedCount === 2, `selected=${selectedCount}`);
    await page.keyboard.press("Control+c");
    await sleep(300);
    await page.keyboard.press("Control+v");
    await sleep(900);
    const afterPaste = (await nodeIds(page)).length;
    check("paste adds the two copied nodes", afterPaste === 6, `count=${afterPaste}`);
    await waitHistory();
    await page.keyboard.press("Control+z");
    await sleep(600);
    check("one undo removes the whole pasted batch", (await nodeIds(page)).length === 4);

    // 新操作清空重做栈：撤销后做一次新移动，Ctrl+Shift+Z 不得把粘贴结果带回来。
    await dragNode(page, "u2", 30, 0);
    await waitHistory();
    await page.keyboard.press("Control+Shift+z");
    await sleep(600);
    check("a new edit clears the redo stack", (await nodeIds(page)).length === 4);

    // 连撤到底：状态必须与种子初态完全一致，再撤是无操作。
    let restored = false;
    for (let i = 0; i < 40; i += 1) {
        if (persistedShape(await getProject(page, "tg-undo")) === initial) {
            restored = true;
            break;
        }
        await page.keyboard.press("Control+z");
        await sleep(400);
    }
    check("undo-all returns to the exact seeded state", restored);
    await page.keyboard.press("Control+z");
    await sleep(500);
    check("extra undo at the bottom of the stack is a no-op", persistedShape(await getProject(page, "tg-undo")) === initial);

    // 快速连续移动 ×10 后连撤/连重做，状态一致（审计 A5 的 20 次口径在此取 10 次保时长）。
    const startBox = await nodeBox(page, "u1");
    for (let i = 0; i < 10; i += 1) {
        await dragNode(page, "u1", 10, 5, 6);
        await sleep(450);
    }
    await waitHistory();
    const endBox = await nodeBox(page, "u1");
    check("10 sequential drags accumulate", Boolean(startBox && endBox && Math.abs(endBox.x - startBox.x - 100) < 20));
    for (let i = 0; i < 10; i += 1) {
        await page.keyboard.press("Control+z");
        await sleep(350);
    }
    const backBox = await nodeBox(page, "u1");
    check("10 undos rewind all 10 drags", Boolean(startBox && backBox && Math.abs(backBox.x - startBox.x) < 16 && Math.abs(backBox.y - startBox.y) < 16));
    for (let i = 0; i < 10; i += 1) {
        await page.keyboard.press("Control+Shift+z");
        await sleep(350);
    }
    const fwdBox = await nodeBox(page, "u1");
    check("10 redos replay all 10 drags", Boolean(endBox && fwdBox && Math.abs(fwdBox.x - endBox.x) < 16 && Math.abs(fwdBox.y - endBox.y) < 16));
}

// ---------------------------------------------------------------------------
// 套件 2：图层/层级（DOM 合成后的真实遮挡与命中）
// ---------------------------------------------------------------------------
async function suiteZOrder(page) {
    currentSuite = "z-order";
    await page.goto(`${BASE}/canvas/tg-z`, { waitUntil: "networkidle" });
    await sleep(2000);
    const hitId = (x, y) =>
        page.evaluate(
            ([px, py]) => {
                const el = document.elementFromPoint(px, py);
                return el?.closest("[data-node-id]")?.getAttribute("data-node-id") || null;
            },
            [x, y],
        );
    // 命中点一律从实时包围盒算（画布区左側有侧栏偏移，不能写死页面坐标）。
    const overlapCenter = (a, b) => {
        const x = (Math.max(a.x, b.x) + Math.min(a.x + a.width, b.x + b.width)) / 2;
        const y = (Math.max(a.y, b.y) + Math.min(a.y + a.height, b.y + b.height)) / 2;
        return [x, y];
    };
    const zaBox = await nodeBox(page, "za");
    const zbBox = await nodeBox(page, "zb");
    const ztBox = await nodeBox(page, "zt");
    const zgBox = await nodeBox(page, "zg");
    const [abX, abY] = overlapCenter(zaBox, zbBox);
    check("later array node wins the overlap among same-tier peers", (await hitId(abX, abY)) === "zb");
    await page.mouse.click(abX, abY);
    await sleep(400);
    const zbClass = await page.locator('[data-node-id="zb"]').getAttribute("class");
    check("clicking the overlap selects the top node", Boolean(zbClass && zbClass.includes("z-50")));
    // 选中 za 的独占区后，za 升到 z-50，重叠区命中随之翻转。
    await page.mouse.click(zaBox.x + 40, zaBox.y + zaBox.height / 2);
    await sleep(400);
    check("selecting the lower node raises it above the overlap", (await hitId(abX, abY)) === "za");
    // 组节点 z-[5] 低于普通节点：即便组在数组里更靠后，重叠区仍命中文本节点 zt。
    const [tgX, tgY] = overlapCenter(ztBox, zgBox);
    check("a group node stays below a text node even when later in the array", (await hitId(tgX, tgY)) === "zt");
    // 保存/重载后顺序不变：刷新页面（选区清空）后重叠区恢复为 zb 命中。
    await page.reload({ waitUntil: "networkidle" });
    await sleep(2000);
    check("stacking order persists across reload", (await hitId(abX, abY)) === "zb");
}

// ---------------------------------------------------------------------------
// 套件 3：节点搜索（侧栏真实 UI）
// ---------------------------------------------------------------------------
async function suiteSearch(page) {
    currentSuite = "node-search";
    await page.goto(`${BASE}/canvas/tg-search`, { waitUntil: "networkidle" });
    await sleep(2000);
    const PANEL = 'aside[data-canvas-no-zoom="true"]';
    const input = page.locator('input[placeholder="搜索节点"]');
    await input.waitFor({ state: "visible", timeout: 15000 });
    const rowTitles = () =>
        page.locator(`${PANEL} [data-node-item]`).evaluateAll((els) => els.map((e) => (e.textContent || "").trim()));
    const rowCount = () => page.locator(`${PANEL} [data-node-item]`).count();
    async function search(keyword) {
        await input.fill(keyword);
        await sleep(450);
        return rowTitles();
    }
    check("panel lists all 4 nodes initially", (await rowCount()) === 4);
    check("title match: 苹果 hits two nodes", (await search("苹果")).length === 2);
    check("title match: 香蕉 hits two nodes", (await search("香蕉")).length === 2);
    check("content match: hello hits the text node body", (await search("hello")).length === 1);
    check("prompt match: 生成 hits the config node's prompt", (await search("生成")).length === 1);
    check("matching is case-insensitive: HELLO still hits", (await search("HELLO")).length === 1);
    check("special characters are literal: [v1.0] hits the config title", (await search("[v1.0]")).length === 1);
    check("special characters are literal: .* hits the prompt text, not everything", (await search(".*")).length === 1);
    check("an unbalanced bracket query returns nothing and does not crash", (await search("(?")).length === 0);
    const noHits = (await search("不存在xyz")).length === 0;
    await sleep(700);
    const emptyText = await page.locator(PANEL).innerText();
    check("empty result shows the empty-state text", noHits && (emptyText.includes("没有匹配的节点") || emptyText.includes("No matching nodes")), emptyText.slice(0, 200));
    check("clearing the query restores all rows", (await search("")).length === 4);

    // 类型过滤与关键词叠加：苹果 + 图片类型 → 只剩图片节点。
    await search("苹果");
    await page.locator(`${PANEL} button[aria-haspopup="listbox"]`).first().click();
    await sleep(400);
    await page.locator(`${PANEL} [role="option"]`, { hasText: "图片" }).first().click();
    await sleep(450);
    const filtered = await rowTitles();
    check("type filter stacks with the keyword (苹果 + 图片 = 1 row)", filtered.length === 1 && filtered[0].includes("苹果图"));
    await page.locator(`${PANEL} button[aria-haspopup="listbox"]`).first().click();
    await sleep(400);
    await page.locator(`${PANEL} [role="option"]`, { hasText: "全部" }).first().click();
    await sleep(450);
    check("resetting the type filter restores keyword-only results", (await rowCount()) === 2);

    // 定位跳转：点远方节点的行，视口动画后节点应进入可视中心带且被选中。
    await page.goto(`${BASE}/canvas/tg-focus`, { waitUntil: "networkidle" });
    await sleep(2000);
    const focusInput = page.locator('input[placeholder="搜索节点"]');
    await focusInput.waitFor({ state: "visible", timeout: 15000 });
    await focusInput.fill("远方");
    await sleep(450);
    await page.locator(`${PANEL} [data-node-item]`).first().click();
    await sleep(1200);
    const f2 = await nodeBox(page, "f2");
    // #18 统一焦点规则：放得下时只做最小平移把节点带进留边区，不居中跳变；
    // 断言节点完整落在视口内（留边），不再要求居中。
    check("focus jump brings the far node fully into the viewport (minimal pan, #18)", Boolean(f2 && f2.x >= 280 && f2.y >= 0 && f2.x + f2.width <= 1600 && f2.y + f2.height <= 950), `box=(${Math.round(f2?.x ?? -1)},${Math.round(f2?.y ?? -1)}) ${Math.round(f2?.width ?? 0)}x${Math.round(f2?.height ?? 0)}`);
    const f2Class = await page.locator('[data-node-id="f2"]').getAttribute("class");
    check("focus jump selects the node", Boolean(f2Class && f2Class.includes("z-50")));

    // 大画布：500 节点下搜索结果计数必须精确。
    await page.goto(`${BASE}/canvas/tg-500`, { waitUntil: "networkidle" });
    await sleep(2500);
    const bulkInput = page.locator('input[placeholder="搜索节点"]');
    await bulkInput.waitFor({ state: "visible", timeout: 15000 });
    await bulkInput.fill("唯一目标ZZZ");
    await sleep(600);
    check("500-node canvas: unique keyword hits exactly one row", (await page.locator(`${PANEL} [data-node-item]`).count()) === 1);
    await bulkInput.fill("批量节点 1");
    await page.waitForFunction(() => document.querySelectorAll('aside[data-canvas-no-zoom="true"] [data-node-item]').length === 100, null, { timeout: 15000 }).catch(() => {});
    check("500-node canvas: 批量节点 1 hits exactly the 100 titles containing it", (await page.locator(`${PANEL} [data-node-item]`).count()) === 100);
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
const { base, stop } = await ensureServer();
const BASE = base;
const chromium = loadChromium();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "canvas-regression-"));
const ctx = await chromium.launchPersistentContext(profile, {
    executablePath: findChromium(),
    args: ["--no-sandbox"],
    viewport: { width: 1600, height: 950 },
});
const page = ctx.pages()[0] || (await ctx.newPage());
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(String(error).slice(0, 300)));

try {
    await page.goto(`${BASE}/canvas`, { waitUntil: "networkidle" });
    await sleep(2000);
    let raw = await readAppState(page, "xhcy-canvas:canvas_store");
    if (!raw) {
        await page.getByText("新建画布", { exact: true }).first().click();
        await sleep(2500);
        raw = await readAppState(page, "xhcy-canvas:canvas_store");
    }
    const envelope = raw ? JSON.parse(raw) : { state: { projects: [], deletedProjects: [] }, version: 0 };
    envelope.state.projects = seedProjects();
    envelope.state.deletedProjects = [];
    await writeAppState(page, "xhcy-canvas:canvas_store", JSON.stringify(envelope));

    for (const suite of [suiteUndoRedo, suiteZOrder, suiteSearch]) {
        try {
            await suite(page);
        } catch (error) {
            check(`suite crashed: ${error instanceof Error ? error.message : String(error)}`, false);
            await shot(page, `crash-${currentSuite}`);
        }
    }
    check("no uncaught page errors across all suites", pageErrors.length === 0, pageErrors.join(" | ").slice(0, 300));
} finally {
    await ctx.close().catch(() => {});
    stop();
    fs.rmSync(profile, { recursive: true, force: true });
}

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
    console.log("FAILED:", failed.map((item) => `[${item.suite}] ${item.name}`).join("; "));
    process.exit(1);
}
