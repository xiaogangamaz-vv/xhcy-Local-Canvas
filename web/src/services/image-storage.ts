import localforage from "localforage";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { withLocalProxy } from "@/stores/use-config-store";
import { createImageThumbnail } from "@/lib/image-thumbnail";
import { captureVideoFrame } from "@/lib/canvas/canvas-video-frame";

export type UploadedImage = {
    url: string;
    storageKey?: string;
    width: number;
    height: number;
    bytes: number;
    mimeType: string;
};

const store = localforage.createInstance({ name: "xhcy-canvas", storeName: "image_files" });
const previewStore = localforage.createInstance({ name: "xhcy-canvas", storeName: "image_previews" });
const imageLogStore = localforage.createInstance({ name: "xhcy-canvas", storeName: "image_generation_logs" });
const videoLogStore = localforage.createInstance({ name: "xhcy-canvas", storeName: "video_generation_logs" });
const objectUrls = new Map<string, string>();
const previewUrls = new Map<string, string>();
const previewListeners = new Set<() => void>();
let previewRevision = 0;
// 按 storageKey 分片的订阅：节点面只订阅自己那张图/封面的 key，任一预览就绪不再广播全部节点。
// 全局订阅保留给侧栏/素材库等一次展示多张图的列表面。
const previewKeyListeners = new Map<string, Set<() => void>>();
const previewKeyRevisions = new Map<string, number>();

function notifyPreviewChanged(storageKey: string) {
    previewRevision += 1;
    previewKeyRevisions.set(storageKey, (previewKeyRevisions.get(storageKey) || 0) + 1);
    previewListeners.forEach((listener) => listener());
    previewKeyListeners.get(storageKey)?.forEach((listener) => listener());
}
let previewQueue: Promise<unknown> = Promise.resolve();
const IMAGE_PREVIEW_VERSION = 1;
const IMAGE_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const IMAGE_REMOTE_LOAD_TIMEOUT_MS = 10 * 60_000;
const IMAGE_DECODE_TIMEOUT_MS = 10_000;
const IMAGE_RESPONSE_ERROR = "ImageResponseError";
const IMAGE_TIMEOUT_ERROR = "ImageTimeoutError";

type StoredImagePreview = { version: number; blob?: Blob };

type ImageReadOptions = { signal?: AbortSignal };

export async function uploadImage(input: string | Blob, options?: ImageReadOptions): Promise<UploadedImage> {
    if (typeof input !== "string") return storeImage(input, options);

    let blob: Blob;
    try {
        blob = await fetchImageBlob(input, options);
    } catch (error) {
        if (options?.signal?.aborted || isNamedError(error, IMAGE_RESPONSE_ERROR) || isNamedError(error, IMAGE_TIMEOUT_ERROR) || !/^https?:\/\//i.test(input)) throw error;
        const meta = await loadImageMeta(input, options, IMAGE_REMOTE_LOAD_TIMEOUT_MS);
        if (!meta) throw error;
        return { url: input, width: meta.width, height: meta.height, bytes: 0, mimeType: "" };
    }
    return storeImage(blob, options);
}

async function storeImage(blob: Blob, options?: ImageReadOptions): Promise<UploadedImage> {
    const storageKey = `image:${nanoid()}`;
    const url = URL.createObjectURL(blob);
    try {
        const meta = await loadImageMeta(url, options);
        if (!meta) throw new Error(i18n.t("common.imageReadFailed"));
        throwIfAborted(options?.signal);
        await store.setItem(storageKey, blob);
        throwIfAborted(options?.signal);
        objectUrls.set(storageKey, url);
        await storeImagePreview(storageKey, blob);
        return { url, storageKey, width: meta.width, height: meta.height, bytes: blob.size, mimeType: blob.type.startsWith("image/") ? blob.type : "" };
    } catch (error) {
        URL.revokeObjectURL(url);
        await store.removeItem(storageKey).catch(() => undefined);
        throw error;
    }
}

async function fetchImageBlob(url: string, options?: ImageReadOptions) {
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    if (options?.signal?.aborted) abort();
    else options?.signal?.addEventListener("abort", abort, { once: true });
    const timer = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, IMAGE_DOWNLOAD_TIMEOUT_MS);
    try {
        const response = await fetch(withLocalProxy(url), { signal: controller.signal });
        if (!response.ok) throw namedError(IMAGE_RESPONSE_ERROR);
        return await response.blob();
    } catch (error) {
        if (timedOut) throw namedError(IMAGE_TIMEOUT_ERROR);
        if (options?.signal?.aborted) throw abortReason(options.signal);
        throw error;
    } finally {
        window.clearTimeout(timer);
        options?.signal?.removeEventListener("abort", abort);
    }
}

function loadImageMeta(url: string, options?: ImageReadOptions, timeoutMs = IMAGE_DECODE_TIMEOUT_MS) {
    return new Promise<{ width: number; height: number } | null>((resolve, reject) => {
        if (options?.signal?.aborted) return reject(abortReason(options.signal));
        const image = new Image();
        let settled = false;
        const finish = (value: { width: number; height: number } | null) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            options?.signal?.removeEventListener("abort", abort);
            image.onload = null;
            image.onerror = null;
            resolve(value);
        };
        const abort = () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            image.onload = null;
            image.onerror = null;
            reject(abortReason(options!.signal!));
        };
        const timer = window.setTimeout(() => finish(null), timeoutMs);
        options?.signal?.addEventListener("abort", abort, { once: true });
        image.onload = () => finish(image.naturalWidth && image.naturalHeight ? { width: image.naturalWidth, height: image.naturalHeight } : null);
        image.onerror = () => finish(null);
        image.src = url;
    });
}

function namedError(name: string) {
    const error = new Error(i18n.t("common.imageReadFailed"));
    error.name = name;
    return error;
}

function isNamedError(error: unknown, name: string) {
    return error instanceof Error && error.name === name;
}

function abortReason(signal: AbortSignal) {
    return signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
}

function throwIfAborted(signal?: AbortSignal) {
    if (signal?.aborted) throw abortReason(signal);
}

export async function resolveImageUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    const cached = objectUrls.get(storageKey);
    if (cached) return cached;
    const blob = await store.getItem<Blob>(storageKey);
    if (!blob) return fallback;
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

export async function getImageBlob(storageKey: string) {
    return store.getItem<Blob>(storageKey);
}

// 缩略图按图片的 storageKey 另存一份 WebP，只放在本地 IndexedDB 里，不写进节点数据，也不参与导出和 WebDAV 同步。
export function previewUrlFor(storageKey?: string) {
    return storageKey ? previewUrls.get(storageKey) : undefined;
}

// 缩略图在后台补，生成完成后再让用到它的界面重渲染一次。
export function subscribeImagePreviews(listener: () => void) {
    previewListeners.add(listener);
    return () => {
        previewListeners.delete(listener);
    };
}

export function getImagePreviewRevision() {
    return previewRevision;
}

/** 按 key 订阅预览/封面就绪（图片 storageKey 或视频封面 key）；无 key 时订阅为空操作。 */
export function subscribeImagePreviewKey(storageKey: string | undefined, listener: () => void) {
    if (!storageKey) return () => undefined;
    let listeners = previewKeyListeners.get(storageKey);
    if (!listeners) {
        listeners = new Set();
        previewKeyListeners.set(storageKey, listeners);
    }
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (!listeners.size) previewKeyListeners.delete(storageKey);
    };
}

export function getImagePreviewKeyRevision(storageKey: string | undefined) {
    return storageKey ? previewKeyRevisions.get(storageKey) || 0 : 0;
}

export async function ensureImagePreview(storageKey?: string) {
    if (!storageKey) return undefined;
    const cached = previewUrls.get(storageKey);
    if (cached) return cached;
    const stored = await previewStore.getItem<StoredImagePreview>(storageKey).catch(() => null);
    if (stored?.version === IMAGE_PREVIEW_VERSION) return stored.blob ? cacheImagePreview(storageKey, stored.blob) : undefined;
    queueImagePreview(storageKey);
    return undefined;
}

// 缩略图生成排成一队，避免一次打开大量图片时同时解码。
function queueImagePreview(storageKey: string) {
    previewQueue = previewQueue
        .then(async () => {
            const original = await getImageBlob(storageKey);
            if (original) await storeImagePreview(storageKey, original);
        })
        .catch(() => undefined);
}

async function storeImagePreview(storageKey: string, original: Blob) {
    const preview = await createImageThumbnail(original).catch(() => undefined);
    await previewStore.setItem<StoredImagePreview>(storageKey, { version: IMAGE_PREVIEW_VERSION, blob: preview }).catch(() => undefined);
    return preview ? cacheImagePreview(storageKey, preview) : undefined;
}

function cacheImagePreview(storageKey: string, preview: Blob) {
    const url = URL.createObjectURL(preview);
    previewUrls.set(storageKey, url);
    notifyPreviewChanged(storageKey);
    return url;
}

// 视频封面（首帧图）与图片预览同口径：只存本地 IndexedDB，不写进节点数据，也不参与导出和 WebDAV 同步；
// 单独开 video_posters 库，避免图片预览的孤儿清理按 image: 前缀误删视频封面。
const posterStore = localforage.createInstance({ name: "xhcy-canvas", storeName: "video_posters" });
const posterUrls = new Map<string, string>();
const posterFailures = new Set<string>();
const posterAttempts = new Set<string>();
let posterQueue: Promise<unknown> = Promise.resolve();
const VIDEO_POSTER_VERSION = 1;

type StoredVideoPoster = { version: number; blob?: Blob };

export function videoPosterUrlFor(key?: string) {
    return key ? posterUrls.get(key) : undefined;
}

export function isVideoPosterFailed(key?: string) {
    return key ? posterFailures.has(key) : false;
}

// 封面抽取排成一队，与图片预览一样避免一次出现多个视频时同时解码；抽好后经同一套 revision 订阅通知重渲染。
// 跨源无 CORS 的远程视频截帧会失败：记入 posterFailures，节点面据此降级为原生播放器，不再重复抽取。
export function ensureVideoPoster(key?: string, sourceUrl?: string, cleanup?: () => void) {
    if (!key || !sourceUrl || posterUrls.has(key) || posterFailures.has(key) || posterAttempts.has(key)) {
        cleanup?.();
        return;
    }
    posterAttempts.add(key);
    posterQueue = posterQueue
        .then(async () => {
            const stored = await posterStore.getItem<StoredVideoPoster>(key).catch(() => null);
            if (stored?.version === VIDEO_POSTER_VERSION && stored.blob) return cacheVideoPoster(key, stored.blob);
            const frame = await captureVideoFrame(sourceUrl, "first", 0);
            const poster = (await createImageThumbnail(frame).catch(() => undefined)) || frame;
            await posterStore.setItem<StoredVideoPoster>(key, { version: VIDEO_POSTER_VERSION, blob: poster }).catch(() => undefined);
            return cacheVideoPoster(key, poster);
        })
        .catch(() => {
            posterFailures.add(key);
            notifyPreviewChanged(key);
            return undefined;
        })
        .finally(() => cleanup?.());
}

function cacheVideoPoster(key: string, poster: Blob) {
    const url = URL.createObjectURL(poster);
    posterUrls.set(key, url);
    notifyPreviewChanged(key);
    return url;
}

async function deleteImagePreview(storageKey: string) {
    const url = previewUrls.get(storageKey);
    if (url) URL.revokeObjectURL(url);
    previewUrls.delete(storageKey);
    await previewStore.removeItem(storageKey).catch(() => undefined);
}

export async function setImageBlob(storageKey: string, blob: Blob) {
    await store.setItem(storageKey, blob);
    await deleteImagePreview(storageKey);
    await storeImagePreview(storageKey, blob);
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

export async function imageToDataUrl(image: { url?: string; dataUrl?: string; storageKey?: string }, options?: ImageReadOptions) {
    const url = image.dataUrl || (await resolveImageUrl(image.storageKey, image.url || ""));
    if (!url || url.startsWith("data:")) return url;
    return blobToDataUrl(await fetchImageBlob(url, options));
}

export async function deleteStoredImages(keys: Iterable<string>) {
    await Promise.all(
        Array.from(new Set(keys)).map(async (key) => {
            const url = objectUrls.get(key);
            if (url) URL.revokeObjectURL(url);
            objectUrls.delete(key);
            await deleteImagePreview(key);
            await store.removeItem(key);
        }),
    );
}

export async function cleanupUnusedImages(usedData: unknown) {
    const usedKeys = collectImageStorageKeys(usedData);
    const usedPosterKeys = collectVideoPosterKeys(usedData);
    await Promise.all([
        imageLogStore.iterate((value) => {
            collectImageStorageKeys(value, usedKeys);
            collectVideoPosterKeys(value, usedPosterKeys);
        }),
        videoLogStore.iterate((value) => {
            collectImageStorageKeys(value, usedKeys);
            collectVideoPosterKeys(value, usedPosterKeys);
        }),
    ]);
    const unused: string[] = [];
    await store.iterate((_value, key) => {
        if (!usedKeys.has(key)) unused.push(key);
    });
    const orphanPreviews: string[] = [];
    await previewStore.iterate((_value, key) => {
        if (!usedKeys.has(key)) orphanPreviews.push(key);
    });
    await Promise.all([deleteStoredImages(unused), ...orphanPreviews.map(deleteImagePreview)]);
    // 视频封面孤儿清理（N3 留的尾巴）：封面键与视频的对应关系按 videoPosterKey 的键规则对账——
    // 收集仍在用的封面键（项目/资产/回收站/两套生成日志），poster 库里对不上的条目删除。
    const orphanPosters: string[] = [];
    await posterStore.iterate((_value, key) => {
        if (!usedPosterKeys.has(key)) orphanPosters.push(key);
    });
    await Promise.all(orphanPosters.map(deleteVideoPoster));
}

/**
 * 按 videoPosterKey 的键规则收集仍在用的视频封面键：本地视频用 storageKey（video: 前缀的对象
 * 无论出现在节点、资产还是日志里都算在用）；视频节点没有 storageKey 时用 `url:<content>`。
 * 键规则与 lib/canvas/video-poster.ts 的 videoPosterKey 保持一致（此处不能反向 import 它，会成环）。
 */
export function collectVideoPosterKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return keys;
    const record = value as Record<string, unknown>;
    if (typeof record.storageKey === "string" && record.storageKey.startsWith("video:")) keys.add(record.storageKey);
    if (record.type === "video" && record.metadata && typeof record.metadata === "object") {
        const metadata = record.metadata as Record<string, unknown>;
        if (typeof metadata.storageKey === "string" && metadata.storageKey) keys.add(metadata.storageKey);
        else if (typeof metadata.content === "string" && metadata.content) keys.add(`url:${metadata.content}`);
    }
    Object.values(record).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectVideoPosterKeys(child, keys)) : collectVideoPosterKeys(item, keys)));
    return keys;
}

async function deleteVideoPoster(key: string) {
    const url = posterUrls.get(key);
    if (url) URL.revokeObjectURL(url);
    posterUrls.delete(key);
    posterAttempts.delete(key);
    posterFailures.delete(key);
    await posterStore.removeItem(key).catch(() => undefined);
}

export function collectImageStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return keys;
    if ("storageKey" in value && typeof value.storageKey === "string" && value.storageKey.startsWith("image:")) keys.add(value.storageKey);
    Object.values(value).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectImageStorageKeys(child, keys)) : collectImageStorageKeys(item, keys)));
    return keys;
}

function blobToDataUrl(blob: Blob) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error(i18n.t("common.imageReadFailed")));
        reader.readAsDataURL(blob);
    });
}
