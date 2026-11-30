// 测试环境补齐 Vite 构建期注入的全局常量与浏览器存储桩。
(globalThis as Record<string, unknown>).__APP_VERSION__ = "test";
if (typeof globalThis.localStorage === "undefined") {
    const data = new Map<string, string>();
    (globalThis as Record<string, unknown>).localStorage = {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
        removeItem: (key: string) => void data.delete(key),
        clear: () => data.clear(),
    };
}
