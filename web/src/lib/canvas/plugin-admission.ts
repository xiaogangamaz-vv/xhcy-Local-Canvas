/**
 * 插件准入（G2/M5）：插件在「激活前」过一遍 manifest 校验，不合格拒载、原因显形在插件管理面。
 *
 * 诚实口径（与管理面文案一致）：现有插件格式没有独立 manifest 文件，插件对象是模块求值
 * （import + 工厂函数调用）的产物，所以校验只能发生在求值之后、注册节点/跑 setup/注入
 * css 之前——拦的是「注册与启用」，不是「代码执行」本身。插件代码与页面同域同 realm
 * 运行，没有沙箱隔离；这里的 permissions 是插件自报的意图声明，管理面同时展示由插件
 * 结构与宿主上下文推导出的真实能力面，两者都只是「可见」，不是强制授权。例外只有
 * B2 沙箱节点（renderMode: "sandbox"）：它的渲染器跑在隔离 iframe 里（见
 * plugin-sandbox-bridge），能力面单独标 sandboxRender；插件包其余部分（工厂/setup）
 * 仍同 realm，上面的口径不变。
 */

import i18n from "@/i18n";

import { hasUpgrade } from "@/lib/canvas/plugin-registry";
import { SANDBOX_HTML_MAX_CHARS } from "@/lib/canvas/plugin-sandbox-bridge";
import { CanvasNodeType } from "@/types/canvas";
import type { CanvasPlugin, PluginPermission } from "@/types/canvas-plugin";

export const PLUGIN_PERMISSIONS: PluginPermission[] = ["canvas-read", "canvas-write", "ai-generate", "storage", "network"];

const PLUGIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const BUILTIN_TYPES = new Set<string>(Object.values(CanvasNodeType));

export type PluginAdmissionResult = { ok: true; warnings: string[] } | { ok: false; errors: string[] };

/**
 * 校验求值后的插件对象。硬错误（拒载）：id 缺失/非法、nodes 缺失或为空、节点缺 type 或
 * defaultSize 不可用、节点类型与内置类型冲突、version/minAppVersion 类型不对、
 * minAppVersion 高于当前应用版本、permissions 含未知值、css/setup 类型不对。
 * 警告（照常加载、管理面可见）：name/version 缺失（沿用既有兜底）、节点类型无命名空间
 * 前缀、同插件内节点类型重复、未声明 permissions。
 */
export function validatePluginManifest(plugin: unknown, appVersion: string): PluginAdmissionResult {
    const t = (key: string, options?: Record<string, unknown>) => i18n.t(`canvas.pluginAdmission.${key}`, options) as string;
    if (!plugin || typeof plugin !== "object" || Array.isArray(plugin)) return { ok: false, errors: [t("notObject")] };
    const value = plugin as Partial<CanvasPlugin> & Record<string, unknown>;
    const errors: string[] = [];
    const warnings: string[] = [];

    if (typeof value.id !== "string" || !value.id) errors.push(t("idMissing"));
    else if (value.id.length > 128 || !PLUGIN_ID_PATTERN.test(value.id)) errors.push(t("idInvalid", { id: value.id }));

    if (typeof value.name !== "string" || !value.name) warnings.push(t("nameMissing"));
    if (value.version === undefined) warnings.push(t("versionMissing"));
    else if (typeof value.version !== "string") errors.push(t("versionInvalid"));

    if (value.minAppVersion !== undefined) {
        if (typeof value.minAppVersion !== "string") errors.push(t("minAppVersionInvalid"));
        // 开发构建的版本号是 "dev"，无法比较时只做类型校验，不按版本拒载。
        else if (appVersion && appVersion !== "dev" && hasUpgrade(appVersion, value.minAppVersion)) errors.push(t("minAppVersionTooHigh", { required: value.minAppVersion, current: appVersion }));
    }

    if (value.css !== undefined && typeof value.css !== "string") errors.push(t("cssInvalid"));
    if (value.setup !== undefined && typeof value.setup !== "function") errors.push(t("setupInvalid"));

    if (value.permissions !== undefined) {
        if (!Array.isArray(value.permissions)) errors.push(t("permissionsInvalid"));
        else {
            for (const permission of value.permissions) {
                if (typeof permission !== "string" || !(PLUGIN_PERMISSIONS as string[]).includes(permission)) errors.push(t("permissionUnknown", { permission: String(permission) }));
            }
        }
    } else {
        warnings.push(t("permissionsUndeclared"));
    }

    if (!Array.isArray(value.nodes) || !value.nodes.length) {
        errors.push(t("nodesMissing"));
    } else {
        const seenTypes = new Set<string>();
        value.nodes.forEach((definition, index) => {
            const label = t("nodeLabel", { index: index + 1 });
            if (!definition || typeof definition !== "object") {
                errors.push(t("nodeInvalid", { label }));
                return;
            }
            const node = definition as Record<string, unknown>;
            if (typeof node.type !== "string" || !node.type) {
                errors.push(t("nodeTypeMissing", { label }));
                return;
            }
            if (BUILTIN_TYPES.has(node.type)) errors.push(t("nodeTypeBuiltin", { label, type: node.type }));
            if (!node.type.includes(":")) warnings.push(t("nodeTypeNoNamespace", { label, type: node.type }));
            if (seenTypes.has(node.type)) warnings.push(t("nodeTypeDuplicate", { label, type: node.type }));
            seenTypes.add(node.type);
            const size = node.defaultSize as { width?: unknown; height?: unknown } | undefined;
            if (!size || typeof size.width !== "number" || typeof size.height !== "number" || !Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0) {
                errors.push(t("nodeSizeInvalid", { label, type: node.type }));
            }
            // B2 沙箱节点：renderMode 只认 "sandbox"/"react"（缺省即 react）；sandbox 模式必须带
            // 非空 sandboxHtml 且不超上限（上限理由见 plugin-sandbox-bridge 的 SANDBOX_HTML_MAX_CHARS），
            // 缺失/超限都是硬拒绝；react 模式误带 sandboxHtml 只警告（渲染时会被忽略）。
            if (node.renderMode !== undefined && node.renderMode !== "sandbox" && node.renderMode !== "react") {
                errors.push(t("renderModeInvalid", { label, type: node.type }));
            } else if (node.renderMode === "sandbox") {
                if (typeof node.sandboxHtml !== "string" || !node.sandboxHtml) errors.push(t("sandboxHtmlMissing", { label, type: node.type }));
                else if (node.sandboxHtml.length > SANDBOX_HTML_MAX_CHARS) errors.push(t("sandboxHtmlTooLarge", { label, type: node.type, max: SANDBOX_HTML_MAX_CHARS }));
            } else if (node.sandboxHtml !== undefined) {
                warnings.push(t("sandboxHtmlUnused", { label, type: node.type }));
            }
        });
    }

    return errors.length ? { ok: false, errors } : { ok: true, warnings };
}

/** 能力面条目：key 对应 i18n 标签，high 表示高危（管理面标红提示）。 */
export type PluginCapability = { key: "nodes" | "customUi" | "sandboxRender" | "styles" | "setup" | "canvasRead" | "canvasWrite" | "aiGenerate" | "storage" | "network"; high: boolean };

/** 高危能力 key 集合（与 derivePluginCapabilities 的 high 标记同口径），供管理面按 key 标红。 */
export const HIGH_RISK_CAPABILITY_KEYS: ReadonlySet<string> = new Set(["setup", "canvasWrite", "aiGenerate", "network"]);

/**
 * 宿主对任意插件恒开放的能力面：不依赖具体插件的结构，只由宿主上下文决定（节点注册 +
 * 节点上下文恒开放的读/写/生成/存储 + 同页脚本固有的网络）。信任门在「未求值、还拿不到
 * 插件对象」时用它向用户展示启用后的最低能力面；与 derivePluginCapabilities 的恒在部分
 * 同口径，由 plugin-trust 的对账测试锁死防漂移。
 */
export const HOST_GRANTED_CAPABILITIES: PluginCapability[] = [
    { key: "nodes", high: false },
    { key: "canvasRead", high: false },
    { key: "canvasWrite", high: true },
    { key: "aiGenerate", high: true },
    { key: "storage", high: false },
    { key: "network", high: true },
];

/**
 * 由插件结构与宿主上下文推导的真实能力面（不是插件自报）：节点上下文对所有插件一律开放
 * 读画布 / 写画布（含删除节点、连线与触发生成）/ AI 生成 / 私有存储，同页脚本固有网络访问，
 * 所以这五项恒在；其余按结构特征（注册节点数、自定义界面、css、setup 钩子）逐项判定。
 */
export function derivePluginCapabilities(plugin: CanvasPlugin): PluginCapability[] {
    const capabilities: PluginCapability[] = [{ key: "nodes", high: false }];
    if (plugin.nodes.some((definition) => definition.Panel || definition.Content)) capabilities.push({ key: "customUi", high: false });
    // 沙箱渲染是另一维的能力标注：节点的渲染器跑在 iframe 里与页面隔离（桥协议见
    // plugin-sandbox-bridge），与同 realm 的 customUi 区分展示；它不改变 HOST_GRANTED 的
    // 恒开放面口径（插件包的 setup/工厂仍在页面内运行），所以不进恒在部分、不影响对账。
    if (plugin.nodes.some((definition) => (definition as { renderMode?: unknown }).renderMode === "sandbox")) capabilities.push({ key: "sandboxRender", high: false });
    if (plugin.css) capabilities.push({ key: "styles", high: false });
    if (plugin.setup) capabilities.push({ key: "setup", high: true });
    capabilities.push(
        { key: "canvasRead", high: false },
        { key: "canvasWrite", high: true },
        { key: "aiGenerate", high: true },
        { key: "storage", high: false },
        { key: "network", high: true },
    );
    return capabilities;
}
