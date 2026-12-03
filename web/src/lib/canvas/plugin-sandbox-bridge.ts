/**
 * 节点插件 B2 沙箱桥协议 v1：sandbox 节点的渲染器 HTML 跑在 srcDoc iframe 里
 * （sandbox="allow-scripts"、无 allow-same-origin、内嵌 CSP connect-src 'none'），
 * 与宿主之间只经 postMessage 通信——宿主下发 init/props，guest 只能回 intent 意图，
 * 一切画布变更由宿主校验后执行。本模块只放纯函数与类型：消息构造、guest 消息校验、
 * 意图路由、metadata patch 消毒、props 数据裁剪、srcDoc 组装，都可单测；
 * iframe 的 DOM 接线在 components/canvas/nodes/sandbox-node-frame.tsx。
 *
 * B2 字段（renderMode/sandboxHtml）不在 CanvasNodeDefinition 的类型里声明：插件定义
 * 经节点注册表不透明存储，宿主在渲染时用 getSandboxNodeFields 结构化读取，
 * 准入在 plugin-admission.ts 按同一口径校验。
 */

import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasAgentOp } from "@/lib/canvas/canvas-agent-ops";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

export const SANDBOX_BRIDGE_VERSION = 1;

/**
 * sandboxHtml 长度上限（字符）：超限在准入阶段硬拒绝。理由：sandboxHtml 随插件包以
 * 字符串形式分发与登记，巨型字符串会拖垮插件加载与管理面渲染，且渲染器片段本就
 * 不该内嵌大资源（CSP 也禁了外链资源）；512K 对手写渲染器足够宽裕。
 */
export const SANDBOX_HTML_MAX_CHARS = 512 * 1024;

/** iframe 的 sandbox 属性：只有脚本权限，绝不加 allow-same-origin（两者同给等于没沙箱）。 */
export const SANDBOX_IFRAME_SANDBOX_ATTR = "allow-scripts";

/** srcDoc 内置 CSP：禁一切外连（connect-src 'none'），脚本/样式只许内联，图片只许 data/blob，字体只许 data。 */
export const SANDBOX_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; font-src data:";

/** requestSize 意图里 guest 请求的节点高度，宿主一律夹取到这个区间后才应用。 */
export const SANDBOX_REQUEST_MIN_HEIGHT = 80;
export const SANDBOX_REQUEST_MAX_HEIGHT = 1200;

/** props 裁剪口径（见 cropSandboxValue）：data: URL 超过此长度视为大字段，只留省略标记。 */
const DATA_URL_OMIT_MAX_CHARS = 1024;
/** props 裁剪口径：普通字符串超过此长度截断，避免单个字段把 postMessage 撑爆。 */
const STRING_MAX_CHARS = 32 * 1024;
const MAX_DEPTH = 6;
const MAX_ARRAY_ITEMS = 64;
const MAX_OBJECT_KEYS = 128;

/** 节点定义上的 B2 字段（结构化读取用，定义对象本身仍是普通对象）。 */
export type SandboxNodeFields = { renderMode: "sandbox"; sandboxHtml: string };

/** 从节点定义读 B2 字段：renderMode 为 "sandbox" 且 sandboxHtml 是非空字符串才算沙箱节点（准入已保证合法，这里是渲染侧的防御性判定）。入参取 unknown：定义类型里没有这两个字段，按结构化口径窄化读取。 */
export function getSandboxNodeFields(definition: unknown): SandboxNodeFields | null {
    if (!definition || typeof definition !== "object") return null;
    const fields = definition as { renderMode?: unknown; sandboxHtml?: unknown };
    if (fields.renderMode !== "sandbox") return null;
    if (typeof fields.sandboxHtml !== "string" || !fields.sandboxHtml) return null;
    return { renderMode: "sandbox", sandboxHtml: fields.sandboxHtml };
}

// ---------------------------------------------------------------------------
// 宿主 → guest 消息
// ---------------------------------------------------------------------------

export type SandboxInitMessage = {
    v: typeof SANDBOX_BRIDGE_VERSION;
    type: "init";
    nodeId: string;
    /** canvasThemes 关键 token 的扁平序列化（点分键，如 "node.panel"），guest 桥脚本据此设 CSS 变量 --xhcy-node-panel 等。 */
    theme: Record<string, string>;
    locale: string;
};

export type SandboxPropsData = { id: string; type: string; title: string; width: number; height: number };

export type SandboxPropsMessage = {
    v: typeof SANDBOX_BRIDGE_VERSION;
    type: "props";
    data: SandboxPropsData;
    metadata: Record<string, unknown>;
    selected: boolean;
};

const THEME_GROUPS = ["canvas", "node", "toolbar", "selection", "error"] as const;

/** 把 CanvasTheme 的关键 token 扁平成点分键字符串表，只收字符串值（颜色类 token）。 */
export function serializeSandboxTheme(theme: CanvasTheme): Record<string, string> {
    const flat: Record<string, string> = {};
    for (const group of THEME_GROUPS) {
        const values = (theme as unknown as Record<string, unknown>)[group];
        if (!values || typeof values !== "object") continue;
        for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
            if (typeof value === "string") flat[`${group}.${key}`] = value;
        }
    }
    return flat;
}

export function buildSandboxInitMessage(nodeId: string, theme: CanvasTheme, locale: string): SandboxInitMessage {
    return { v: SANDBOX_BRIDGE_VERSION, type: "init", nodeId, theme: serializeSandboxTheme(theme), locale };
}

/**
 * props 的数据裁剪规则（宿主只下发可序列化子集，规则写死在这里）：
 * - data 只带节点身份与几何：id/type/title/width/height（position 是宿主布局关注，不下发）。
 * - metadata 深拷贝裁剪：函数/undefined/symbol 直接丢弃；data: URL 字符串超过
 *   DATA_URL_OMIT_MAX_CHARS 只留 "[omitted data url, N chars]" 标记（图片本体不进桥，
 *   guest 需要图时应经意图让宿主处理）；普通字符串超过 STRING_MAX_CHARS 截断；
 *   数组最多 MAX_ARRAY_ITEMS 项、对象最多 MAX_OBJECT_KEYS 键、嵌套最深 MAX_DEPTH 层（再深置 null）。
 */
export function buildSandboxPropsMessage(node: CanvasNodeData, selected: boolean): SandboxPropsMessage {
    return {
        v: SANDBOX_BRIDGE_VERSION,
        type: "props",
        data: { id: node.id, type: String(node.type), title: node.title, width: node.width, height: node.height },
        metadata: (cropSandboxValue(node.metadata ?? {}, 0) as Record<string, unknown>) ?? {},
        selected,
    };
}

function cropSandboxValue(value: unknown, depth: number): unknown {
    if (value === null || typeof value === "boolean" || typeof value === "number") return typeof value === "number" && !Number.isFinite(value) ? null : value;
    if (typeof value === "string") {
        if (value.startsWith("data:") && value.length > DATA_URL_OMIT_MAX_CHARS) return `[omitted data url, ${value.length} chars]`;
        return value.length > STRING_MAX_CHARS ? `${value.slice(0, STRING_MAX_CHARS)}…` : value;
    }
    if (depth >= MAX_DEPTH) return null;
    if (Array.isArray(value)) return value.slice(0, MAX_ARRAY_ITEMS).map((item) => cropSandboxValue(item, depth + 1));
    if (typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, MAX_OBJECT_KEYS)) {
            const cropped = cropSandboxValue(item, depth + 1);
            if (cropped !== undefined) out[key] = cropped;
        }
        return out;
    }
    return undefined; // function / symbol / bigint / undefined：不可序列化，丢弃。
}

// ---------------------------------------------------------------------------
// guest → 宿主消息（intent）
// ---------------------------------------------------------------------------

export const SANDBOX_INTENT_ACTIONS = ["updateMetadata", "applyOps", "requestSize"] as const;
export type SandboxIntentAction = (typeof SANDBOX_INTENT_ACTIONS)[number];

export type SandboxIntentMessage =
    | { v: typeof SANDBOX_BRIDGE_VERSION; type: "intent"; action: "updateMetadata"; payload: { patch: Record<string, unknown> } }
    | { v: typeof SANDBOX_BRIDGE_VERSION; type: "intent"; action: "applyOps"; payload: { ops: CanvasAgentOp[] } }
    | { v: typeof SANDBOX_BRIDGE_VERSION; type: "intent"; action: "requestSize"; payload: { height: number } };

export type SandboxParseResult = { ok: true; message: SandboxIntentMessage } | { ok: false; reason: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * 校验一条 guest 原始消息：版本必须是 v1、type 必须是 "intent"、action 在白名单内、
 * payload 形状与 action 匹配。任一不符返回拒绝原因（短代码，供宿主记日志/测试断言）。
 */
export function parseSandboxGuestMessage(raw: unknown): SandboxParseResult {
    if (!isPlainObject(raw)) return { ok: false, reason: "not-object" };
    if (raw.v !== SANDBOX_BRIDGE_VERSION) return { ok: false, reason: "bad-version" };
    if (raw.type !== "intent") return { ok: false, reason: "unknown-type" };
    if (typeof raw.action !== "string" || !(SANDBOX_INTENT_ACTIONS as readonly string[]).includes(raw.action)) return { ok: false, reason: "unknown-action" };
    if (!isPlainObject(raw.payload)) return { ok: false, reason: "bad-payload" };
    const payload = raw.payload;
    if (raw.action === "updateMetadata") {
        if (!isPlainObject(payload.patch)) return { ok: false, reason: "bad-payload" };
        return { ok: true, message: { v: SANDBOX_BRIDGE_VERSION, type: "intent", action: "updateMetadata", payload: { patch: payload.patch } } };
    }
    if (raw.action === "applyOps") {
        if (!Array.isArray(payload.ops) || payload.ops.some((op) => !isPlainObject(op) || typeof op.type !== "string")) return { ok: false, reason: "bad-payload" };
        return { ok: true, message: { v: SANDBOX_BRIDGE_VERSION, type: "intent", action: "applyOps", payload: { ops: payload.ops as CanvasAgentOp[] } } };
    }
    // requestSize
    if (typeof payload.height !== "number" || !Number.isFinite(payload.height)) return { ok: false, reason: "bad-payload" };
    return { ok: true, message: { v: SANDBOX_BRIDGE_VERSION, type: "intent", action: "requestSize", payload: { height: payload.height } } };
}

/**
 * metadata patch 消毒（updateMetadata 意图的 payload 进宿主前的最后一道）：
 * 只保留 JSON 纯数据（null/布尔/有限数/字符串/数组/普通对象），丢弃函数等不可序列化值；
 * __proto__/constructor/prototype 键一律丢弃，防合并进节点 metadata 时污染原型；
 * 嵌套深度上限与 props 裁剪同口径（MAX_DEPTH）。返回 null 表示 patch 根本不是对象。
 */
export function sanitizeSandboxMetadataPatch(patch: unknown): Record<string, unknown> | null {
    if (!isPlainObject(patch)) return null;
    return sanitizePatchValue(patch, 0) as Record<string, unknown>;
}

const FORBIDDEN_PATCH_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function sanitizePatchValue(value: unknown, depth: number): unknown {
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value === "string") return value;
    if (depth >= MAX_DEPTH) return null;
    if (Array.isArray(value)) return value.map((item) => sanitizePatchValue(item, depth + 1));
    if (isPlainObject(value)) {
        const out: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value)) {
            if (FORBIDDEN_PATCH_KEYS.has(key)) continue;
            const cleaned = sanitizePatchValue(item, depth + 1);
            if (cleaned !== undefined) out[key] = cleaned;
        }
        return out;
    }
    return undefined;
}

/** requestSize 的宿主夹取：取整后夹到 [SANDBOX_REQUEST_MIN_HEIGHT, SANDBOX_REQUEST_MAX_HEIGHT]。 */
export function clampSandboxRequestedHeight(height: number): number {
    return Math.min(SANDBOX_REQUEST_MAX_HEIGHT, Math.max(SANDBOX_REQUEST_MIN_HEIGHT, Math.round(height)));
}

/** 意图路由的宿主执行面：由 SandboxNodeFrame 用该节点的插件上下文组装。 */
export type SandboxIntentHost = {
    /** patch 已消毒，宿主按既有 ctx.updateMetadata 口径合并进节点 metadata。 */
    updateMetadata: (patch: CanvasNodeMetadata) => void;
    /** ops 原样转交插件上下文的受控执行面（ctx.applyOps，内部再过 ops 消毒与锁定校验）。 */
    applyOps: (ops: CanvasAgentOp[]) => void;
    /** height 已夹取，宿主据此改节点高度。 */
    requestSize: (height: number) => void;
};

/** 校验 + 路由一条 guest 消息：校验不过或 patch 消毒为空都拒绝并给原因，宿主不执行任何动作。 */
export function handleSandboxGuestMessage(raw: unknown, host: SandboxIntentHost): { ok: true; action: SandboxIntentAction } | { ok: false; reason: string } {
    const parsed = parseSandboxGuestMessage(raw);
    if (!parsed.ok) return parsed;
    const { message } = parsed;
    if (message.action === "updateMetadata") {
        const patch = sanitizeSandboxMetadataPatch(message.payload.patch);
        if (!patch) return { ok: false, reason: "bad-payload" };
        host.updateMetadata(patch as CanvasNodeMetadata);
    } else if (message.action === "applyOps") {
        host.applyOps(message.payload.ops);
    } else {
        host.requestSize(clampSandboxRequestedHeight(message.payload.height));
    }
    return { ok: true, action: message.action };
}

// ---------------------------------------------------------------------------
// srcDoc 组装（宿主桥脚本 + 插件 HTML）
// ---------------------------------------------------------------------------

/**
 * guest 侧桥脚本：先于插件脚本执行（在 head 里），向插件暴露 window.XhcySandbox：
 * onProps(handler) 订阅宿主 props；updateMetadata/applyOps/requestSize 发意图；
 * 收到 init 时把 theme token 写成 CSS 变量（--xhcy- + 点分键的点换成 -）。
 * 注意：srcDoc iframe 的 origin 是 opaque "null"，guest 无法校验消息来源，
 * 只能认消息形状——宿主侧则必须校验 event.source 身份（见 SandboxNodeFrame）。
 */
export const SANDBOX_BRIDGE_SCRIPT = [
    "(function(){",
    "var handlers=[];var latest=null;",
    "function applyTheme(theme){if(!theme)return;var root=document.documentElement;Object.keys(theme).forEach(function(key){root.style.setProperty('--xhcy-'+key.split('.').join('-'),theme[key]);});}",
    "window.addEventListener('message',function(event){",
    "var msg=event.data;if(!msg||msg.v!==1)return;",
    "if(msg.type==='init'){applyTheme(msg.theme);if(msg.locale)document.documentElement.lang=msg.locale;return;}",
    "if(msg.type==='props'){latest=msg;handlers.forEach(function(handler){handler(msg);});}",
    "});",
    "function intent(action,payload){window.parent.postMessage({v:1,type:'intent',action:action,payload:payload},'*');}",
    "window.XhcySandbox={",
    "onProps:function(handler){handlers.push(handler);if(latest)handler(latest);},",
    "updateMetadata:function(patch){intent('updateMetadata',{patch:patch});},",
    "applyOps:function(ops){intent('applyOps',{ops:ops});},",
    "requestSize:function(height){intent('requestSize',{height:height});}",
    "};",
    "})();",
].join("\n");

const SANDBOX_BASE_STYLE = "html,body{margin:0;padding:0;height:100%;background:transparent;}body{box-sizing:border-box;}";

/** 组装 iframe srcDoc：CSP meta 必须在 head 最前（只约束其后内容），桥脚本在插件 HTML 之前执行。 */
export function buildSandboxSrcDoc(sandboxHtml: string): string {
    return [
        "<!doctype html><html><head><meta charset=\"utf-8\">",
        `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}">`,
        `<style>${SANDBOX_BASE_STYLE}</style>`,
        `<script>${SANDBOX_BRIDGE_SCRIPT}</script>`,
        "</head><body>",
        sandboxHtml,
        "</body></html>",
    ].join("");
}
