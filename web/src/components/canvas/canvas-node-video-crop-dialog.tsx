import { useEffect, useRef, useState } from "react";
import { Alert, Button, Modal, Progress, Slider } from "antd";
import { Check, Scissors, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { CanvasCropOverlay } from "@/components/canvas/canvas-crop-overlay";
import { DEFAULT_CROP, type CropRect } from "@/lib/canvas/crop-rect";
import { planVideoCrop, recordCroppedVideo } from "@/lib/canvas/video-crop";

export type VideoCropResult = { blob: Blob; mimeType: string; width: number; height: number; durationMs: number; hasAudio: boolean };

/**
 * 在播放器上裁剪视频（ComfyReel 中项 #15）：空间裁剪手柄叠在播放器上 + 起止时间裁剪，
 * 纯前端 canvas/MediaRecorder 实时重编码（耗时≈裁剪后时长，界面明示），不调模型。
 * 失败带原文显形在弹窗内，不关闭、不产出半成品节点。
 */
export function CanvasNodeVideoCropDialog({ src, title, open, onClose, onConfirm }: { src: string; title: string; open: boolean; onClose: () => void; onConfirm: (result: VideoCropResult) => void }) {
    const { t } = useTranslation();
    const videoRef = useRef<HTMLVideoElement>(null);
    const abortRef = useRef<AbortController | null>(null);
    const [crop, setCrop] = useState<CropRect>(DEFAULT_CROP);
    const [meta, setMeta] = useState<{ width: number; height: number; duration: number } | null>(null);
    const [range, setRange] = useState<[number, number]>([0, 0]);
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState(0);
    const [error, setError] = useState("");

    useEffect(() => {
        if (!open) {
            abortRef.current?.abort();
            return;
        }
        setCrop(DEFAULT_CROP);
        setMeta(null);
        setRange([0, 0]);
        setBusy(false);
        setProgress(0);
        setError("");
    }, [open, src]);

    const startExport = async () => {
        if (!meta || busy) return;
        setError("");
        setBusy(true);
        setProgress(0);
        const controller = new AbortController();
        abortRef.current = controller;
        try {
            const plan = planVideoCrop(crop, meta.width, meta.height, range[0], range[1], meta.duration);
            const result = await recordCroppedVideo({ src, plan, signal: controller.signal, onProgress: setProgress });
            onConfirm({ ...result, width: plan.outputWidth, height: plan.outputHeight, durationMs: Math.round((plan.endSec - plan.startSec) * 1000) });
        } catch (exportError) {
            if ((exportError as Error)?.name === "AbortError") setError(t("canvas.videoCrop.canceled"));
            else setError(`${t("canvas.videoCrop.failed")}：${exportError instanceof Error ? exportError.message : String(exportError)}`);
        } finally {
            setBusy(false);
        }
    };

    const output = meta ? planVideoCrop(crop, meta.width, meta.height, range[0], range[1] || meta.duration, meta.duration) : null;

    return (
        <Modal title={t("canvas.videoCrop.title", { title })} open={open && Boolean(src)} onCancel={onClose} footer={null} width={820} centered destroyOnHidden transitionName="" maskTransitionName="">
            <div className="space-y-4" data-canvas-no-zoom>
                <div data-crop-stage="true" className="relative mx-auto w-full max-w-[760px] overflow-hidden rounded-lg bg-black" style={meta ? { aspectRatio: `${meta.width} / ${meta.height}`, width: `min(760px, calc(56vh * ${meta.width / meta.height}))` } : { aspectRatio: "16 / 9" }}>
                    <video
                        ref={videoRef}
                        src={src}
                        controls={!busy}
                        playsInline
                        preload="metadata"
                        className="block h-full w-full object-contain"
                        onLoadedMetadata={(event) => {
                            const video = event.currentTarget;
                            setMeta({ width: video.videoWidth, height: video.videoHeight, duration: video.duration || 0 });
                            setRange([0, video.duration || 0]);
                        }}
                        onError={() => setError(t("canvas.videoCrop.loadFailed"))}
                    />
                    {!busy ? <CanvasCropOverlay crop={crop} onChange={setCrop} /> : null}
                </div>
                {meta ? (
                    <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs opacity-70">
                            <span>{t("canvas.videoCrop.trim", { start: range[0].toFixed(1), end: range[1].toFixed(1), duration: meta.duration.toFixed(1) })}</span>
                            {output ? <span>{t("canvas.videoCrop.output", { width: output.outputWidth, height: output.outputHeight })}</span> : null}
                        </div>
                        <Slider
                            range
                            min={0}
                            max={Math.max(0.1, meta.duration)}
                            step={0.1}
                            value={range}
                            disabled={busy}
                            onChange={(value) => {
                                const next = value as [number, number];
                                setRange(next);
                                if (videoRef.current) videoRef.current.currentTime = next[0];
                            }}
                        />
                        <p className="text-xs opacity-55">{t("canvas.videoCrop.hint")}</p>
                    </div>
                ) : (
                    <p className="text-xs opacity-55">{t("canvas.editors.loading")}</p>
                )}
                {busy ? <Progress percent={Math.round(progress * 100)} status="active" /> : null}
                {error ? <Alert type="error" showIcon message={error} /> : null}
                <div className="flex items-center justify-end gap-2">
                    <Button onClick={() => setCrop(DEFAULT_CROP)} disabled={busy}>
                        {t("canvas.editors.reset")}
                    </Button>
                    {busy ? (
                        <Button danger icon={<X className="size-4" />} onClick={() => abortRef.current?.abort()}>
                            {t("canvas.videoCrop.cancelExport")}
                        </Button>
                    ) : (
                        <Button icon={<X className="size-4" />} onClick={onClose}>
                            {t("canvas.editors.cancel")}
                        </Button>
                    )}
                    <Button type="primary" icon={busy ? <Scissors className="size-4 animate-pulse" /> : <Check className="size-4" />} disabled={!meta || busy} onClick={() => void startExport()}>
                        {busy ? t("canvas.videoCrop.exporting") : t("canvas.videoCrop.confirm")}
                    </Button>
                </div>
            </div>
        </Modal>
    );
}
