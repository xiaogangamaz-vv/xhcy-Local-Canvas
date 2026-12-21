import { useEffect, useRef, useState } from "react";
import { AudioLines, Captions, Clapperboard, Mic, Music2, RefreshCw, Sparkles, TriangleAlert, Upload, Wand2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { getMediaBlob } from "@/services/file-storage";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";
import { CanvasAudioUnlockDialog, type AudioUnlockTab } from "../canvas-audio-unlock-dialog";
import { AudioWaveformTools, type AudioEmptyAction, type AudioToolResult } from "./audio-waveform";
import { CanvasResultStackBar, CanvasResultStackCards } from "@/components/canvas/canvas-result-stack-bar";
import { BatchFrame } from "./image-node-content";
import { primarySlot, stackSlots } from "@/lib/canvas/result-stack";

export type { AudioEmptyAction, AudioToolResult };

/**
 * 音频节点宿主接线（泳道D，协调员在 canvas-node/project 集成时透传）：
 * - onEmptyAudioAction(node, "upload")：对本节点发起音频上传替换；
 *   onEmptyAudioAction(node, "dubbing")：打开现有配音/音频生成入口（本节点 generationMode=audio 面板）。
 *   未接线时两按钮禁用并明示，不点了没反应。
 * - onAudioToolResult(node, results)：截取/变速/切分产物（WAV Blob 数组），宿主用
 *   uploadMediaFile 落存储后在本节点旁建音频节点（切分多条纵向排开），建议连线源→结果。
 *   未接线时三工具禁用并明示。
 */
export type AudioNodeContentProps = CanvasNodeContentProps & {
    onEmptyAudioAction?: (node: CanvasNodeContentProps["node"], action: AudioEmptyAction) => void;
    onAudioToolResult?: (node: CanvasNodeContentProps["node"], results: AudioToolResult[]) => void;
};

export function AudioNodeContent(props: AudioNodeContentProps) {
    const slots = stackSlots(props.node);
    if (slots.length <= 1) return <AudioNodeFace {...props} />;
    return (
        <BatchFrame batchCount={slots.length} batchExpanded={props.batchExpanded}>
            {props.batchExpanded ? <CanvasResultStackCards node={props.node} onSetPrimary={props.onSetBatchPrimary} onDuplicate={props.onDuplicateBatchImage} onDownload={props.onDownloadBatchImage} onRetry={props.onRetryBatchImage} onDelete={props.onDeleteBatchImage} /> : null}
            <AudioNodeFace {...props} />
            <CanvasResultStackBar node={props.node} batchExpanded={props.batchExpanded} onToggleBatch={props.onToggleBatch} onSetPrimary={props.onSetBatchPrimary} />
        </BatchFrame>
    );
}

function AudioNodeFace({ node, theme, onRetry, onEmptyAudioAction, onAudioToolResult }: AudioNodeContentProps) {
    const { t } = useTranslation();
    // 源缺失/加载失败面（ComfyReel 小项 #2）：content 非空但指向死资源时不再只剩原生灰播放器。
    const [failed, setFailed] = useState<"missing" | "load" | null>(null);
    const [retrySource, setRetrySource] = useState<string>();
    const [attempt, setAttempt] = useState(0);
    const [unlockTab, setUnlockTab] = useState<AudioUnlockTab | null>(null);
    const content = node.metadata?.content;
    const storageKey = node.metadata?.storageKey;
    const contentRef = useRef(content);
    contentRef.current = content;
    useEffect(() => {
        setFailed(null);
        setRetrySource(undefined);
        setAttempt(0);
    }, [content]);

    if (!content && stackSlots(node).length > 1) {
        const slot = primarySlot(node);
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: theme.node.fill, color: theme.node.text }}>
                {slot?.status === "error" ? (
                    <span className="select-text whitespace-pre-wrap break-words text-xs leading-5">{slot.errorDetails || t("canvas.node.failed")}</span>
                ) : (
                    <>
                        <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
                        <span className="text-[10px] tracking-[0.2em]">{t("canvas.node.generating")}</span>
                    </>
                )}
            </div>
        );
    }
    if (!content) {
        // 空状态直达（泳道D + 收尾批泳道C）：上传/配音走宿主现有入口；克隆/设计/ASR
        // 打开解锁弹窗真接线（付费提交前计费确认）；音效/音乐打开明示页（独立音效与
        // 音乐生成无契约、给去向不冒充）；音频生视频属视频侧，维持禁用明示。
        const direct = [
            { action: "upload" as const, icon: <Upload className="size-3.5" />, label: t("canvas.audioTools.emptyUpload") },
            { action: "dubbing" as const, icon: <Mic className="size-3.5" />, label: t("canvas.audioTools.emptyDubbing") },
        ];
        const unlock = [
            { tab: "clone" as const, icon: <Sparkles className="size-3.5" />, label: t("canvas.audioTools.emptyClone") },
            { tab: "design" as const, icon: <Wand2 className="size-3.5" />, label: t("canvas.audioUnlock.emptyDesign", { defaultValue: "声音设计" }) },
            { tab: "asr" as const, icon: <Captions className="size-3.5" />, label: t("canvas.audioUnlock.emptyAsr", { defaultValue: "ASR 字幕" }) },
            { tab: "sfxMusic" as const, icon: <AudioLines className="size-3.5" />, label: t("canvas.audioTools.emptySfx") },
            { tab: "sfxMusic" as const, icon: <Music2 className="size-3.5" />, label: t("canvas.audioTools.emptyMusic") },
        ];
        const unavailable = [{ icon: <Clapperboard className="size-3.5" />, label: t("canvas.audioTools.emptyAudioToVideo"), reason: t("canvas.audioTools.emptyAudioToVideoUnavailable") }];
        const btnClass = "flex h-7 items-center gap-1 rounded-lg px-2 text-xs transition hover:bg-black/5 dark:hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40";
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-3" style={{ color: theme.node.placeholder }}>
                <Music2 className="size-14 opacity-25" strokeWidth={1.25} />
                <span className="text-sm">{t("canvas.node.emptyAudio")}</span>
                <div className="flex flex-wrap items-center justify-center gap-1">
                    {direct.map((item) => (
                        <button
                            key={item.action}
                            type="button"
                            className={btnClass}
                            style={{ color: theme.node.text }}
                            disabled={!onEmptyAudioAction}
                            title={onEmptyAudioAction ? item.label : t("canvas.audioTools.hostNotWired")}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onDoubleClick={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                onEmptyAudioAction?.(node, item.action);
                            }}
                        >
                            {item.icon}
                            {item.label}
                        </button>
                    ))}
                    {unlock.map((item) => (
                        <button
                            key={item.label}
                            type="button"
                            className={btnClass}
                            style={{ color: theme.node.text }}
                            title={item.label}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onDoubleClick={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                setUnlockTab(item.tab);
                            }}
                        >
                            {item.icon}
                            {item.label}
                        </button>
                    ))}
                    {unavailable.map((item) => (
                        <button key={item.label} type="button" className={btnClass} style={{ color: theme.node.text }} disabled title={item.reason} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                            {item.icon}
                            {item.label}
                        </button>
                    ))}
                </div>
                <span className="text-center text-[11px] leading-4">
                    {t("canvas.audioUnlock.emptyHint", { defaultValue: "克隆/设计/ASR 为付费调用，弹窗内确认计费后才提交；音效/音乐暂无独立音频契约，点开看去向。" })}
                </span>
                <CanvasAudioUnlockDialog open={unlockTab !== null} initialTab={unlockTab ?? "clone"} onClose={() => setUnlockTab(null)} />
            </div>
        );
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
    };
    if (failed)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: theme.node.fill, color: theme.node.text }}>
                <TriangleAlert className="size-7 opacity-35" />
                <span className="text-xs leading-5">{t(failed === "missing" ? "canvas.node.mediaSourceMissing" : "canvas.node.audioLoadFailed")}</span>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-sm transition hover:scale-[1.02]"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => (event.stopPropagation(), void retryLoad())}
                    >
                        <RefreshCw className="size-3.5" />
                        {t("canvas.node.retry")}
                    </button>
                    {onRetry ? (
                        <button
                            type="button"
                            className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-sm transition hover:scale-[1.02]"
                            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => (event.stopPropagation(), onRetry(node))}
                        >
                            {t("canvas.node.inputChangedRegenerate")}
                        </button>
                    ) : null}
                </div>
            </div>
        );
    return (
        <div className="flex h-full w-full flex-col gap-2 overflow-y-auto px-4 py-3" style={{ background: theme.node.fill, color: theme.node.text }}>
            <div className="flex min-w-0 items-center gap-2 text-sm opacity-70">
                <Music2 className="size-4 shrink-0" />
                <span className="truncate">{node.title || t("canvas.node.audio")}</span>
            </div>
            <AudioWaveformTools key={attempt} node={node} theme={theme} src={retrySource || content} onToolResult={onAudioToolResult} onSourceError={handleSourceError} />
        </div>
    );
}
