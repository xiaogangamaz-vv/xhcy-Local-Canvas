/**
 * 插件信任门（B1）：新安装或源码变化的节点插件先落「未信任」态——只登记来源、源码与
 * 哈希，不求值、不注册节点、不注入 CSS、不跑 setup；用户在插件管理面看完能力面并显式
 * 点「信任并启用」后，才按当前源码哈希记下信任并走加载执行。源码哈希一变，信任自动
 * 失效回到未信任；撤销信任即停用并注销节点。
 *
 * 诚实口径：信任门是「执行前同意」，不是隔离——被信任的插件代码仍与页面同 realm 运行
 * （见 plugin-admission.ts 的口径与管理面文案）。哈希只作变更检测：与源码同存于本地
 * 存储，能防的是「装时一份代码、跑时另一份」的静默替换，不是防本地篡改，所以沿用仓库
 * 已有的 djb2 指纹算法（与 input-fingerprint 同算法），不冒充密码学签名。
 *
 * 未求值前拿不到插件 id，未信任记录先按来源 URL 登记（pending）；信任求值得到真实 id
 * 后转为正式记录，信任注册表按「插件 id → 源码哈希」记账。
 */

export type PluginTrustState = "untrusted" | "trusted" | "rejected";

/** 源码指纹：djb2 + 长度，只认内容构成；同一源码恒同值，改一字即变。 */
export function hashPluginSource(source: string): string {
    let hash = 5381;
    for (let i = 0; i < source.length; i++) hash = ((hash << 5) + hash + source.charCodeAt(i)) | 0;
    return `djb2:${(hash >>> 0).toString(16)}:${source.length}`;
}

/** 信任注册表：version 信封，按插件 id 记「被信任的源码哈希 + 信任时间」。 */
export type PluginTrustRegistry = {
    version: 1;
    entries: Record<string, { sourceHash: string; trustedAt: string }>;
};

export function emptyPluginTrustRegistry(): PluginTrustRegistry {
    return { version: 1, entries: {} };
}

/** 记下信任（不可变更新）：该 id 的插件仅当源码哈希与此处一致时才算已信任。 */
export function grantPluginTrust(registry: PluginTrustRegistry, pluginId: string, sourceHash: string, trustedAt: string): PluginTrustRegistry {
    return { version: 1, entries: { ...registry.entries, [pluginId]: { sourceHash, trustedAt } } };
}

/** 撤销信任（不可变更新）：删掉该 id 的条目，插件立即回到未信任态。 */
export function revokePluginTrust(registry: PluginTrustRegistry, pluginId: string): PluginTrustRegistry {
    if (!(pluginId in registry.entries)) return registry;
    const entries = { ...registry.entries };
    delete entries[pluginId];
    return { version: 1, entries };
}

/**
 * 由「当前源码哈希 + 准入拒绝原因 + 信任注册表」推导信任态：
 * 有准入拒绝原因恒为 rejected（同一源码不进信任流程，源码变化清掉原因后才重新可信任）；
 * 否则注册表里该 id 的哈希与当前源码哈希一致才算 trusted，其余一律 untrusted。
 */
export function pluginTrustState(pluginId: string, sourceHash: string | undefined, registry: PluginTrustRegistry, admissionErrors?: string[]): PluginTrustState {
    if (admissionErrors?.length) return "rejected";
    if (!sourceHash) return "untrusted";
    return registry.entries[pluginId]?.sourceHash === sourceHash ? "trusted" : "untrusted";
}

/** pending 记录的信任态：从未求值过，只有「未信任」与「信任尝试后被准入拒绝」两态。 */
export function pendingTrustState(admissionErrors?: string[]): PluginTrustState {
    return admissionErrors?.length ? "rejected" : "untrusted";
}

/**
 * 求值闸门：一切「自动」求值（启动加载、重新启用已登记记录）都必须过这道判定——
 * 非 trusted 一律不调用 evaluate，未信任插件的模块求值次数恒为 0。
 * 只有用户显式点「信任并启用」的那一次求值不走这里（那是同意动作本身）。
 */
export async function evaluateIfTrusted<T>(state: PluginTrustState, evaluate: () => Promise<T>): Promise<T | null> {
    if (state !== "trusted") return null;
    return evaluate();
}
