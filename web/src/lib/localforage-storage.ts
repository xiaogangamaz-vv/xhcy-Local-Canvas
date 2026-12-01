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

export const localForageStorage: StateStorage = {
    getItem: async (name) => {
        if (typeof window === "undefined") return null;
        try {
            return (await localforage.getItem<string>(name)) || null;
        } catch {
            return window.localStorage.getItem(name);
        }
    },
    setItem: async (name, value) => {
        if (typeof window === "undefined") return;
        try {
            await localforage.setItem(name, value);
            notifyWriteResult(name, null);
            return;
        } catch {
            // localforage 失败时回退 localStorage；回退也失败（如配额耗尽）才算真失败。
        }
        try {
            window.localStorage.setItem(name, value);
            notifyWriteResult(name, null);
        } catch (error) {
            notifyWriteResult(name, error instanceof Error ? error : new Error(String(error)));
        }
    },
    removeItem: async (name) => {
        if (typeof window === "undefined") return;
        try {
            await localforage.removeItem(name);
        } catch {
            window.localStorage.removeItem(name);
        }
    },
};
