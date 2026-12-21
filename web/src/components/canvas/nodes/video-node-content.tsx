import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Clapperboard, Image as ImageIcon, Images, Play, RefreshCw, Upload, Video, VideoOff } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { imageMetadata, videoMetadata } from "@/lib/canvas/canvas-node-factory";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { clampRestorePosition, clampVolume, shouldApplyRestoreSeek, shouldSavePlaybackPosition, videoPlaybackFingerprint, type VideoPlaybackEntry } from "@/lib/canvas/video-playback";
import { requestVideoPoster, videoPosterKey } from "@/lib/canvas/video-poster";
import { getMediaBlob, uploadMediaFile } from "@/services/file-storage";
import { getImagePreviewKeyRevision, isVideoPosterFailed, subscribeImagePreviewKey, uploadImage, videoPosterUrlFor } from "@/services/image-storage";
import { CanvasNodeType } from "@/types/canvas";
import { loadVideoPlayback, saveVideoPlayback } from "@/services/video-playback-storage";
import { useCanvasPreferencesStore } from "@/stores/use-canvas-preferences-store";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";
import { CanvasVideoChainDialog } from "../canvas-video-chain-dialog";
import { CanvasResultStackBar, CanvasResultStackCards } from "@/components/canvas/canvas-result-stack-bar";
import { BatchFrame } from "./image-node-content";
import { primarySlot, stackSlots } from "@/lib/canvas/result-stack";

export function VideoNodeContent(props: CanvasNodeContentProps) {
    const slots = stackSlots(props.node);
    if (slots.length <= 1) return <VideoNodeFace {...props} />;
    return (
        <BatchFrame batchCount={slots.length} batchExpanded={props.batchExpanded}>
            {props.batchExpanded ? <CanvasResultStackCards node={props.node} onSetPrimary={props.onSetBatchPrimary} onDuplicate={props.onDuplicateBatchImage} onDownload={props.onDownloadBatchImage} onRetry={props.onRetryBatchImage} onDelete={props.onDeleteBatchImage} /> : null}
            <VideoNodeFace {...props} />
            <CanvasResultStackBar node={props.node} batchExpanded={props.batchExpanded} onToggleBatch={props.onToggleBatch} onSetPrimary={props.onSetBatchPrimary} />
        </BatchFrame>
    );
}

function VideoNodeFace({ node, theme, onRetry, pluginContext }: CanvasNodeContentProps) {
    const { t } = useTranslation();
    // 只订阅本节点封面 key：其他图片/封面就绪不再广播重渲染本节点（posterKey 在下方按 metadata 派生）。
    const posterKeyForSubscription = videoPosterKey(node.metadata);
    const subscribePoster = useCallback((listener: () => void) => subscribeImagePreviewKey(posterKeyForSubscription, listener), [posterKeyForSubscription]);
    const getPosterRevision = useCallback(() => getImagePreviewKeyRevision(posterKeyForSubscription), [posterKeyForSubscription]);
    useSyncExternalStore(subscribePoster, getPosterRevision);
    const hoverPlayEnabled = useCanvasPreferencesStore((state) => state.videoHoverPlay);
    const [playing, setPlaying] = useState(false);
    // 悬停预览态（偏好开启时）：海报态悬停挂静音播放器预览，移开暂停并回到海报；
    // 手动播放（playing）后悬停不再干预，移开不暂停，两者不打架。
    const [hovering, setHovering] = useState(false);
    // 源缺失/加载失败面（ComfyReel 小项 #2）：content 非空但指向死资源时不再只剩黑播放器。
    // failed="missing" 为 getMediaBlob 定性（本地 blob 已不在），"load" 为一般加载失败；文案 i18n 静态串，不拼 storageKey/URL。
    const [failed, setFailed] = useState<"missing" | "load" | null>(null);
    const [retrySource, setRetrySource] = useState<string>();
    const [attempt, setAttempt] = useState(0);
    // 封面 img 加载失败只隐藏封面、退回播放占位，绝不判源缺失（封面死≠视频源死）。
    const [posterHidden, setPosterHidden] = useState(false);
    const [chainOpen, setChainOpen] = useState(false);
    // 播放记录条目晚到时触发一次应用（原生播放器降级态元素先挂载的场景）。
    const [entryVersion, setEntryVersion] = useState(0);
    const content = node.metadata?.content;
    const storageKey = node.metadata?.storageKey;
    const posterKey = videoPosterKey(node.metadata);
    const posterUrl = videoPosterUrlFor(posterKey);
    const posterFailed = isVideoPosterFailed(posterKey);
    const fingerprint = videoPlaybackFingerprint(node.metadata);
    const contentRef = useRef(content);
    contentRef.current = content;
    const nodeIdRef = useRef(node.id);
    nodeIdRef.current = node.id;
    const fingerprintRef = useRef(fingerprint);
    fingerprintRef.current = fingerprint;
    const videoRef = useRef<HTMLVideoElement>(null);
    const entryRef = useRef<VideoPlaybackEntry | null>(null);
    const lastSaveAtRef = useRef(0);
    const latestPositionRef = useRef(0);
    const volumeTouchedRef = useRef(false);
    const modeRef = useRef<"poster" | "hover" | "manual">("poster");
    const mode = playing ? "manual" : hovering ? "hover" : "poster";

    const persistPlayback = (patch: Partial<Pick<VideoPlaybackEntry, "volume" | "muted" | "position">>) => {
        const base = entryRef.current ?? { fingerprint: fingerprintRef.current, volume: 1, muted: false, position: 0, updatedAt: 0 };
        const next: VideoPlaybackEntry = { ...base, ...patch, fingerprint: fingerprintRef.current, updatedAt: Date.now() };
        entryRef.current = next;
        saveVideoPlayback(nodeIdRef.current, next);
    };
    const savePosition = (position: number, force = false) => {
        if (!force && !shouldSavePlaybackPosition(lastSaveAtRef.current, Date.now())) return;
        lastSaveAtRef.current = Date.now();
        persistPlayback({ position: Math.max(0, position) });
    };
    // 把记住的音量/位置应用到元素：换源（指纹不一致）只恢复音量不恢复位置；
    // 悬停预览的静音由 mode effect 管，这里不碰 muted 以免把预览解除静音。
    const applyEntryToVideo = (video: HTMLVideoElement) => {
        const entry = entryRef.current;
        if (!entry) return;
        if (!volumeTouchedRef.current) video.volume = clampVolume(entry.volume);
        if (modeRef.current !== "hover") video.muted = entry.muted;
        const restore = entry.fingerprint === fingerprintRef.current ? clampRestorePosition(entry.position, video.duration) : 0;
        if (shouldApplyRestoreSeek(video.currentTime, restore)) video.currentTime = restore;
        latestPositionRef.current = video.currentTime;
    };

    // 内容换了（重新生成/换源）就回到封面态并清失败态，新封面由下面的抽取 effect 补。
    useEffect(() => {
        setPlaying(false);
        setHovering(false);
        setFailed(null);
        setRetrySource(undefined);
        setAttempt(0);
        setPosterHidden(false);
        latestPositionRef.current = 0;
        volumeTouchedRef.current = false;
        lastSaveAtRef.current = 0;
    }, [content]);
    useEffect(() => {
        if (content && !posterUrl) requestVideoPoster(node.metadata);
    }, [content, posterUrl, posterKey]);
    // 读回该节点的播放记录；读取期间用户已产生更新保存时不覆盖（updatedAt 对账）。
    useEffect(() => {
        let cancelled = false;
        void loadVideoPlayback(node.id).then((entry) => {
            if (cancelled || !entry) return;
            if (entryRef.current && entryRef.current.updatedAt > entry.updatedAt) return;
            entryRef.current = entry;
            setEntryVersion((value) => value + 1);
        });
        return () => {
            cancelled = true;
        };
    }, [node.id]);
    useEffect(() => {
        const video = videoRef.current;
        if (video && video.readyState >= HTMLMediaElement.HAVE_METADATA) applyEntryToVideo(video);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [entryVersion]);
    // 模式迁移仲裁：进悬停预览静音播放；悬停中点击转手动则解除静音到记住的状态（元素不重挂、位置不断）；
    // 手动播放中移开鼠标不暂停（mode 仍为 manual，本 effect 不动作）。
    useEffect(() => {
        const previous = modeRef.current;
        modeRef.current = mode;
        const video = videoRef.current;
        if (!video || previous === mode) return;
        if (mode === "hover") {
            video.muted = true;
            // 悬停不是用户手势，自动播放可能被浏览器拒绝：静默留在海报/首帧，不弹错打扰。
            void video.play().catch(() => undefined);
        } else if (mode === "manual" && previous === "hover") {
            video.muted = entryRef.current?.muted ?? false;
            if (!volumeTouchedRef.current && entryRef.current) video.volume = clampVolume(entryRef.current.volume);
            // 悬停预览的 play() 可能被自动播放策略拒绝而停在首帧：点击转手动是用户手势，补一次播放。
            void video.play().catch(() => undefined);
        }
    }, [mode]);
    // 偏好中途关闭时立即结束悬停预览。
    useEffect(() => {
        if (!hoverPlayEnabled) setHovering(false);
    }, [hoverPlayEnabled]);
    // 卸载（切项目/删节点）前把最后位置落盘；没播过或位置没变不写，避免给每个视频节点留垃圾记录。
    useEffect(
        () => () => {
            const position = latestPositionRef.current;
            if (position > 0 && position !== entryRef.current?.position) persistPlayback({ position });
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [],
    );

    if (!content) {
        // 堆叠生成中/全失败：主槽位状态面（失败带原文），不落空状态直达动作。
        const slot = primarySlot(node);
        if (slot && stackSlots(node).length > 1)
            return (
                <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: theme.node.fill, color: theme.node.text }}>
                    {slot.status === "error" ? (
                        <span className="select-text whitespace-pre-wrap break-words text-xs leading-5">{slot.errorDetails || t("canvas.node.failed")}</span>
                    ) : (
                        <>
                            <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
                            <span className="text-[10px] tracking-[0.2em]">{t("canvas.node.generating")}</span>
                        </>
                    )}
                </div>
            );
        return <EmptyVideoContent node={node} theme={theme} pluginContext={pluginContext} />;
    }
    const handleSourceError = () => {
        const atContent = content;
        if (!storageKey) {
            setFailed("load");
            return;
        }
        void getMediaBlob(storageKey)
            .catch(() => null)
            .then((blob) => {
                if (contentRef.current === atContent) setFailed(blob ? "load" : "missing");
            });
    };
    const retryLoad = async () => {
        if (storageKey) {
            const blob = await getMediaBlob(storageKey).catch(() => null);
            if (!blob) {
                setFailed("missing");
                return;
            }
            setRetrySource(URL.createObjectURL(blob));
        }
        setAttempt((value) => value + 1);
        setFailed(null);
        setPlaying(true);
    };
    if (failed)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 rounded-[18px] px-6 text-center" style={{ background: theme.node.fill, color: theme.node.text }}>
                <VideoOff className="size-7 opacity-35" />
                <span className="text-xs leading-5">{t(failed === "missing" ? "canvas.node.mediaSourceMissing" : "canvas.node.videoLoadFailed")}</span>
                <div className="flex items-center gap-2">
                    <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-sm transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => (event.stopPropagation(), void retryLoad())}>
                        <RefreshCw className="size-3.5" />
                        {t("canvas.node.retry")}
                    </button>
                    {onRetry ? (
                        <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-sm transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => (event.stopPropagation(), onRetry(node))}>
                            {t("canvas.node.inputChangedRegenerate")}
                        </button>
                    ) : null}
                </div>
            </div>
        );
    const source = retrySource || content;
    // 点开后挂真播放器并维持该形态，不再退回封面（避免反复挂载丢播放进度）。
    // 跨源无 CORS 等拿不到封面的来源降级为原生播放器（metadata 预加载），行为与改造前一致；
    // 注意 posterFailed≠源缺失（跨源无 CORS 也会 posterFailed 但能播），不拿它当失败判据；真死源由 video onError 显形。
    // 悬停预览与手动播放共用同一 video 元素，悬停中点击转手动不断位置。
    const showVideo = playing || hovering || posterFailed;
    return (
        <div
            className="relative h-full w-full overflow-hidden rounded-[18px] bg-black"
            onMouseEnter={(event) => {
                // 拖拽中（按键按下）掠过不触发预览；原生播放器降级态不做悬停仲裁，避免与手动暂停打架。
                if (hoverPlayEnabled && !playing && !posterFailed && !event.buttons) setHovering(true);
            }}
            onMouseLeave={() => {
                if (!hovering) return;
                const video = videoRef.current;
                if (video && !playing) savePosition(video.ended ? 0 : video.currentTime, true);
                setHovering(false);
            }}
        >
            {showVideo ? (
                <video
                    key={attempt}
                    ref={videoRef}
                    src={source}
                    controls={playing || posterFailed}
                    autoPlay={playing}
                    preload={posterFailed && !playing ? "metadata" : undefined}
                    className="h-full w-full rounded-[18px] bg-black object-contain"
                    data-canvas-video={node.id}
                    data-canvas-no-zoom
                    onError={handleSourceError}
                    onLoadedMetadata={(event) => applyEntryToVideo(event.currentTarget)}
                    onTimeUpdate={(event) => {
                        latestPositionRef.current = event.currentTarget.currentTime;
                        savePosition(event.currentTarget.currentTime);
                    }}
                    onPause={(event) => {
                        // ended 后紧跟 pause：播完的位置清零由 onEnded 管，这里不把结尾位置写回去。
                        if (!event.currentTarget.ended) savePosition(event.currentTarget.currentTime, true);
                    }}
                    onEnded={() => {
                        latestPositionRef.current = 0;
                        savePosition(0, true);
                    }}
                    onSeeked={(event) => {
                        latestPositionRef.current = event.currentTarget.currentTime;
                        savePosition(event.currentTarget.currentTime, true);
                    }}
                    onVolumeChange={(event) => {
                        // 只记手动播放时的音量/静音：悬停预览的程序化静音、恢复应用的程序化赋值都不入账
                        // （程序化赋值与条目值相等，按差值判定天然过滤）。
                        if (hovering && !playing) return;
                        const video = event.currentTarget;
                        const entry = entryRef.current;
                        if (entry && entry.volume === video.volume && entry.muted === video.muted) return;
                        volumeTouchedRef.current = true;
                        persistPlayback({ volume: clampVolume(video.volume), muted: video.muted });
                    }}
                />
            ) : posterUrl && !posterHidden ? (
                <img src={posterUrl} alt={node.title} draggable={false} decoding="async" className="pointer-events-none block h-full w-full select-none object-contain" onError={() => setPosterHidden(true)} />
            ) : null}
            {!playing && !posterFailed ? <VideoPlayButton theme={theme} label={t("canvas.node.playVideo")} showIcon={!hovering} onPlay={() => setPlaying(true)} /> : null}
            {pluginContext ? (
                <button
                    type="button"
                    title={t("canvas.videoChains.entryTitle", { defaultValue: "生成正片 / 智能续写一键编排" })}
                    className="absolute bottom-2 left-2 z-20 flex h-7 items-center gap-1 rounded-lg border px-2 text-xs shadow-sm transition hover:opacity-85"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onClick={(event) => {
                        event.stopPropagation();
                        setChainOpen(true);
                    }}
                >
                    <Clapperboard className="size-3.5" />
                    {t("canvas.videoChains.entry", { defaultValue: "编排链" })}
                </button>
            ) : null}
            {pluginContext ? <CanvasVideoChainDialog node={node} pluginContext={pluginContext} open={chainOpen} onClose={() => setChainOpen(false)} getPlayheadSec={() => videoRef.current?.currentTime ?? (latestPositionRef.current > 0 ? latestPositionRef.current : null)} /> : null}
        </div>
    );
}

function VideoPlayButton({ theme, label, showIcon, onPlay }: { theme: CanvasTheme; label: string; showIcon: boolean; onPlay: () => void }) {
    return (
        <button type="button" aria-label={label} title={label} data-canvas-no-zoom className="absolute inset-0 z-10 grid w-full cursor-pointer place-items-center" onClick={(event) => (event.stopPropagation(), onPlay())}>
            {showIcon ? (
                <span className="grid size-14 place-items-center rounded-full border shadow-[0_6px_18px_rgba(15,23,42,.25)] backdrop-blur-md transition hover:scale-105" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}>
                    <Play className="ml-0.5 size-6" fill="currentColor" />
                </span>
            ) : null}
        </button>
    );
}

/**
 * 视频空状态直达动作（ComfyReel 第二批泳道C）：上传视频 / 首帧选 1 图 / 首尾帧选 2 图。
 * 选图后在本节点左侧建图片节点并连线、把本节点设为首尾帧模式（videoMode="frames"，
 * 参考顺序即连线顺序：先连首帧、后连尾帧），不自动生成。建节点/连线走宿主既有
 * pluginContext.applyOps（与 Agent ops 同一落地与连线准入校验），无需 project.tsx 新增接线；
 * 宿主未注入 pluginContext 时不渲染动作行，杜绝点了没反应（与图片空状态同口径）。
 * 已有上游图片时首/尾帧顺序会被既有参考占位，明确拦截并给出原因，不假装设好了首尾帧。
 */
function EmptyVideoContent({ node, theme, pluginContext }: Pick<CanvasNodeContentProps, "node" | "theme" | "pluginContext">) {
    const { t } = useTranslation();
    const videoInputRef = useRef<HTMLInputElement>(null);
    const frameInputRef = useRef<HTMLInputElement>(null);
    const frameCountRef = useRef<1 | 2>(1);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const run = async (action: () => Promise<void>) => {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            await action();
        } catch (actionError) {
            setError(actionError instanceof Error ? actionError.message : String(actionError));
        } finally {
            setBusy(false);
        }
    };

    const handleUploadVideo = (file: File | undefined) => {
        if (!file || !pluginContext) return;
        void run(async () => {
            const video = await uploadMediaFile(file, "video");
            const size = fitNodeSize(video.width || 1280, video.height || 720, 420, 420);
            pluginContext.updateNode({ title: file.name, width: size.width, height: size.height });
            pluginContext.updateMetadata({ ...videoMetadata(video), errorDetails: undefined, uploading: undefined });
        });
    };

    const handlePickFrames = (files: File[]) => {
        if (!pluginContext) return;
        const expected = frameCountRef.current;
        void run(async () => {
            if (files.length !== expected) throw new Error(t(expected === 1 ? "canvas.node.emptyVideoFirstFrameCount" : "canvas.node.emptyVideoFirstLastCount", { count: files.length }));
            const upstreamImages = pluginContext.getUpstream().filter((item) => item.type === CanvasNodeType.Image && item.metadata?.content);
            if (upstreamImages.length) throw new Error(t("canvas.node.emptyVideoFramesBlocked"));
            const uploaded = await Promise.all(files.map((file) => uploadImage(file)));
            const gap = 96;
            const ids = uploaded.map((_, index) => `image-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`);
            const sizes = uploaded.map((image) => fitNodeSize(image.width, image.height));
            const totalHeight = sizes.reduce((sum, size) => sum + size.height, 0) + (sizes.length - 1) * 24;
            let cursorY = node.position.y + node.height / 2 - totalHeight / 2;
            const ops: Parameters<typeof pluginContext.applyOps>[0] = [];
            uploaded.forEach((image, index) => {
                const size = sizes[index];
                ops.push({
                    type: "add_node",
                    id: ids[index],
                    nodeType: CanvasNodeType.Image,
                    title: expected === 2 ? t(index === 0 ? "canvas.node.emptyVideoFirstFrameTitle" : "canvas.node.emptyVideoLastFrameTitle") : t("canvas.node.emptyVideoFirstFrameTitle"),
                    position: { x: node.position.x - gap - size.width, y: cursorY },
                    width: size.width,
                    height: size.height,
                    metadata: imageMetadata(image),
                });
                cursorY += size.height + 24;
            });
            // 连线顺序即首/尾帧顺序：先首帧、后尾帧（dispatch 按参考顺序取 [0]=首帧、[1]=尾帧）。
            ids.forEach((id) => ops.push({ type: "connect_nodes", fromNodeId: id, toNodeId: node.id }));
            ops.push({ type: "update_node", id: node.id, metadata: { videoMode: "frames" } });
            ops.push({ type: "select_nodes", ids: [node.id] });
            pluginContext.applyOps(ops);
            pluginContext.openPanel();
        });
    };

    const actions = pluginContext
        ? [
              { key: "upload", icon: <Upload className="size-3.5" />, label: t("canvas.nodeToolbar.uploadVideo"), title: t("canvas.node.emptyVideoUploadTitle"), onClick: () => videoInputRef.current?.click() },
              {
                  key: "firstFrame",
                  icon: <ImageIcon className="size-3.5" />,
                  label: t("canvas.node.emptyVideoFirstFrame"),
                  title: t("canvas.node.emptyVideoFirstFrameTitleHint"),
                  onClick: () => {
                      frameCountRef.current = 1;
                      if (frameInputRef.current) frameInputRef.current.multiple = false;
                      frameInputRef.current?.click();
                  },
              },
              {
                  key: "firstLastFrames",
                  icon: <Images className="size-3.5" />,
                  label: t("canvas.node.emptyVideoFirstLastFrames"),
                  title: t("canvas.node.emptyVideoFirstLastFramesTitle"),
                  onClick: () => {
                      frameCountRef.current = 2;
                      if (frameInputRef.current) frameInputRef.current.multiple = true;
                      frameInputRef.current?.click();
                  },
              },
          ]
        : [];

    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-3" style={{ color: theme.node.placeholder }}>
            <Video className="size-14 opacity-25" strokeWidth={1.25} />
            <span className="text-sm">{t("canvas.node.emptyVideo")}</span>
            {actions.length ? (
                <div className="flex flex-wrap items-center justify-center gap-1">
                    {actions.map((item) => (
                        <button
                            key={item.key}
                            type="button"
                            title={item.title}
                            disabled={busy}
                            className="flex h-7 items-center gap-1 rounded-lg px-2 text-xs transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/10"
                            style={{ color: theme.node.text }}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onDoubleClick={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                item.onClick();
                            }}
                        >
                            {item.icon}
                            {busy ? t("canvas.node.emptyVideoWorking") : item.label}
                        </button>
                    ))}
                </div>
            ) : null}
            {error ? (
                <span className="max-w-full text-center text-xs leading-5" style={{ color: theme.error.text }}>
                    {error}
                </span>
            ) : null}
            <input
                ref={videoInputRef}
                type="file"
                accept="video/*"
                className="hidden"
                onChange={(event) => {
                    handleUploadVideo(event.target.files?.[0]);
                    event.target.value = "";
                }}
            />
            <input
                ref={frameInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(event) => {
                    handlePickFrames(Array.from(event.target.files || []));
                    event.target.value = "";
                }}
            />
        </div>
    );
}
