import localforage from "localforage";

import { collectVideoNodeIds, sanitizeVideoPlaybackEntry, type VideoPlaybackEntry } from "@/lib/canvas/video-playback";

// 每视频的音量/静音/播放位置：与视频封面同口径，只存本地 IndexedDB，不写进节点数据，
// 也不参与导出和 WebDAV 同步（位置高频写入节点 metadata 会污染撤销历史并触发项目落盘）。
// 键为画布节点 id；条目内的 fingerprint 区分同一节点换源前后的视频。
const store = localforage.createInstance({ name: "xhcy-canvas", storeName: "video_playback" });
const cache = new Map<string, VideoPlaybackEntry | null>();

export async function loadVideoPlayback(nodeId: string): Promise<VideoPlaybackEntry | null> {
    const cached = cache.get(nodeId);
    if (cached !== undefined) return cached;
    const entry = sanitizeVideoPlaybackEntry(await store.getItem(nodeId).catch(() => null));
    // 读取期间可能已有更新的保存落进缓存，别用旧读数覆盖。
    if (!cache.has(nodeId)) cache.set(nodeId, entry);
    return cache.get(nodeId) ?? null;
}

// 保存失败（配额/隐私模式）静默降级为本次会话内记忆：这是观看偏好状态，
// 与封面/预览同口径，不为它弹错误打扰用户；内存缓存仍生效。
export function saveVideoPlayback(nodeId: string, entry: VideoPlaybackEntry) {
    cache.set(nodeId, entry);
    void store.setItem(nodeId, entry).catch(() => undefined);
}

// 孤儿清理：节点已不存在（且不在回收站/日志保留集里）的播放记录删除，与封面清理同批调用。
export async function cleanupUnusedVideoPlayback(usedData: unknown) {
    const usedIds = collectVideoNodeIds(usedData);
    const orphans: string[] = [];
    await store.iterate((_value, key) => {
        if (!usedIds.has(key)) orphans.push(key);
    });
    await Promise.all(
        orphans.map(async (key) => {
            cache.delete(key);
            await store.removeItem(key).catch(() => undefined);
        }),
    );
}
