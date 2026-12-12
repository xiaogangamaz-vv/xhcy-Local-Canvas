import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Play, RefreshCw, Video, VideoOff } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { requestVideoPoster, videoPosterKey } from "@/lib/canvas/video-poster";
import { getMediaBlob } from "@/services/file-storage";
import { getImagePreviewRevision, isVideoPosterFailed, subscribeImagePreviews, videoPosterUrlFor } from "@/services/image-storage";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";

export function VideoNodeContent({ node, theme, onRetry }: CanvasNodeContentProps) {
    const { t } = useTranslation();
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const [playing, setPlaying] = useState(false);
    // 源缺失/加载失败面（ComfyReel 小项 #2）：content 非空但指向死资源时不再只剩黑播放器。
    // failed="missing" 为 getMediaBlob 定性（本地 blob 已不在），"load" 为一般加载失败；文案 i18n 静态串，不拼 storageKey/URL。
    const [failed, setFailed] = useState<"missing" | "load" | null>(null);
    const [retrySource, setRetrySource] = useState<string>();
    const [attempt, setAttempt] = useState(0);
    // 封面 img 加载失败只隐藏封面、退回播放占位，绝不判源缺失（封面死≠视频源死）。
    const [posterHidden, setPosterHidden] = useState(false);
    const content = node.metadata?.content;
    const storageKey = node.metadata?.storageKey;
    const posterKey = videoPosterKey(node.metadata);
    const posterUrl = videoPosterUrlFor(posterKey);
    const posterFailed = isVideoPosterFailed(posterKey);
    const contentRef = useRef(content);
    contentRef.current = content;
    // 内容换了（重新生成/换源）就回到封面态并清失败态，新封面由下面的抽取 effect 补。
    useEffect(() => {
        setPlaying(false);
        setFailed(null);
        setRetrySource(undefined);
        setAttempt(0);
        setPosterHidden(false);
    }, [content]);
    useEffect(() => {
        if (content && !posterUrl) requestVideoPoster(node.metadata);
    }, [content, posterUrl, posterKey]);
    if (!content)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder }}>
                <Video className="size-7 opacity-35" />
                <span className="text-sm">{t("canvas.node.emptyVideo")}</span>
            </div>
        );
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
    if (playing) return <video key={attempt} src={source} controls autoPlay className="h-full w-full rounded-[18px] bg-black object-contain" data-canvas-video={node.id} data-canvas-no-zoom onError={handleSourceError} />;
    if (posterUrl && !posterHidden)
        return (
            <div className="relative h-full w-full overflow-hidden rounded-[18px] bg-black">
                <img src={posterUrl} alt={node.title} draggable={false} decoding="async" className="pointer-events-none block h-full w-full select-none object-contain" onError={() => setPosterHidden(true)} />
                <VideoPlayButton theme={theme} label={t("canvas.node.playVideo")} onPlay={() => setPlaying(true)} />
            </div>
        );
    // 跨源无 CORS 等拿不到封面的来源：降级为原生播放器（metadata 预加载），行为与改造前一致。
    // 注意 posterFailed≠源缺失（跨源无 CORS 也会 posterFailed 但能播），不拿它当失败判据；真死源由 video onError 显形。
    if (posterFailed) return <video key={attempt} src={source} controls preload="metadata" className="h-full w-full rounded-[18px] bg-black object-contain" data-canvas-video={node.id} data-canvas-no-zoom onError={handleSourceError} />;
    // 封面还在抽取：先给可点的播放占位，点了直接进播放器，不必等封面。
    return (
        <div className="relative h-full w-full overflow-hidden rounded-[18px] bg-black">
            <VideoPlayButton theme={theme} label={t("canvas.node.playVideo")} onPlay={() => setPlaying(true)} />
        </div>
    );
}

function VideoPlayButton({ theme, label, onPlay }: { theme: CanvasTheme; label: string; onPlay: () => void }) {
    return (
        <button type="button" aria-label={label} title={label} data-canvas-no-zoom className="absolute inset-0 z-10 grid w-full place-items-center" onClick={(event) => (event.stopPropagation(), onPlay())}>
            <span className="grid size-14 place-items-center rounded-full border shadow-[0_6px_18px_rgba(15,23,42,.25)] backdrop-blur-md transition hover:scale-105" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}>
                <Play className="ml-0.5 size-6" fill="currentColor" />
            </span>
        </button>
    );
}
