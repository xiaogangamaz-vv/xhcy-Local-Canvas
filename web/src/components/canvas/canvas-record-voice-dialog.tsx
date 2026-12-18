import { useEffect, useRef, useState } from "react";
import { App, Button, Input, Modal, Radio } from "antd";
import { Mic, RotateCcw, Square } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { initialRecordState, pickRecordMimeType, recordTransition, validateRecordSave, RECORD_MAX_SEC, RECORD_PROMPT_SENTENCES, type RecordState } from "@/lib/canvas/record-voice";
import { uploadMediaFile } from "@/services/file-storage";
import { useThemeStore } from "@/stores/use-theme-store";

import { CanvasAudioUnlockDialog } from "./canvas-audio-unlock-dialog";
import type { VoiceLibraryApi } from "./voice-preset-bar";

type CanvasRecordVoiceDialogProps = {
    open: boolean;
    onClose: () => void;
    library: VoiceLibraryApi;
};

/**
 * 录音注册音色（第五批泳道E）：朗读提示句录制 → 试听/重录 → 存为「我的音色」样本。
 * 样本保存仅参考试听、不发上游；真克隆走解锁弹窗（收尾批泳道 C，付费确认）；
 * 降噪需上游音频
 * 处理 API，暂无，明示门控。麦克风权限拒绝/浏览器不支持时失败原文显形。
 * 录音上限 RECORD_MAX_SEC 秒，到限自动停止并披露。
 */
export function CanvasRecordVoiceDialog({ open, onClose, library }: CanvasRecordVoiceDialogProps) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [state, setState] = useState<RecordState>(initialRecordState);
    const [sentence, setSentence] = useState<string>(RECORD_PROMPT_SENTENCES[0]);
    const [name, setName] = useState("");
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);
    const [cloneOpen, setCloneOpen] = useState(false);
    const recorderRef = useRef<MediaRecorder | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const chunksRef = useRef<Blob[]>([]);
    const blobRef = useRef<Blob | null>(null);
    const startedAtRef = useRef(0);
    const timerRef = useRef<number | null>(null);
    const stateRef = useRef(state);
    stateRef.current = state;

    const dispatch = (event: Parameters<typeof recordTransition>[1]) => setState((current) => recordTransition(current, event));

    const cleanupStream = () => {
        if (timerRef.current !== null) window.clearInterval(timerRef.current);
        timerRef.current = null;
        streamRef.current?.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        recorderRef.current = null;
    };

    useEffect(
        () => () => {
            cleanupStream();
            if (previewUrl) URL.revokeObjectURL(previewUrl);
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [],
    );

    const stopRecording = () => {
        if (recorderRef.current && recorderRef.current.state !== "inactive") recorderRef.current.stop();
    };

    const startRecording = async () => {
        dispatch({ type: "start" });
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
            dispatch({ type: "denied", error: t("canvas.recordVoice.unsupported") });
            return;
        }
        let stream: MediaStream;
        try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch (error) {
            dispatch({ type: "denied", error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
            return;
        }
        streamRef.current = stream;
        chunksRef.current = [];
        blobRef.current = null;
        const mimeType = pickRecordMimeType((mime) => MediaRecorder.isTypeSupported(mime));
        const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        recorderRef.current = recorder;
        recorder.ondataavailable = (event) => {
            if (event.data.size) chunksRef.current.push(event.data);
        };
        recorder.onstop = () => {
            const blob = new Blob(chunksRef.current, { type: recorder.mimeType || mimeType || "audio/webm" });
            blobRef.current = blob;
            setPreviewUrl((current) => {
                if (current) URL.revokeObjectURL(current);
                return URL.createObjectURL(blob);
            });
            cleanupStream();
            if (stateRef.current.phase === "recording") dispatch({ type: "stop" });
        };
        recorder.onerror = (event) => {
            cleanupStream();
            dispatch({ type: "denied", error: String((event as { error?: unknown }).error ?? event) });
        };
        startedAtRef.current = Date.now();
        recorder.start();
        dispatch({ type: "granted" });
        timerRef.current = window.setInterval(() => {
            const elapsed = (Date.now() - startedAtRef.current) / 1000;
            dispatch({ type: "tick", elapsedSec: elapsed });
            if (elapsed >= RECORD_MAX_SEC) stopRecording();
        }, 200);
    };

    const save = async () => {
        const check = validateRecordSave({ name, durationSec: state.elapsedSec });
        if (!check.ok) {
            message.error(t(check.reason === "nameEmpty" ? "canvas.recordVoice.nameEmpty" : "canvas.recordVoice.tooShort"));
            return;
        }
        if (!blobRef.current) {
            message.error(t("canvas.recordVoice.noRecording"));
            return;
        }
        dispatch({ type: "save" });
        try {
            const uploaded = await uploadMediaFile(blobRef.current, "audio");
            const preset = library.create({
                name: check.name,
                voice: "alloy",
                format: "mp3",
                speed: "1",
                instructions: "",
                sample: { storageKey: uploaded.storageKey, durationMs: Math.round(state.elapsedSec * 1000), mimeType: uploaded.mimeType },
            });
            if (!preset) throw new Error(t("canvas.audioTools.saveVoiceUnavailable"));
            dispatch({ type: "saved" });
            message.success(t("canvas.recordVoice.saved", { name: check.name }));
            setName("");
            onClose();
        } catch (error) {
            dispatch({ type: "saveFailed", error: error instanceof Error ? error.message : String(error) });
        }
    };

    const busy = state.phase === "requesting" || state.phase === "recording" || state.phase === "saving";

    return (
        <Modal
            title={
                <span className="flex items-center gap-2">
                    <Mic className="size-4" />
                    {t("canvas.recordVoice.title")}
                </span>
            }
            open={open}
            centered
            width={560}
            onCancel={() => {
                if (!busy) onClose();
            }}
            closable={!busy}
            maskClosable={!busy}
            destroyOnHidden
            footer={
                <div className="flex items-center justify-end gap-2">
                    <Button onClick={onClose} disabled={busy}>
                        {t("canvas.dubbing.close")}
                    </Button>
                    {state.phase === "recording" ? (
                        <Button danger icon={<Square className="size-3.5" />} onClick={stopRecording}>
                            {t("canvas.recordVoice.stop")}
                        </Button>
                    ) : state.phase === "recorded" || state.phase === "saving" ? (
                        <>
                            <Button icon={<RotateCcw className="size-3.5" />} disabled={state.phase === "saving"} onClick={() => dispatch({ type: "rerecord" })}>
                                {t("canvas.recordVoice.rerecord")}
                            </Button>
                            <Button type="primary" loading={state.phase === "saving"} onClick={() => void save()}>
                                {t("canvas.recordVoice.save")}
                            </Button>
                        </>
                    ) : (
                        <Button type="primary" icon={<Mic className="size-3.5" />} loading={state.phase === "requesting"} onClick={() => void startRecording()}>
                            {t("canvas.recordVoice.start")}
                        </Button>
                    )}
                </div>
            }
        >
            <div data-canvas-no-zoom className="space-y-4 pt-2" style={{ color: theme.node.text }}>
                <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                    {t("canvas.recordVoice.hint", { max: RECORD_MAX_SEC })}
                </div>
                <div className="space-y-2">
                    <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                        {t("canvas.recordVoice.pickSentence")}
                    </div>
                    <Radio.Group value={sentence} onChange={(event) => setSentence(event.target.value as string)} disabled={busy} className="flex flex-col gap-1.5">
                        {RECORD_PROMPT_SENTENCES.map((item) => (
                            <Radio key={item} value={item}>
                                {item}
                            </Radio>
                        ))}
                    </Radio.Group>
                </div>
                {state.phase === "recording" ? (
                    <div className="text-sm tabular-nums" style={{ color: theme.error.strong }}>
                        {t("canvas.recordVoice.recording", { elapsed: state.elapsedSec.toFixed(1), max: RECORD_MAX_SEC })}
                    </div>
                ) : null}
                {state.autoStopped ? (
                    <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                        {t("canvas.recordVoice.autoStopped", { max: RECORD_MAX_SEC })}
                    </div>
                ) : null}
                {previewUrl && (state.phase === "recorded" || state.phase === "saving") ? (
                    <div className="space-y-2">
                        <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                            {t("canvas.recordVoice.preview", { seconds: state.elapsedSec.toFixed(1) })}
                        </div>
                        <audio src={previewUrl} controls preload="metadata" className="w-full" />
                        <Input value={name} placeholder={t("canvas.recordVoice.namePlaceholder")} onChange={(event) => setName(event.target.value)} />
                    </div>
                ) : null}
                {state.error ? (
                    <div className="text-xs leading-5" style={{ color: theme.error.strong }}>
                        {state.error}
                    </div>
                ) : null}
                <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                    {t("canvas.audioUnlock.recordCloneNote", { defaultValue: "保存样本只存本机；要把这段录音注册成真克隆音色，录好后点「真克隆这段录音」提交（付费，弹窗内确认计费）。" })}
                </div>
                {previewUrl && state.phase === "recorded" ? (
                    <Button onClick={() => setCloneOpen(true)}>{t("canvas.audioUnlock.cloneRecording", { defaultValue: "真克隆这段录音" })}</Button>
                ) : null}
                <CanvasAudioUnlockDialog open={cloneOpen} initialTab="clone" initialFile={blobRef.current} initialFileName="recording.webm" library={library} onClose={() => setCloneOpen(false)} />
                <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                    {t("canvas.recordVoice.denoiseGated")}
                </div>
            </div>
        </Modal>
    );
}
