import { getMediaBlob } from "@/services/file-storage";
import { ensureVideoPoster } from "@/services/image-storage";
import type { CanvasNodeMetadata } from "@/types/canvas";

export type VideoPosterSourceKind = "stored" | "remote" | "direct" | "none";

type VideoSourceMeta = Pick<CanvasNodeMetadata, "storageKey" | "content">;

// 封面缓存键：本地媒体用 storageKey（跨会话稳定）；没有 storageKey 时用内容 URL 本身（远程直链跨会话不变，blob:/data: 仅本会话有效）。
export function videoPosterKey(metadata?: VideoSourceMeta | null) {
    if (!metadata) return undefined;
    if (metadata.storageKey) return metadata.storageKey;
    if (metadata.content) return `url:${metadata.content}`;
    return undefined;
}

// 来源形态决定截帧可行性：stored/direct 是同源数据，captureVideoFrame 可截帧；
// remote 是跨源 URL，目标站点没给 CORS 时截帧必然失败，调用方据此走降级（原生播放器）。
export function classifyVideoPosterSource(metadata?: VideoSourceMeta | null): VideoPosterSourceKind {
    if (!metadata?.content && !metadata?.storageKey) return "none";
    if (metadata.storageKey) return "stored";
    if (/^https?:\/\//i.test(metadata.content || "")) return "remote";
    return "direct";
}

// 触发首帧封面抽取（已缓存/已失败/抽取中的去重在 image-storage 的 ensureVideoPoster 里）。
// 本地媒体先从 media 库取 Blob 生成临时对象 URL 再抽帧，避免节点 content 里的对象 URL 已被回收导致抽帧失败；临时 URL 抽完即回收。
export function requestVideoPoster(metadata?: CanvasNodeMetadata | null) {
    const key = videoPosterKey(metadata);
    if (!key || !metadata) return;
    if (metadata.storageKey) {
        void getMediaBlob(metadata.storageKey)
            .then((blob) => {
                if (blob) {
                    const url = URL.createObjectURL(blob);
                    ensureVideoPoster(key, url, () => URL.revokeObjectURL(url));
                } else if (metadata.content) {
                    ensureVideoPoster(key, metadata.content);
                }
            })
            .catch(() => {
                if (metadata.content) ensureVideoPoster(key, metadata.content);
            });
        return;
    }
    if (metadata.content) ensureVideoPoster(key, metadata.content);
}
