import { useEffect, useRef, useState } from "react";
import { Music2, RefreshCw, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

import { getMediaBlob } from "@/services/file-storage";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";

export function AudioNodeContent({ node, theme, onRetry }: CanvasNodeContentProps) {
    const { t } = useTranslation();
    // 源缺失/加载失败面（ComfyReel 小项 #2）：content 非空但指向死资源时不再只剩原生灰播放器。
    // failed="missing" 为 getMediaBlob 定性（本地 blob 已不在），"load" 为一般加载失败；文案 i18n 静态串，不拼 storageKey/URL。
    const [failed, setFailed] = useState<"missing" | "load" | null>(null);
    const [retrySource, setRetrySource] = useState<string>();
    const [attempt, setAttempt] = useState(0);
    const content = node.metadata?.content;
    const storageKey = node.metadata?.storageKey;
    const contentRef = useRef(content);
    contentRef.current = content;
    // 内容换了（重新生成/换源）清失败态。
    useEffect(() => {
        setFailed(null);
        setRetrySource(undefined);
        setAttempt(0);
    }, [content]);
    if (!content)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2" style={{ color: theme.node.placeholder }}>
                <Music2 className="size-7 opacity-35" />
                <span className="text-sm">{t("canvas.node.emptyAudio")}</span>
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
    };
    if (failed)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: theme.node.fill, color: theme.node.text }}>
                <TriangleAlert className="size-7 opacity-35" />
                <span className="text-xs leading-5">{t(failed === "missing" ? "canvas.node.mediaSourceMissing" : "canvas.node.audioLoadFailed")}</span>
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
    return (
        <div className="flex h-full w-full flex-col justify-center gap-3 px-4" style={{ background: theme.node.fill, color: theme.node.text }}>
            <div className="flex min-w-0 items-center gap-2 text-sm opacity-70">
                <Music2 className="size-4 shrink-0" />
                <span className="truncate">{t("canvas.node.audio")}</span>
            </div>
            <audio key={attempt} src={retrySource || content} controls className="w-full" data-canvas-no-zoom onError={handleSourceError} />
        </div>
    );
}
