import { registerNodeDefinitions, unregisterPluginNodes } from "@/lib/canvas/node-registry";
import { derivePluginCapabilities, validatePluginManifest } from "@/lib/canvas/plugin-admission";
import { getPluginRuntime } from "@/lib/canvas/plugin-runtime";
import { registerPreinstalledNodes, restorePreinstalledNodes } from "@/lib/canvas/preinstalled-nodes";
import { evaluateIfTrusted, hashPluginSource, pluginTrustState, type PluginTrustState } from "@/lib/canvas/plugin-trust";
import { usePluginStore, type DeclaredPluginMeta, type InstalledPlugin } from "@/stores/canvas/use-plugin-store";
import type { CanvasPlugin } from "@/types/canvas-plugin";
import i18n from "@/i18n";

const cleanups = new Map<string, () => void>();

type Evaluation = { ok: true; plugin: CanvasPlugin; warnings: string[] } | { ok: false; errors: string[] };

// A remote plugin may export CanvasPlugin directly or a factory that receives runtime and returns CanvasPlugin.
// The factory uses runtime.React so the bundle does not need its own React copy.
// 求值 = 执行面：Blob import 会跑模块顶层代码、工厂调用会跑插件代码，所以本函数只允许在
// 信任门放行后调用（用户点「信任并启用」的同意求值，或已信任记录的启用/启动加载）。
// 准入（G2）在求值之后、激活之前判定：硬拒绝返回 errors，setup/css/节点注册一步都不走。
async function evaluatePluginSource(source: string): Promise<Evaluation> {
    const blob = new Blob([source], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    try {
        const mod = (await import(/* @vite-ignore */ url)) as { default?: unknown; plugin?: unknown };
        const exported = mod.default ?? mod.plugin;
        const plugin = typeof exported === "function" ? (exported as (runtime: unknown) => unknown)(getPluginRuntime()) : exported;
        const admission = validatePluginManifest(plugin, getPluginRuntime().version);
        if (!admission.ok) return { ok: false, errors: admission.errors };
        return { ok: true, plugin: plugin as CanvasPlugin, warnings: admission.warnings };
    } catch (error) {
        // 模块求值本身抛错（语法错误、顶层代码异常）同样意味着这份源码永远跑不起来，
        // 与准入硬拒绝同口径落 errors，由信任态呈现为「已拒绝」而不是静默失败。
        return { ok: false, errors: [error instanceof Error ? error.message : String(error)] };
    } finally {
        URL.revokeObjectURL(url);
    }
}

// Admission outcome persisted on the install record so the manager can show the declared
// permissions, the derived capability surface and any warnings without re-evaluating.
function admissionFields(plugin: CanvasPlugin, warnings: string[]) {
    return {
        permissions: plugin.permissions ? [...plugin.permissions] : [],
        capabilities: derivePluginCapabilities(plugin).map((capability) => capability.key),
        admissionWarnings: warnings,
    };
}

export function activatePlugin(plugin: CanvasPlugin) {
    registerNodeDefinitions(plugin.nodes, plugin.id);
    const runtime = getPluginRuntime();
    const disposers: Array<() => void> = [];
    // Inject declared styles when enabled and remove them when disabled or uninstalled.
    if (plugin.css) disposers.push(runtime.injectCSS(plugin.css, plugin.id));
    const cleanup = plugin.setup?.(runtime);
    if (typeof cleanup === "function") disposers.push(cleanup);
    if (disposers.length) cleanups.set(plugin.id, () => disposers.forEach((dispose) => dispose()));
}

export function deactivatePlugin(pluginId: string) {
    cleanups.get(pluginId)?.();
    cleanups.delete(pluginId);
    unregisterPluginNodes(pluginId);
    // 预装等价节点（memo/全景）回落：同名插件停用/卸载后类型仍开箱可用，不落缺失占位。
    restorePreinstalledNodes(pluginId);
}

// 失败原文摘录：单行化并截断，够定位问题又不把整页 HTML 灌进管理面。
function bodyExcerpt(body: string) {
    const flat = body.replace(/\s+/g, " ").trim();
    return flat.length > 200 ? `${flat.slice(0, 200)}…` : flat;
}

async function fetchPluginSource(url: string) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(i18n.t("canvas.pluginErrors.downloadFailed", { status: response.status }));
    const source = await response.text();
    // 死链常被 SPA fallback 掩成 200 的首页 HTML：JS 模块不可能以 <!doctype/<html 开头，
    // 命中即判定链接已失效并带原文报错，绝不把 HTML 当插件源码暂存为待信任。
    if (/^\s*(<!doctype\s+html|<html[\s>])/i.test(source)) {
        throw new Error(`${i18n.t("canvas.pluginErrors.htmlInsteadOfPlugin")}：${bodyExcerpt(source)}`);
    }
    return source;
}

// Add a cache-busting parameter so watch builds load the latest output.
function withCacheBust(url: string) {
    return `${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`;
}

function recordTrustState(record: InstalledPlugin): PluginTrustState {
    return pluginTrustState(record.id, record.sourceHash, usePluginStore.getState().trust, record.admissionErrors);
}

// 登记一份新源码到已有记录：换源码即可能换信任——哈希变了信任自动失效（状态推导得出），
// 旧源码的准入结论（能力面/警告/拒绝原因）一并清掉；正在运行的先停用注销。
// 返回源码是否变化，供调用方决定是否需要重新求值激活。
function applySourceToRecord(record: InstalledPlugin, source: string): { record: InstalledPlugin; changed: boolean } {
    const sourceHash = hashPluginSource(source);
    const changed = sourceHash !== record.sourceHash;
    deactivatePlugin(record.id);
    const next: InstalledPlugin = { ...record, source, sourceHash, enabled: changed ? false : record.enabled };
    if (changed) {
        delete next.permissions;
        delete next.capabilities;
        delete next.admissionWarnings;
        delete next.admissionErrors;
        delete next.loadError;
    }
    usePluginStore.getState().upsert(next);
    return { record: next, changed };
}

/**
 * 登记（发现/安装）一份插件源码：只算哈希、落记录，一步求值都不发生。
 * 已有同 URL 的正式记录 → 走换源码路径（哈希变化即回未信任）；否则落 pending 待信任。
 */
export function stagePlugin(url: string, source: string, opts?: { official?: boolean; local?: boolean; declared?: DeclaredPluginMeta }) {
    const store = usePluginStore.getState();
    const existing = store.plugins.find((item) => item.url === url);
    if (existing) {
        const { changed } = applySourceToRecord(existing, source);
        return { kind: "record" as const, id: existing.id, changed };
    }
    const sourceHash = hashPluginSource(source);
    const previous = store.pending.find((item) => item.url === url);
    store.upsertPending({
        url,
        source,
        sourceHash,
        official: opts?.official,
        local: opts?.local,
        declared: opts?.declared ?? previous?.declared,
        // 源码没变时保留上次的准入拒绝原因（仍是已拒绝态）；变了就清掉，重新可信任。
        ...(previous && previous.sourceHash === sourceHash && previous.admissionErrors ? { admissionErrors: previous.admissionErrors } : {}),
    });
    return { kind: "pending" as const, changed: previous ? previous.sourceHash !== sourceHash : true };
}

// Install or stage a plugin from a URL. B1 起安装只登记不执行：源码落 pending（或更新已有
// 记录），用户在管理面点「信任并启用」后才求值激活。bustCache 绕过 HTTP/CDN 缓存用于升级，
// 但落盘的 URL 保持干净（不带时间戳参数）。
export async function installPluginFromUrl(url: string, opts?: { official?: boolean; bustCache?: boolean; declared?: DeclaredPluginMeta }) {
    const source = await fetchPluginSource(opts?.bustCache ? withCacheBust(url) : url);
    return stagePlugin(url, source, opts);
}

export async function updatePlugin(record: InstalledPlugin) {
    // Upgrades must fetch the latest output and therefore always bypass caches.
    const source = await fetchPluginSource(withCacheBust(record.url));
    const { record: next, changed } = applySourceToRecord(record, source);
    if (!changed && record.enabled && recordTrustState(next) === "trusted") {
        // 源码未变、信任仍有效且原本启用：直接按新缓存重新激活，更新体验与从前一致。
        await activateRecord(next, source);
    }
    return { changed, state: recordTrustState(usePluginStore.getState().plugins.find((item) => item.id === record.id) ?? next) };
}

// 求值并激活一份已登记记录（调用方必须已确认信任态或刚记下信任）。准入硬拒绝时把原因
// 落回记录（转已拒绝态）并返回 false；求值/激活成功清掉历史失败信息。
async function activateRecord(record: InstalledPlugin, source: string): Promise<boolean> {
    const evaluation = await evaluatePluginSource(source);
    const store = usePluginStore.getState();
    if (!evaluation.ok) {
        store.setAdmissionErrors(record.id, evaluation.errors);
        store.setEnabled(record.id, false);
        return false;
    }
    deactivatePlugin(record.id); // Replace the previous version's registrations.
    // 以 store 里的最新记录为底（enabled 等标志可能刚被调用方改过），只刷新源码与准入字段。
    const fresh = store.plugins.find((item) => item.id === record.id) ?? record;
    store.upsert({ ...fresh, source, sourceHash: hashPluginSource(source), ...admissionFields(evaluation.plugin, evaluation.warnings) });
    store.setAdmissionErrors(record.id, null);
    store.setLoadError(record.id, null);
    activatePlugin(evaluation.plugin);
    return true;
}

/**
 * 「信任并启用」——信任门唯一的同意求值入口，pending 与正式记录两条路径：
 * 求值 → 准入硬拒绝则原因落记录、转已拒绝态、绝不激活；通过则按 id+源码哈希记信任、
 * 转正式记录并激活。pending 求值出的 id 若与已有记录撞车，按既有「替换旧版本」口径处理。
 */
export async function trustPlugin(target: { pendingUrl?: string; recordId?: string }): Promise<{ ok: boolean; name?: string; errors?: string[] }> {
    const store = usePluginStore.getState();
    if (target.pendingUrl) {
        const pending = store.pending.find((item) => item.url === target.pendingUrl);
        if (!pending) return { ok: false, errors: ["pending record not found"] };
        const evaluation = await evaluatePluginSource(pending.source);
        if (!evaluation.ok) {
            store.setPendingAdmissionErrors(pending.url, evaluation.errors);
            return { ok: false, errors: evaluation.errors };
        }
        const plugin = evaluation.plugin;
        const previous = store.plugins.find((item) => item.id === plugin.id);
        if (previous) deactivatePlugin(previous.id);
        store.grantTrust(plugin.id, pending.sourceHash);
        store.upsert({
            id: plugin.id,
            name: plugin.name || plugin.id,
            version: plugin.version || "0.0.0",
            description: plugin.description,
            url: pending.url,
            source: pending.source,
            sourceHash: pending.sourceHash,
            enabled: true,
            official: pending.official,
            local: pending.local,
            ...admissionFields(plugin, evaluation.warnings),
        });
        store.removePending(pending.url);
        activatePlugin(plugin);
        return { ok: true, name: plugin.name || plugin.id };
    }
    const record = store.plugins.find((item) => item.id === target.recordId);
    if (!record) return { ok: false, errors: ["plugin record not found"] };
    const evaluation = await evaluatePluginSource(record.source);
    if (!evaluation.ok) {
        store.setAdmissionErrors(record.id, evaluation.errors);
        store.setEnabled(record.id, false);
        return { ok: false, errors: evaluation.errors };
    }
    store.grantTrust(record.id, record.sourceHash ?? hashPluginSource(record.source));
    store.setEnabled(record.id, true);
    // 直接用上面这次求值的结果激活，不二次求值（模块顶层代码只许跑一遍）。
    deactivatePlugin(record.id);
    store.upsert({ ...record, enabled: true, ...admissionFields(evaluation.plugin, evaluation.warnings) });
    store.setAdmissionErrors(record.id, null);
    store.setLoadError(record.id, null);
    activatePlugin(evaluation.plugin);
    return { ok: true, name: record.name };
}

/** 撤销信任：停用、注销节点注册、删信任条目；画布上已放置的节点回到未知节点占位呈现。 */
export function revokePluginTrust(id: string) {
    deactivatePlugin(id);
    const store = usePluginStore.getState();
    store.setEnabled(id, false);
    store.revokeTrust(id);
}

export async function setPluginEnabled(record: InstalledPlugin, enabled: boolean) {
    const store = usePluginStore.getState();
    if (!enabled) {
        store.setEnabled(record.id, false);
        deactivatePlugin(record.id);
        return;
    }
    // 启用是自动求值路径：未信任（含源码已变化）一律拒绝，先走「信任并启用」。
    if (recordTrustState(record) !== "trusted") throw new Error(i18n.t("canvas.plugins.trustRequired"));
    store.setEnabled(record.id, true);
    try {
        // Reload local plugins from their URL when enabled because the cached source may be stale.
        const source = record.local ? await fetchPluginSource(withCacheBust(record.url)) : record.source;
        if (record.local && hashPluginSource(source) !== record.sourceHash) {
            // 本地源码在禁用期间变了：登记新源码并回未信任，不按旧信任放行新代码。
            applySourceToRecord({ ...record, enabled: true }, source);
            store.setLoadError(record.id, i18n.t("canvas.plugins.sourceChanged"));
            return;
        }
        const activated = await activateRecord(record, source);
        if (!activated) throw new Error((store.plugins.find((item) => item.id === record.id)?.admissionErrors ?? []).join("；"));
    } catch (error) {
        // Keep the failure on the record so it stays visible in the manager, not just in a toast.
        store.setLoadError(record.id, error instanceof Error ? error.message : String(error));
        throw error;
    }
}

export function uninstallPlugin(id: string) {
    deactivatePlugin(id);
    usePluginStore.getState().remove(id);
}

let loaded = false;

// Load installed and enabled plugins at application startup. B1：只有「已启用且已信任
// （注册表哈希与缓存源码一致）」的记录才求值激活；未信任/已拒绝记录连求值都不发生。
export async function ensurePluginsLoaded() {
    if (loaded) return;
    loaded = true;
    registerPreinstalledNodes(); // 先注册预装等价节点，已安装的同名插件随后激活覆盖。
    await usePluginStore.persist.rehydrate();
    await loadLocalPlugins(); // Stage local plugins first (no evaluation), then activate trusted enabled records.
    const records = usePluginStore.getState().plugins.filter((record) => record.enabled);
    await Promise.all(
        records.map(async (record) => {
            const state = recordTrustState(record);
            await evaluateIfTrusted(state, async () => {
                try {
                    // Local plugins use the latest output; other plugins use their cached source.
                    const source = record.local ? await fetchPluginSource(withCacheBust(record.url)) : record.source;
                    if (record.local && hashPluginSource(source) !== record.sourceHash) {
                        // 本地源码已变化：登记新源码、回未信任，本次启动不执行新代码。
                        applySourceToRecord(record, source);
                        usePluginStore.getState().setLoadError(record.id, i18n.t("canvas.plugins.sourceChanged"));
                        return;
                    }
                    await activateRecord(record, source);
                } catch (error) {
                    console.error(`[plugin] Failed to load: ${record.id}`, error);
                    usePluginStore.getState().setLoadError(record.id, error instanceof Error ? error.message : String(error));
                }
            });
        }),
    );
    await loadDevPlugins();
}

export const LOCAL_PLUGIN_INDEX_URL = "/plugins/index.json";

// Discover local plugins from web/public/plugins and stage them without evaluating anything.
// New discoveries land in pending (untrusted); known URLs only refresh the staged/recorded
// source, and a changed hash drops the record back to untrusted (see applySourceToRecord).
// 口径：index.json 由 vite 插件恒生成（dev 中间件实时列目录、build 产出静态资产），
// 没放任何本地插件时它是空数组 []——那才是正常空状态，静默即可。404、网络失败、
// SPA fallback 的 200 HTML、坏 JSON、非字符串数组都不是正常状态，而是部署/发现故障，
// 必须进 loadIssues 在插件管理界面红色区带原文（URL 为键、状态/解析错误为值）显形，
// 禁止静默跳过。导出仅为单测可直接驱动发现阶段。
export async function loadLocalPlugins() {
    const store = usePluginStore.getState();
    let urls: string[];
    try {
        const response = await fetch(LOCAL_PLUGIN_INDEX_URL);
        const body = await response.text();
        if (!response.ok) {
            // HTTP 状态由代码恒拼接（不依赖文案占位），保证红色区永远带状态原文。
            throw new Error(`${i18n.t("canvas.pluginErrors.indexDownloadFailed")} (HTTP ${response.status})：${bodyExcerpt(body)}`);
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(body);
        } catch (error) {
            throw new Error(`${i18n.t("canvas.pluginErrors.indexParseFailed")}：${error instanceof Error ? error.message : String(error)}`);
        }
        if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
            throw new Error(`${i18n.t("canvas.pluginErrors.indexInvalidShape")}：${bodyExcerpt(body)}`);
        }
        urls = parsed;
    } catch (error) {
        console.error(`[plugin] Failed to discover local plugin index: ${LOCAL_PLUGIN_INDEX_URL}`, error);
        store.setLoadIssue(LOCAL_PLUGIN_INDEX_URL, error instanceof Error ? error.message : String(error));
        return;
    }
    store.setLoadIssue(LOCAL_PLUGIN_INDEX_URL, null);
    // 索引已恢复：清掉不再被索引列出的陈旧发现失败，避免修好后仍常驻红错。
    for (const key of Object.keys(usePluginStore.getState().loadIssues)) {
        if (!urls.includes(key)) store.setLoadIssue(key, null);
    }
    await Promise.all(
        urls.map(async (url: string) => {
            try {
                const source = await fetchPluginSource(withCacheBust(url));
                stagePlugin(url, source, { local: true });
                store.setLoadIssue(url, null);
            } catch (error) {
                console.error(`[plugin] Failed to discover local plugin: ${url}`, error);
                // Discovery failures have no plugin id yet; surface them in the manager keyed by URL.
                store.setLoadIssue(url, error instanceof Error ? error.message : String(error));
            }
        }),
    );
}

// During local development, refetch VITE_DEV_PLUGINS URLs without caching or persistence on every startup.
// 开发插件由开发者本人在环境变量里显式配置，配置动作本身即信任，不走信任门（口径见交付说明）。
async function loadDevPlugins() {
    const raw = import.meta.env.VITE_DEV_PLUGINS;
    if (!raw) return;
    const urls = raw.split(",").map((item) => item.trim()).filter(Boolean);
    await Promise.all(
        urls.map(async (url) => {
            try {
                const source = await fetchPluginSource(withCacheBust(url));
                const evaluation = await evaluatePluginSource(source);
                if (!evaluation.ok) {
                    console.error(`[plugin] Dev plugin rejected: ${url}`, evaluation.errors);
                    return;
                }
                deactivatePlugin(evaluation.plugin.id);
                activatePlugin(evaluation.plugin);
                console.info(`[plugin] Dev plugin loaded: ${evaluation.plugin.id} (${url})`);
            } catch (error) {
                console.error(`[plugin] Failed to load dev plugin: ${url}`, error);
            }
        }),
    );
}
