import { useEffect, useState, useSyncExternalStore } from "react";
import { Play, Video } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { requestVideoPoster, videoPosterKey } from "@/lib/canvas/video-poster";
import { getImagePreviewRevision, isVideoPosterFailed, subscribeImagePreviews, videoPosterUrlFor } from "@/services/image-storage";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";

export function VideoNodeContent({ node, theme }: CanvasNodeContentProps) {
    const { t } = useTranslation();
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const [playing, setPlaying] = useState(false);
    const content = node.metadata?.content;
    const posterKey = videoPosterKey(node.metadata);
    const posterUrl = videoPosterUrlFor(posterKey);
    const posterFailed = isVideoPosterFailed(posterKey);
    // 内容换了（重新生成/换源）就回到封面态，新封面由下面的抽取 effect 补。
    useEffect(() => {
        setPlaying(false);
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
    // 点开后挂真播放器并维持该形态，不再退回封面（避免反复挂载丢播放进度）。
    if (playing) return <video src={content} controls autoPlay className="h-full w-full rounded-[18px] bg-black object-contain" data-canvas-video={node.id} data-canvas-no-zoom />;
    if (posterUrl)
        return (
            <div className="relative h-full w-full overflow-hidden rounded-[18px] bg-black">
                <img src={posterUrl} alt={node.title} draggable={false} decoding="async" className="pointer-events-none block h-full w-full select-none object-contain" />
                <VideoPlayButton theme={theme} label={t("canvas.node.playVideo")} onPlay={() => setPlaying(true)} />
            </div>
        );
    // 跨源无 CORS 等拿不到封面的来源：降级为原生播放器（metadata 预加载），行为与改造前一致。
    if (posterFailed) return <video src={content} controls preload="metadata" className="h-full w-full rounded-[18px] bg-black object-contain" data-canvas-video={node.id} data-canvas-no-zoom />;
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
