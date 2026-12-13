// 视频节点播放状态（音量/静音/播放位置）的纯逻辑：持久化在 services/video-playback-storage
// 的本地 IndexedDB 里（与视频封面同口径，不写进节点数据——位置高频写入节点 metadata 会
// 污染撤销历史并触发项目落盘/多标签冲突检查）。本文件只放可单测的判定与钳制。

export type VideoPlaybackEntry = {
    /** 写入时的视频指纹（storageKey 优先，否则 content）；换源后指纹不一致，位置不恢复、音量保留。 */
    fingerprint: string;
    volume: number;
    muted: boolean;
    /** 秒。 */
    position: number;
    updatedAt: number;
};

/** timeupdate 触发的位置保存节流间隔：播放中至多每 2s 写一次本地库。 */
export const VIDEO_PLAYBACK_SAVE_INTERVAL_MS = 2000;
/** 恢复位置距结尾不超过该秒数视为已播完，从头开始，避免卡在最后一帧无法播。 */
export const VIDEO_RESTORE_END_EPSILON_SECONDS = 1;
/** 小于该秒数的位置不值得恢复（与从头播无区别），按 0 处理。 */
export const VIDEO_RESTORE_MIN_SECONDS = 0.5;

type VideoSourceMeta = { storageKey?: string; content?: string } | null | undefined;

// 指纹与封面键同思路：本地媒体用 storageKey（跨会话稳定），否则用 content 本身
// （远程直链跨会话不变；blob:/data: 无 storageKey 时跨会话失效，位置不恢复、降级为从头播）。
export function videoPlaybackFingerprint(metadata?: VideoSourceMeta) {
    return metadata?.storageKey || metadata?.content || "";
}

export function clampVolume(volume: number) {
    if (!Number.isFinite(volume)) return 1;
    return Math.min(1, Math.max(0, volume));
}

// 恢复位置钳制：无效/太靠前/已播完（接近结尾）一律回 0；duration 未知（NaN）时原样返回
// 交给浏览器排队 seek（seek 越界会触发 ended，保存侧随之把位置清零，不会卡死）；
// 直播流 duration=Infinity 不恢复。
export function clampRestorePosition(position: number, duration: number) {
    if (!Number.isFinite(position) || position <= VIDEO_RESTORE_MIN_SECONDS) return 0;
    if (duration === Number.POSITIVE_INFINITY) return 0;
    if (!Number.isFinite(duration) || duration <= 0) return position;
    if (position >= duration - VIDEO_RESTORE_END_EPSILON_SECONDS) return 0;
    return Math.min(position, duration);
}

// 是否把恢复位置 seek 到元素上：只在元素还没真正播起来（currentTime 接近 0）时应用，
// 条目晚到（本地库读取慢于用户点播）时不把正在看的进度拽走。
export function shouldApplyRestoreSeek(currentTime: number, restorePosition: number) {
    return restorePosition > VIDEO_RESTORE_MIN_SECONDS && currentTime < 1 && Math.abs(currentTime - restorePosition) > VIDEO_RESTORE_MIN_SECONDS;
}

export function shouldSavePlaybackPosition(lastSavedAt: number, now: number, intervalMs = VIDEO_PLAYBACK_SAVE_INTERVAL_MS) {
    return now - lastSavedAt >= intervalMs;
}

// 截当前帧时若播放器未挂载（海报态），用记住的位置作为当前帧位置；换源后不沿用旧位置。
export function playbackPositionForCapture(entry: VideoPlaybackEntry | null | undefined, fingerprint: string) {
    if (!entry || entry.fingerprint !== fingerprint || !Number.isFinite(entry.position)) return 0;
    return Math.max(0, entry.position);
}

// 本地库读出的数据不可信（旧版本/手工改动）：逐字段校验，坏条目按无记录处理。
export function sanitizeVideoPlaybackEntry(value: unknown): VideoPlaybackEntry | null {
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    if (typeof record.fingerprint !== "string") return null;
    return {
        fingerprint: record.fingerprint,
        volume: clampVolume(typeof record.volume === "number" ? record.volume : 1),
        muted: record.muted === true,
        position: typeof record.position === "number" && Number.isFinite(record.position) ? Math.max(0, record.position) : 0,
        updatedAt: typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt) ? record.updatedAt : 0,
    };
}

// 孤儿清理的保留集：仍在用的视频节点 id（项目/回收站/日志里出现的都算）。
export function collectVideoNodeIds(value: unknown, ids = new Set<string>()) {
    if (!value || typeof value !== "object") return ids;
    const record = value as Record<string, unknown>;
    if (record.type === "video" && typeof record.id === "string" && record.id) ids.add(record.id);
    Object.values(record).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectVideoNodeIds(child, ids)) : collectVideoNodeIds(item, ids)));
    return ids;
}
