// XHCY 访问密钥只存在当前浏览器的 localStorage：
// 不进画布工作流文件，避免导出/分享画布时把密钥带出去。
const STORAGE_KEY = "ic.ecommerce.xhcyApiKey";

export function getApiKey(): string {
    try {
        return window.localStorage.getItem(STORAGE_KEY) || "";
    } catch {
        return "";
    }
}

export function saveApiKey(value: string) {
    try {
        if (value.trim()) window.localStorage.setItem(STORAGE_KEY, value.trim());
        else window.localStorage.removeItem(STORAGE_KEY);
    } catch {
        // 隐私模式或存储被禁用时忽略：调用方仍可用当前输入框里的值
    }
}

// 单价是给「确认前先心里有数」用的，不参与计费。
// 中转站没有公开价格接口，所以由用户自己填；留空就只显示"1 次生图"。
const PRICING_KEY = "ic.ecommerce.pricing";

export type PricingSettings = {
    imagePrice?: number; // 单张生图价格（元）
    chatPrice?: number; // 单次对话价格（元），用于方案与成图检查
};

export function getPricing(): PricingSettings {
    try {
        const raw = window.localStorage.getItem(PRICING_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as PricingSettings;
        return {
            imagePrice: typeof parsed.imagePrice === "number" && parsed.imagePrice > 0 ? parsed.imagePrice : undefined,
            chatPrice: typeof parsed.chatPrice === "number" && parsed.chatPrice > 0 ? parsed.chatPrice : undefined,
        };
    } catch {
        return {};
    }
}

export function savePricing(next: PricingSettings) {
    try {
        window.localStorage.setItem(PRICING_KEY, JSON.stringify(next));
    } catch {
        // 忽略存储失败
    }
}

/** 给人看的金额文案；没配置单价时返回空串，不要伪造数字。 */
export function formatCost(parts: Array<{ label: string; count: number; unit?: number }>): string {
    const lines = parts
        .filter((item) => item.count > 0)
        .map((item) => {
            const total = item.unit ? item.unit * item.count : undefined;
            return `${item.label} ${item.count} 次${total !== undefined ? ` ≈ ¥${Number(total.toFixed(2))}` : ""}`;
        });
    return lines.join(" + ");
}
