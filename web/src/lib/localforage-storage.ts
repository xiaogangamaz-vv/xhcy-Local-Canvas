import localforage from "localforage";
import type { StateStorage } from "zustand/middleware";

localforage.config({
    name: "xhcy-canvas",
    storeName: "app_state",
});

/**
 * 写入结果通道：setItem 两条落盘路径（localforage + localStorage 回退）都失败时，
 * 以 (name, error) 通知订阅者；写入成功时以 (name, null) 通知。
 * 订阅者据此把保存失败显形到 UI 并安排重试，避免 fire-and-forget 静默丢数据。
 */
type StorageWriteListener = (name: string, error: Error | null) => void;
const writeListeners = new Set<StorageWriteListener>();

export function onStorageWriteResult(listener: StorageWriteListener) {
    writeListeners.add(listener);
    return () => {
        writeListeners.delete(listener);
    };
}

function notifyWriteResult(name: string, error: Error | null) {
    writeListeners.forEach((listener) => {
        try {
            listener(name, error);
        } catch {
            // 监听者自身的异常不能反过来破坏存储写入路径。
        }
    });
}

type PrimaryBackend = {
    getItem: (name: string) => Promise<string | null>;
    setItem: (name: string, value: string) => Promise<unknown>;
    removeItem: (name: string) => Promise<void>;
};
type LocalBackend = {
    getItem: (name: string) => string | null;
    setItem: (name: string, value: string) => void;
    removeItem: (name: string) => void;
};
/** 测试替身注入点（A1）：null 恢复真实 localforage/localStorage；生产代码不调用。 */
let testBackends: { primary: PrimaryBackend; local: LocalBackend } | null = null;
export function setStorageBackendsForTest(backends: { primary: PrimaryBackend; local: LocalBackend } | null) {
    testBackends = backends;
}
function primary(): PrimaryBackend {
    if (testBackends) return testBackends.primary;
    return {
        getItem: (name) => localforage.getItem<string>(name),
        setItem: (name, value) => localforage.setItem(name, value),
        removeItem: (name) => localforage.removeItem(name),
    };
}
function localBackend(): LocalBackend | null {
    if (testBackends) return testBackends.local;
    return typeof window === "undefined" ? null : window.localStorage;
}
function storageAvailable() {
    return testBackends !== null || typeof window !== "undefined";
}

/**
 * 画布项目键专用主库写入（A1）：只写 localforage 主库，成功才 resolve 并通知成功；
 * 失败 reject 并通知错误，绝不回退 localStorage——回退写成功而回读走主库旧值，
 * 会造成"显示已保存、重开回滚"的假成功。画布业务大 JSON 也不适合 localStorage。
 */
export async function writeCanvasPrimary(name: string, value: string): Promise<void> {
    if (!storageAvailable()) return;
    try {
        await primary().setItem(name, value);
    } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        notifyWriteResult(name, err);
        throw err;
    }
    notifyWriteResult(name, null);
}

/** 画布项目键专用主库读取（A1）：主库异常向上抛，不用 localStorage 旧值冒充现状。 */
export async function readCanvasPrimary(name: string): Promise<string | null> {
    if (!storageAvailable()) return null;
    return (await primary().getItem(name)) || null;
}

export const localForageStorage: StateStorage = {
    getItem: async (name) => {
        if (!storageAvailable()) return null;
        try {
            return (await primary().getItem(name)) || null;
        } catch {
            return localBackend()?.getItem(name) ?? null;
        }
    },
    setItem: async (name, value) => {
        if (!storageAvailable()) return;
        try {
            await primary().setItem(name, value);
            notifyWriteResult(name, null);
            return;
        } catch {
            // 非画布项目键保留既有行为：localforage 失败时回退 localStorage；回退也失败才算真失败。
        }
        try {
            const local = localBackend();
            if (!local) throw new Error("localStorage unavailable");
            local.setItem(name, value);
            notifyWriteResult(name, null);
        } catch (error) {
            notifyWriteResult(name, error instanceof Error ? error : new Error(String(error)));
        }
    },
    removeItem: async (name) => {
        if (!storageAvailable()) return;
        try {
            await primary().removeItem(name);
        } catch {
            localBackend()?.removeItem(name);
        }
    },
};
