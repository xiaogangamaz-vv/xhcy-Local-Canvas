// 密钥净化层：生成记录落盘前统一过一遍，防止渠道 API key 经错误文本或任务数据进入持久化存储。
// 口径借鉴 Toonflow 的 mediaErrorMessage（错误脱敏）与 parseTaskData（恢复数据拒存秘密），
// 但本仓不整条拒绝记录——记录还要能显形失败原因，所以命中字段只替换该字段值并计数。
// 本模块是纯函数集，不读任何 store；已知秘密由调用方经 collectKnownSecrets 从渠道配置收集后传入。

export const SCRUBBED_VALUE = "***";

/** 已知秘密参与「原值替换」的最小长度：短于此值的串太容易与普通文本撞车，不作已知秘密处理（模式脱敏仍生效）。 */
export const MIN_KNOWN_SECRET_LENGTH = 8;

export type SecretConfigLike = {
    apiKey?: string | null;
    channels?: ReadonlyArray<{ apiKey?: string | null }> | null;
    archivedChannels?: ReadonlyArray<{ apiKey?: string | null }> | null;
};

/** 从渠道配置（顶层 apiKey + channels[].apiKey）收集已知秘密：去空、去短、去重，长串优先。 */
export function collectKnownSecrets(config: SecretConfigLike | null | undefined): string[] {
    const found = new Set<string>();
    const push = (value: unknown) => {
        if (typeof value !== "string") return;
        const trimmed = value.trim();
        if (trimmed.length >= MIN_KNOWN_SECRET_LENGTH) found.add(trimmed);
    };
    push(config?.apiKey);
    for (const channel of config?.channels ?? []) push(channel?.apiKey);
    for (const channel of config?.archivedChannels ?? []) push(channel?.apiKey);
    // 长串优先替换：短秘密若是长秘密的前缀，先换短的会把长串打碎、漏掉残余部分。
    return [...found].sort((a, b) => b.length - a.length);
}

export type ScrubResult = { text: string; scrubbedCount: number };

// 只认 "Bearer " 前缀后的非空白串；正文里单独出现的 token/key 等英文词不在射程内。
const BEARER_PATTERN = /(\bBearer\s+)([^\s"'<>\]\)},;]+)/gi;
// 只认出现在 ? 或 & 之后的凭据类参数名；不含 sig/signature——签名媒体 URL 的签名参数一旦被换掉，
// 历史里的图片/视频就打不开了，这类参数靠「已知秘密原值」一路兜底（真 key 出现在 URL 里照样被换）。
const CREDENTIAL_PARAM_PATTERN = /([?&](?:key|api[-_]?key|access[-_]?token|auth[-_]?token|token|authorization|secret|password|credentials?)=)([^&\s"'<>#]*)/gi;

function normalizeSecrets(knownSecrets: readonly string[]): string[] {
    const found = new Set<string>();
    for (const value of knownSecrets) {
        if (typeof value !== "string") continue;
        const trimmed = value.trim();
        if (trimmed.length >= MIN_KNOWN_SECRET_LENGTH) found.add(trimmed);
    }
    return [...found].sort((a, b) => b.length - a.length);
}

function replaceAllWithCount(text: string, needle: string): ScrubResult {
    const parts = text.split(needle);
    if (parts.length === 1) return { text, scrubbedCount: 0 };
    return { text: parts.join(SCRUBBED_VALUE), scrubbedCount: parts.length - 1 };
}

/**
 * 文本三路脱敏：
 * (a) 已知秘密原值（含其 encodeURIComponent 形态）逐字替换；
 * (b) "Bearer <token>" 模式：保留 Bearer 字样，值换 ***（已是 *** 的不重复计数，保证幂等）；
 * (c) URL 查询串中的凭据类参数值换 ***（参数名与边界见 CREDENTIAL_PARAM_PATTERN 注释）。
 */
export function scrubSecrets(text: string, knownSecrets: readonly string[]): ScrubResult {
    if (!text) return { text, scrubbedCount: 0 };
    let result = text;
    let count = 0;
    for (const secret of normalizeSecrets(knownSecrets)) {
        for (const form of new Set([secret, encodeURIComponent(secret)])) {
            const replaced = replaceAllWithCount(result, form);
            result = replaced.text;
            count += replaced.scrubbedCount;
        }
    }
    result = result.replace(BEARER_PATTERN, (match, prefix: string, token: string) => {
        if (token === SCRUBBED_VALUE) return match;
        count += 1;
        return `${prefix}${SCRUBBED_VALUE}`;
    });
    result = result.replace(CREDENTIAL_PARAM_PATTERN, (match, prefix: string, value: string) => {
        if (!value || value === SCRUBBED_VALUE) return match;
        count += 1;
        return `${prefix}${SCRUBBED_VALUE}`;
    });
    return { text: result, scrubbedCount: count };
}

/** 脱敏命中时附在错误文本末尾的注记文案（中文硬编码常量，locale 化由集成阶段统一处理）。 */
export function secretScrubNote(count: number): string {
    return `（已脱敏 ${count} 处疑似密钥）`;
}

/** 错误文本专用：脱敏后若有命中，末尾附一行注记——显形的仍是原文，只是其中的密钥已换掉，且换过这件事本身也显形。 */
export function scrubErrorText(error: string | undefined, knownSecrets: readonly string[]): string | undefined {
    if (error === undefined) return undefined;
    const { text, scrubbedCount } = scrubSecrets(error, knownSecrets);
    return scrubbedCount > 0 ? `${text}\n${secretScrubNote(scrubbedCount)}` : text;
}

// 字段名命中规则（抄 Toonflow parseTaskData 的秘密字段名口径）：只替换字符串值，
// 数字/布尔字段（如 tokenCount）不受影响；普通字段名（prompt、upstreamTaskId 等）不命中。
const SECRET_FIELD_PATTERN = /api[-_]?key|secret|token|password|authorization|cookie|credential|private[-_]?key|access[-_]?key|signature/i;

export type SanitizeResult<T> = { value: T; scrubbedCount: number };

/**
 * 持久化前的数据净化（不整条拒绝）：
 * - 字段名命中秘密规则且值为非空字符串 → 整值换 ***；
 * - 其余任意字符串值 → 过 scrubSecrets 三路；
 * - 数字/布尔/null 原样；Date/Blob/File 等非普通对象不深入、原样返回；不修改入参，返回新对象。
 */
export function sanitizeSecretsInData<T>(value: T, knownSecrets: readonly string[]): SanitizeResult<T> {
    let count = 0;
    const seen = new WeakSet<object>();
    const walk = (current: unknown, fieldName?: string): unknown => {
        if (typeof current === "string") {
            if (fieldName && SECRET_FIELD_PATTERN.test(fieldName) && current.trim()) {
                count += 1;
                return SCRUBBED_VALUE;
            }
            const scrubbed = scrubSecrets(current, knownSecrets);
            count += scrubbed.scrubbedCount;
            return scrubbed.text;
        }
        if (Array.isArray(current)) {
            if (seen.has(current)) return current;
            seen.add(current);
            return current.map((item) => walk(item));
        }
        if (current && typeof current === "object") {
            const proto = Object.getPrototypeOf(current) as unknown;
            if (proto !== Object.prototype && proto !== null) return current;
            if (seen.has(current)) return current;
            seen.add(current);
            const next: Record<string, unknown> = {};
            for (const [key, item] of Object.entries(current as Record<string, unknown>)) next[key] = walk(item, key);
            return next;
        }
        return current;
    };
    return { value: walk(value) as T, scrubbedCount: count };
}
