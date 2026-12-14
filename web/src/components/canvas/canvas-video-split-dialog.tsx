import { useEffect, useRef, useState } from "react";
import { Alert, Button, Modal, Progress } from "antd";
import { Check, Volume2, VolumeX, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { extractAudioTrack, planVideoSplit, probeVideoSource, stripAudioTrack, type ExtractAudioResult, type StripAudioResult, type VideoProbeResult } from "@/lib/canvas/video-split";

export type VideoSplitMode = "extractAudio" | "mute";
export type VideoSplitResult = ({ mode: "extractAudio" } & ExtractAudioResult) | ({ mode: "mute" } & StripAudioResult);

/**
 * 音视频分离弹窗（拆音轨/去音轨，仿 canvas-node-video-crop-dialog 的进度/取消/失败显形口径）。
 * 打开先探针：无音轨/超实时上限直接禁用确认并给出原因；处理中进度条+可取消，不静默卡死；
 * 失败带原文留在弹窗内，不产出半成品节点。结果节点由宿主 onConfirm 落地（见汇报接线说明）。
 */
export function CanvasVideoSplitDialog({ src, title, mode, open, onClose, onConfirm }: { src: string; title: string; mode: VideoSplitMode; open: boolean; onClose: () => void; onConfirm: (result: VideoSplitResult) => void }) {
    const { t } = useTranslation();
    const abortRef = useRef<AbortController | null>(null);
    const [probe, setProbe] = useState<VideoProbeResult | null>(null);
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState<number | null>(0);
    const [error, setError] = useState("");

    useEffect(() => {
        if (!open) {
            abortRef.current?.abort();
            return;
        }
        setProbe(null);
        setBusy(false);
        setProgress(0);
        setError("");
        let cancelled = false;
        void probeVideoSource(src)
            .then((result) => {
                if (!cancelled) setProbe(result);
            })
            .catch((probeError) => {
                if (!cancelled) setError(`${t("canvas.videoSplit.probeFailed")}：${probeError instanceof Error ? probeError.message : String(probeError)}`);
            });
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, src, mode]);

    const plan = planVideoSplit(probe?.durationSec);
    const disabledReason = !probe
        ? null
        : probe.audio === "none"
          ? t(mode === "extractAudio" ? "canvas.videoTools.disabledNoAudio" : "canvas.videoTools.disabledAlreadySilent")
          : plan.tooLong
            ? t("canvas.videoTools.disabledTooLong")
            : null;

    const start = async () => {
        if (!probe || busy || disabledReason) return;
        setError("");
        setBusy(true);
        setProgress(0);
        const controller = new AbortController();
        abortRef.current = controller;
        try {
            const options = { src, signal: controller.signal, onProgress: setProgress };
            if (mode === "extractAudio") onConfirm({ mode, ...(await extractAudioTrack(options)) });
            else onConfirm({ mode, ...(await stripAudioTrack(options)) });
        } catch (splitError) {
            if ((splitError as Error)?.name === "AbortError") setError(t("canvas.videoSplit.canceled"));
            else setError(`${t("canvas.videoSplit.failed")}：${splitError instanceof Error ? splitError.message : String(splitError)}`);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal title={t(mode === "extractAudio" ? "canvas.videoSplit.extractTitle" : "canvas.videoSplit.muteTitle", { title })} open={open && Boolean(src)} onCancel={onClose} footer={null} width={560} centered destroyOnHidden transitionName="" maskTransitionName="">
            <div className="space-y-4" data-canvas-no-zoom>
                <video src={src} controls={!busy} playsInline preload="metadata" className="block max-h-[42vh] w-full rounded-lg bg-black object-contain" />
                {probe ? (
                    <p className="text-xs opacity-70">
                        {t("canvas.videoSplit.meta", {
                            width: probe.width,
                            height: probe.height,
                            duration: probe.durationSec ? probe.durationSec.toFixed(1) : "?",
                            audio: t(probe.audio === "has" ? "canvas.videoSplit.audioHas" : probe.audio === "none" ? "canvas.videoSplit.audioNone" : "canvas.videoSplit.audioUnknown"),
                        })}
                    </p>
                ) : error ? null : (
                    <p className="text-xs opacity-55">{t("canvas.videoSplit.probing")}</p>
                )}
                <p className="text-xs opacity-55">{t(plan.longHint ? "canvas.videoSplit.hintLong" : "canvas.videoSplit.hint")}</p>
                {disabledReason ? <Alert type="warning" showIcon message={disabledReason} /> : null}
                {busy ? <Progress percent={progress === null ? undefined : Math.round(progress * 100)} status="active" {...(progress === null ? { showInfo: false } : {})} /> : null}
                {error ? <Alert type="error" showIcon message={error} /> : null}
                <div className="flex items-center justify-end gap-2">
                    {busy ? (
                        <Button danger icon={<X className="size-4" />} onClick={() => abortRef.current?.abort()}>
                            {t("canvas.videoSplit.cancel")}
                        </Button>
                    ) : (
                        <Button icon={<X className="size-4" />} onClick={onClose}>
                            {t("canvas.editors.cancel")}
                        </Button>
                    )}
                    <Button type="primary" icon={busy ? (mode === "extractAudio" ? <Volume2 className="size-4 animate-pulse" /> : <VolumeX className="size-4 animate-pulse" />) : <Check className="size-4" />} disabled={!probe || busy || Boolean(disabledReason)} onClick={() => void start()}>
                        {busy ? t("canvas.videoSplit.working") : t(mode === "extractAudio" ? "canvas.videoSplit.confirmExtract" : "canvas.videoSplit.confirmMute")}
                    </Button>
                </div>
            </div>
        </Modal>
    );
}
