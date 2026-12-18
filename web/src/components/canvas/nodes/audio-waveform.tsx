import { useCallback, useEffect, useRef, useState } from "react";
import { App } from "antd";
import { ArrowDown, ArrowUp, Download, Gauge, Pause, Play, RotateCcw, Scissors, Settings2, Split, BookmarkPlus, Volume2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { CanvasTheme } from "@/lib/canvas-theme";
import {
    AUDIO_DECODE_MAX_DURATION_SEC,
    AUDIO_SPLIT_DEFAULTS,
    AUDIO_GAIN_MAX_DB,
    AUDIO_GAIN_MIN_DB,
    AUDIO_TOOL_IDS,
    AUDIO_QUICK_TOOLS_STORAGE_KEY,
    applyGainDb,
    audioDecodeGate,
    computePeaks,
    detectSilenceSplits,
    encodeWav,
    formatAudioTime,
    manualSplitRanges,
    moveAudioQuickToolId,
    readAudioQuickToolsConfig,
    resampleSpeed,
    setAudioQuickToolVisible,
    sliceChannels,
    validateTrimRange,
    type AudioQuickToolsConfig,
    type AudioRange,
    type AudioToolId,
} from "@/lib/canvas/audio-tools";
import { getMediaBlob } from "@/services/file-storage";
import type { CanvasNodeData } from "@/types/canvas";
import { CanvasAudioUnlockDialog, type AudioUnlockTab } from "../canvas-audio-unlock-dialog";
import { useVoiceLibrary } from "../voice-preset-bar";

/**
 * 音频波形播放器 + 工具面板（ComfyReel 第二批泳道D）。
 * 数据模型说明：音频节点只有单条 content/storageKey（无 images[]/texts[] 式多片段
 * 模型），故本组件只做单条波形；切分产物由宿主落多个独立音频节点，不硬造多片段模型。
 * 截取/变速/切分产物统一前端编码 WAV，经 onToolResult 交宿主落新节点；
 * 宿主未接线时相关工具禁用并明示原因，不假装完成。
 */
export type AudioToolResult = { blob: Blob; title: string; durationMs: number; kind: "trim" | "speed" | "split" | "gain" };
export type AudioEmptyAction = "upload" | "dubbing";

type Decoded = { channels: Float32Array[]; sampleRate: number; duration: number; peaks: number[] };

const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

export function AudioWaveformTools({ node, theme, src, onToolResult, onSourceError }: { node: CanvasNodeData; theme: CanvasTheme; src: string; onToolResult?: (node: CanvasNodeData, results: AudioToolResult[]) => void; onSourceError?: () => void }) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const audioRef = useRef<HTMLAudioElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const dragRef = useRef<{ startX: number; startTime: number; moved: boolean } | null>(null);
    const [decoded, setDecoded] = useState<Decoded | null>(null);
    const [decodeError, setDecodeError] = useState<string | null>(null);
    const [playing, setPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(node.metadata?.durationMs ? node.metadata.durationMs / 1000 : 0);
    const [selection, setSelection] = useState<AudioRange | null>(null);
    const [activeTool, setActiveTool] = useState<AudioToolId | null>(null);
    const [toolError, setToolError] = useState<string | null>(null);
    const [speed, setSpeed] = useState(1.25);
    const [gainDb, setGainDb] = useState(3);
    const [splitMode, setSplitMode] = useState<"pause" | "manual">("pause");
    const [thresholdDb, setThresholdDb] = useState<number>(AUDIO_SPLIT_DEFAULTS.thresholdDb);
    const [minSilenceMs, setMinSilenceMs] = useState<number>(AUDIO_SPLIT_DEFAULTS.minSilenceMs);
    const [minSegmentMs, setMinSegmentMs] = useState<number>(AUDIO_SPLIT_DEFAULTS.minSegmentMs);
    const [splitPreview, setSplitPreview] = useState<AudioRange[] | null>(null);
    const [splitPoints, setSplitPoints] = useState<number[]>([]);
    const [voiceName, setVoiceName] = useState("");
    const [unlock, setUnlock] = useState<{ tab: AudioUnlockTab; file: Blob | null } | null>(null);
    const [customizing, setCustomizing] = useState(false);
    const [toolbarConfig, setToolbarConfig] = useState<AudioQuickToolsConfig>(() => {
        try {
            return readAudioQuickToolsConfig(JSON.parse(window.localStorage.getItem(AUDIO_QUICK_TOOLS_STORAGE_KEY) || "null"));
        } catch {
            return readAudioQuickToolsConfig(null);
        }
    });
    const library = useVoiceLibrary();
    const storageKey = node.metadata?.storageKey;

    const persistToolbar = useCallback((next: AudioQuickToolsConfig) => {
        setToolbarConfig(next);
        try {
            window.localStorage.setItem(AUDIO_QUICK_TOOLS_STORAGE_KEY, JSON.stringify(next));
        } catch {
            /* 存储不可用时仅本次生效，不静默假装已保存：由调用方文案不承诺持久化 */
        }
    }, []);

    // 解码：先过字节/时长上限闸门，超限或解码失败明示原因并回退原生播放器（下方渲染）。
    useEffect(() => {
        let live = true;
        setDecoded(null);
        setDecodeError(null);
        setSelection(null);
        setSplitPoints([]);
        setSplitPreview(null);
        const gate = audioDecodeGate(node.metadata?.bytes);
        if (!gate.ok) {
            setDecodeError(t("canvas.audioTools.decodeTooLarge"));
            return;
        }
        if (node.metadata?.durationMs && node.metadata.durationMs / 1000 > AUDIO_DECODE_MAX_DURATION_SEC) {
            setDecodeError(t("canvas.audioTools.decodeTooLong"));
            return;
        }
        void (async () => {
            try {
                const blob = storageKey ? await getMediaBlob(storageKey).catch(() => null) : await fetch(src).then((res) => (res.ok ? res.blob() : Promise.reject(new Error(`HTTP ${res.status}`))));
                if (!blob) throw new Error(t("canvas.node.mediaSourceMissing"));
                if (!audioDecodeGate(blob.size).ok) {
                    if (live) setDecodeError(t("canvas.audioTools.decodeTooLarge"));
                    return;
                }
                const buffer = await blob.arrayBuffer();
                const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
                if (!Ctx) throw new Error("Web Audio unavailable");
                const ctx = new Ctx();
                try {
                    const audioBuffer = await ctx.decodeAudioData(buffer);
                    if (!live) return;
                    if (audioBuffer.duration > AUDIO_DECODE_MAX_DURATION_SEC) {
                        setDecodeError(t("canvas.audioTools.decodeTooLong"));
                        return;
                    }
                    const channels = Array.from({ length: audioBuffer.numberOfChannels }, (_, i) => audioBuffer.getChannelData(i).slice());
                    setDecoded({ channels, sampleRate: audioBuffer.sampleRate, duration: audioBuffer.duration, peaks: computePeaks(channels, 240) });
                    setDuration(audioBuffer.duration);
                } finally {
                    void ctx.close().catch(() => undefined);
                }
            } catch (error) {
                if (live) setDecodeError(t("canvas.audioTools.decodeFailed", { error: error instanceof Error ? error.message : String(error) }));
            }
        })();
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [src, storageKey]);

    // 波形绘制：峰值条 + 已播放段着色 + 选区底色 + 切分点线。
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !decoded) return;
        const dpr = window.devicePixelRatio || 1;
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        if (!width || !height) return;
        canvas.width = width * dpr;
        canvas.height = height * dpr;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, width, height);
        if (selection && decoded.duration > 0) {
            ctx.fillStyle = theme.toolbar.activeBg;
            ctx.fillRect((selection.start / decoded.duration) * width, 0, ((selection.end - selection.start) / decoded.duration) * width, height);
        }
        const barWidth = width / decoded.peaks.length;
        decoded.peaks.forEach((peak, index) => {
            const x = index * barWidth;
            const barHeight = Math.max(2, peak * (height - 6));
            const time = (index / decoded.peaks.length) * decoded.duration;
            ctx.fillStyle = time <= currentTime ? theme.node.text : theme.node.faint;
            ctx.fillRect(x, (height - barHeight) / 2, Math.max(1, barWidth - 1), barHeight);
        });
        ctx.fillStyle = theme.error.strong;
        for (const point of splitPoints) {
            if (decoded.duration > 0) ctx.fillRect((point / decoded.duration) * width - 0.5, 0, 1, height);
        }
    }, [decoded, currentTime, selection, splitPoints, theme]);

    useEffect(() => {
        if (!playing) return;
        const timer = window.setInterval(() => setCurrentTime(audioRef.current?.currentTime ?? 0), 100);
        return () => window.clearInterval(timer);
    }, [playing]);

    const seekTo = (time: number) => {
        const audio = audioRef.current;
        if (!audio || !duration) return;
        audio.currentTime = Math.max(0, Math.min(duration, time));
        setCurrentTime(audio.currentTime);
    };

    const timeAtPointer = (event: React.PointerEvent<HTMLCanvasElement>) => {
        const rect = event.currentTarget.getBoundingClientRect();
        return duration ? Math.max(0, Math.min(duration, ((event.clientX - rect.left) / rect.width) * duration)) : 0;
    };

    const togglePlay = () => {
        const audio = audioRef.current;
        if (!audio) return;
        if (audio.paused) void audio.play().catch((error: unknown) => message.error(error instanceof Error ? error.message : String(error)));
        else audio.pause();
    };

    const emitResults = (kind: AudioToolResult["kind"], ranges: { channels: Float32Array[]; title: string }[]) => {
        if (!decoded || !onToolResult) return;
        onToolResult(
            node,
            ranges.map((item) => ({
                blob: new Blob([encodeWav(item.channels, decoded.sampleRate) as BlobPart], { type: "audio/wav" }),
                title: item.title,
                durationMs: Math.round(((item.channels[0]?.length ?? 0) / decoded.sampleRate) * 1000),
                kind,
            })),
        );
        message.success(t("canvas.audioTools.resultCreated", { count: ranges.length }));
    };

    const applyTrim = () => {
        setToolError(null);
        if (!decoded) return;
        if (!selection) return setToolError(t("canvas.audioTools.trimNoSelection"));
        const check = validateTrimRange(selection.start, selection.end, decoded.duration);
        if (!check.ok) return setToolError(t(`canvas.audioTools.trimInvalid.${check.reason}`));
        emitResults("trim", [{ channels: sliceChannels(decoded.channels, decoded.sampleRate, check.range), title: `${node.title} · ${formatAudioTime(check.range.start)}-${formatAudioTime(check.range.end)}` }]);
    };

    const applySpeed = () => {
        setToolError(null);
        if (!decoded) return;
        emitResults("speed", [{ channels: resampleSpeed(decoded.channels, speed), title: `${node.title} · ${speed.toFixed(2)}x` }]);
    };

    const applyGain = () => {
        setToolError(null);
        if (!decoded) return;
        emitResults("gain", [{ channels: applyGainDb(decoded.channels, gainDb), title: `${node.title} · ${gainDb > 0 ? "+" : ""}${gainDb}dB` }]);
    };

    const previewSplit = () => {
        setToolError(null);
        if (!decoded) return;
        const ranges = detectSilenceSplits(decoded.channels, decoded.sampleRate, { thresholdDb, minSilenceMs, minSegmentMs });
        setSplitPreview(ranges);
        if (!ranges.length) setToolError(t("canvas.audioTools.splitNone"));
        else if (ranges.length === 1) setToolError(t("canvas.audioTools.splitOnlyOne"));
    };

    const applySplit = () => {
        setToolError(null);
        if (!decoded) return;
        let ranges: AudioRange[] | null = null;
        if (splitMode === "pause") {
            ranges = splitPreview ?? detectSilenceSplits(decoded.channels, decoded.sampleRate, { thresholdDb, minSilenceMs, minSegmentMs });
            if (!ranges.length) return setToolError(t("canvas.audioTools.splitNone"));
            if (ranges.length === 1) return setToolError(t("canvas.audioTools.splitOnlyOne"));
        } else {
            const check = manualSplitRanges(decoded.duration, splitPoints);
            if (!check.ok) return setToolError(t(`canvas.audioTools.manualSplitInvalid.${check.reason}`));
            ranges = check.ranges;
        }
        emitResults(
            "split",
            ranges.map((range, index) => ({
                channels: sliceChannels(decoded.channels, decoded.sampleRate, range),
                title: `${node.title} · ${index + 1}/${ranges!.length}`,
            })),
        );
    };

    const sampleSource = storageKey || (node.metadata?.content && !node.metadata.content.startsWith("data:") ? node.metadata.content : undefined);
    const saveVoice = () => {
        setToolError(null);
        const name = voiceName.trim() || node.title;
        if (!sampleSource) return setToolError(t("canvas.audioTools.saveVoiceNoSample"));
        const preset = library.create({
            name,
            model: node.metadata?.model || "",
            voice: node.metadata?.audioVoice || "alloy",
            format: node.metadata?.audioFormat || "mp3",
            speed: node.metadata?.audioSpeed || "1",
            instructions: node.metadata?.audioInstructions || "",
            sample: { ...(storageKey ? { storageKey } : { content: sampleSource }), durationMs: node.metadata?.durationMs, mimeType: node.metadata?.mimeType },
        });
        if (!preset) return setToolError(t("canvas.audioTools.saveVoiceUnavailable"));
        message.success(t("canvas.audioTools.saveVoiceDone", { name }));
        setVoiceName("");
    };

    // 真克隆/ASR 语义切分（收尾批泳道 C）：取本节点音频 Blob 预置进解锁弹窗，
    // 付费提交在弹窗内计费确认后才发生；取不到 Blob 时失败显形不假装。
    const openUnlock = async (tab: AudioUnlockTab) => {
        setToolError(null);
        try {
            const blob = storageKey ? await getMediaBlob(storageKey).catch(() => null) : await fetch(src).then((res) => (res.ok ? res.blob() : Promise.reject(new Error(`HTTP ${res.status}`))));
            if (!blob) throw new Error(t("canvas.node.mediaSourceMissing"));
            setUnlock({ tab, file: blob });
        } catch (error) {
            setToolError(error instanceof Error ? error.message : String(error));
        }
    };

    const download = () => {
        const link = document.createElement("a");
        link.href = src;
        link.download = node.title || "audio";
        link.click();
    };

    const toolMeta: Record<AudioToolId, { icon: React.ReactNode; label: string; disabledReason?: string; run: () => void }> = {
        trim: {
            icon: <Scissors className="size-3.5" />,
            label: t("canvas.audioTools.trim"),
            disabledReason: !decoded ? t("canvas.audioTools.needDecode") : !onToolResult ? t("canvas.audioTools.hostNotWired") : undefined,
            run: () => setActiveTool(activeTool === "trim" ? null : "trim"),
        },
        speed: {
            icon: <Gauge className="size-3.5" />,
            label: t("canvas.audioTools.speed"),
            disabledReason: !decoded ? t("canvas.audioTools.needDecode") : !onToolResult ? t("canvas.audioTools.hostNotWired") : undefined,
            run: () => setActiveTool(activeTool === "speed" ? null : "speed"),
        },
        split: {
            icon: <Split className="size-3.5" />,
            label: t("canvas.audioTools.split"),
            disabledReason: !decoded ? t("canvas.audioTools.needDecode") : !onToolResult ? t("canvas.audioTools.hostNotWired") : undefined,
            run: () => setActiveTool(activeTool === "split" ? null : "split"),
        },
        gain: {
            icon: <Volume2 className="size-3.5" />,
            label: t("canvas.audioTools.gain"),
            disabledReason: !decoded ? t("canvas.audioTools.needDecode") : !onToolResult ? t("canvas.audioTools.hostNotWired") : undefined,
            run: () => setActiveTool(activeTool === "gain" ? null : "gain"),
        },
        saveVoice: {
            icon: <BookmarkPlus className="size-3.5" />,
            label: t("canvas.audioTools.saveVoice"),
            disabledReason: !library.loaded || library.loadError || library.corrupt ? t("canvas.audioTools.saveVoiceUnavailable") : !sampleSource ? t("canvas.audioTools.saveVoiceNoSample") : undefined,
            run: () => setActiveTool(activeTool === "saveVoice" ? null : "saveVoice"),
        },
        download: { icon: <Download className="size-3.5" />, label: t("canvas.audioTools.download"), run: download },
    };

    const btnClass = "flex h-7 items-center gap-1 rounded-lg px-2 text-xs transition hover:bg-black/5 dark:hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40";
    const inputClass = "h-7 rounded-md border bg-transparent px-1.5 text-xs outline-none";

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-2" onMouseDown={stop} onPointerDown={stop} onDoubleClick={stop}>
            <audio
                ref={audioRef}
                src={src}
                preload="metadata"
                className={decodeError ? "w-full" : "hidden"}
                controls={Boolean(decodeError)}
                data-canvas-no-zoom
                onError={onSourceError}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
                onLoadedMetadata={(event) => {
                    if (!decoded && Number.isFinite(event.currentTarget.duration)) setDuration(event.currentTarget.duration);
                }}
                onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
            />
            {decodeError ? (
                <div className="text-xs leading-5" style={{ color: theme.error.strong }}>
                    {decodeError}
                </div>
            ) : (
                <>
                    <div className="flex items-center gap-2">
                        <button type="button" className={btnClass} style={{ color: theme.node.text }} title={playing ? t("canvas.audioTools.pause") : t("canvas.audioTools.play")} onClick={togglePlay}>
                            {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
                        </button>
                        <span className="shrink-0 text-xs tabular-nums" style={{ color: theme.node.muted }}>
                            {formatAudioTime(currentTime)} / {formatAudioTime(duration)}
                        </span>
                        {selection ? (
                            <span className="min-w-0 truncate text-xs tabular-nums" style={{ color: theme.node.muted }}>
                                {t("canvas.audioTools.selection", { start: formatAudioTime(selection.start), end: formatAudioTime(selection.end) })}
                            </span>
                        ) : null}
                    </div>
                    <canvas
                        ref={canvasRef}
                        className="h-14 w-full cursor-pointer touch-none rounded-lg"
                        style={{ background: theme.toolbar.activeBg }}
                        data-canvas-no-zoom
                        title={t("canvas.audioTools.waveformHint")}
                        onPointerDown={(event) => {
                            stop(event);
                            event.currentTarget.setPointerCapture(event.pointerId);
                            dragRef.current = { startX: event.clientX, startTime: timeAtPointer(event), moved: false };
                        }}
                        onPointerMove={(event) => {
                            const drag = dragRef.current;
                            if (!drag) return;
                            if (Math.abs(event.clientX - drag.startX) > 4) drag.moved = true;
                            if (drag.moved) {
                                const time = timeAtPointer(event);
                                setSelection({ start: Math.min(drag.startTime, time), end: Math.max(drag.startTime, time) });
                            }
                        }}
                        onPointerUp={(event) => {
                            const drag = dragRef.current;
                            dragRef.current = null;
                            if (!drag) return;
                            if (!drag.moved) {
                                setSelection(null);
                                seekTo(timeAtPointer(event));
                            }
                        }}
                    />
                </>
            )}

            <div className="flex flex-wrap items-center gap-1">
                {toolbarConfig.ids.map((id) => {
                    const meta = toolMeta[id];
                    return (
                        <button
                            key={id}
                            type="button"
                            className={btnClass}
                            style={{ color: theme.node.text, ...(activeTool === id ? { background: theme.toolbar.activeBg } : {}) }}
                            disabled={Boolean(meta.disabledReason)}
                            title={meta.disabledReason || meta.label}
                            onClick={() => {
                                setToolError(null);
                                meta.run();
                            }}
                        >
                            {meta.icon}
                            {toolbarConfig.showLabels ? meta.label : null}
                        </button>
                    );
                })}
                <button type="button" className={btnClass} style={{ color: theme.node.muted }} title={t("canvas.audioTools.customizeToolbar")} onClick={() => setCustomizing((value) => !value)}>
                    <Settings2 className="size-3.5" />
                </button>
            </div>

            {customizing ? (
                <div className="space-y-1 rounded-lg p-2 text-xs" style={{ background: theme.toolbar.activeBg }}>
                    <div className="flex items-center justify-between">
                        <span style={{ color: theme.node.muted }}>{t("canvas.audioTools.customizeToolbar")}</span>
                        <button type="button" className={btnClass} style={{ color: theme.node.text }} onClick={() => persistToolbar(readAudioQuickToolsConfig(null))}>
                            <RotateCcw className="size-3.5" />
                            {t("canvas.audioTools.resetToolbar")}
                        </button>
                    </div>
                    {AUDIO_TOOL_IDS.map((id) => {
                        const visible = toolbarConfig.ids.includes(id);
                        return (
                            <div key={id} className="flex items-center gap-2">
                                <label className="flex min-w-0 flex-1 items-center gap-1.5" style={{ color: theme.node.text }}>
                                    <input type="checkbox" checked={visible} onChange={(event) => persistToolbar({ ...toolbarConfig, ids: setAudioQuickToolVisible(toolbarConfig.ids, id, event.target.checked) })} />
                                    <span className="truncate">{toolMeta[id].label}</span>
                                </label>
                                <button type="button" className={btnClass} disabled={!visible} title={t("canvas.audioTools.moveUp")} onClick={() => persistToolbar({ ...toolbarConfig, ids: moveAudioQuickToolId(toolbarConfig.ids, id, -1) })}>
                                    <ArrowUp className="size-3.5" />
                                </button>
                                <button type="button" className={btnClass} disabled={!visible} title={t("canvas.audioTools.moveDown")} onClick={() => persistToolbar({ ...toolbarConfig, ids: moveAudioQuickToolId(toolbarConfig.ids, id, 1) })}>
                                    <ArrowDown className="size-3.5" />
                                </button>
                            </div>
                        );
                    })}
                    <label className="flex items-center gap-1.5" style={{ color: theme.node.text }}>
                        <input type="checkbox" checked={toolbarConfig.showLabels} onChange={(event) => persistToolbar({ ...toolbarConfig, showLabels: event.target.checked })} />
                        {t("canvas.audioTools.showLabels")}
                    </label>
                </div>
            ) : null}

            {activeTool === "trim" ? (
                <div className="space-y-1.5 text-xs" style={{ color: theme.node.muted }}>
                    <div>{selection ? t("canvas.audioTools.selection", { start: formatAudioTime(selection.start), end: formatAudioTime(selection.end) }) : t("canvas.audioTools.trimHint")}</div>
                    <div className="flex gap-1">
                        <button type="button" className={btnClass} style={{ color: theme.node.text }} onClick={applyTrim}>
                            {t("canvas.audioTools.trimApply")}
                        </button>
                        {selection ? (
                            <button type="button" className={btnClass} style={{ color: theme.node.text }} onClick={() => setSelection(null)}>
                                {t("canvas.audioTools.clearSelection")}
                            </button>
                        ) : null}
                    </div>
                    <div>{t("canvas.audioTools.wavNote")}</div>
                </div>
            ) : null}

            {activeTool === "speed" ? (
                <div className="space-y-1.5 text-xs" style={{ color: theme.node.muted }}>
                    <div className="flex items-center gap-2">
                        <input type="range" min={0.5} max={2} step={0.05} value={speed} className="min-w-0 flex-1" onChange={(event) => setSpeed(Number(event.target.value))} />
                        <span className="tabular-nums" style={{ color: theme.node.text }}>
                            {speed.toFixed(2)}x
                        </span>
                        <button type="button" className={btnClass} style={{ color: theme.node.text }} onClick={applySpeed}>
                            {t("canvas.audioTools.speedApply")}
                        </button>
                    </div>
                    <div>{t("canvas.audioTools.speedPitchNote")}</div>
                    <div>{t("canvas.audioTools.wavNote")}</div>
                </div>
            ) : null}

            {activeTool === "gain" ? (
                <div className="space-y-1.5 text-xs" style={{ color: theme.node.muted }}>
                    <div className="flex items-center gap-2">
                        <input type="range" min={AUDIO_GAIN_MIN_DB} max={AUDIO_GAIN_MAX_DB} step={1} value={gainDb} className="min-w-0 flex-1" onChange={(event) => setGainDb(Number(event.target.value))} />
                        <span className="tabular-nums" style={{ color: theme.node.text }}>
                            {gainDb > 0 ? "+" : ""}
                            {gainDb}dB
                        </span>
                        <button type="button" className={btnClass} style={{ color: theme.node.text }} onClick={applyGain}>
                            {t("canvas.audioTools.gainApply")}
                        </button>
                    </div>
                    <div>{t("canvas.audioTools.gainNote")}</div>
                    <div>{t("canvas.audioTools.wavNote")}</div>
                </div>
            ) : null}

            {activeTool === "split" ? (
                <div className="space-y-1.5 text-xs" style={{ color: theme.node.muted }}>
                    <div className="flex flex-wrap gap-1">
                        {(["pause", "manual"] as const).map((mode) => (
                            <button key={mode} type="button" className={btnClass} style={{ color: theme.node.text, ...(splitMode === mode ? { background: theme.toolbar.activeBg } : {}) }} onClick={() => setSplitMode(mode)}>
                                {t(mode === "pause" ? "canvas.audioTools.splitByPause" : "canvas.audioTools.splitManual")}
                            </button>
                        ))}
                        <button type="button" className={btnClass} style={{ color: theme.node.text }} title={t("canvas.audioUnlock.splitSemanticTitle", { defaultValue: "先 ASR 转写拿时间戳，再用文本模型按语义分组（付费，弹窗内确认）" })} onClick={() => void openUnlock("asr")}>
                            {t("canvas.audioTools.splitSemantic")}
                        </button>
                    </div>
                    <div>{t("canvas.audioUnlock.splitSemanticHint", { defaultValue: "语义切分：先 ASR 转写拿时间戳，再用文本模型按语义重新分组；时间轴沿用 ASR 时间戳。" })}</div>
                    {splitMode === "pause" ? (
                        <>
                            <label className="flex items-center gap-2">
                                <span className="w-24 shrink-0">{t("canvas.audioTools.splitThreshold", { db: thresholdDb })}</span>
                                <input
                                    type="range"
                                    min={-60}
                                    max={-20}
                                    step={1}
                                    value={thresholdDb}
                                    className="min-w-0 flex-1"
                                    onChange={(event) => {
                                        setThresholdDb(Number(event.target.value));
                                        setSplitPreview(null);
                                    }}
                                />
                            </label>
                            <label className="flex items-center gap-2">
                                <span className="w-24 shrink-0">{t("canvas.audioTools.splitMinSilence")}</span>
                                <input
                                    type="number"
                                    min={100}
                                    max={5000}
                                    step={50}
                                    value={minSilenceMs}
                                    className={`${inputClass} w-20`}
                                    style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                                    onChange={(event) => {
                                        setMinSilenceMs(Number(event.target.value));
                                        setSplitPreview(null);
                                    }}
                                />
                                <span>ms</span>
                            </label>
                            <label className="flex items-center gap-2">
                                <span className="w-24 shrink-0">{t("canvas.audioTools.splitMinSegment")}</span>
                                <input
                                    type="number"
                                    min={100}
                                    max={5000}
                                    step={50}
                                    value={minSegmentMs}
                                    className={`${inputClass} w-20`}
                                    style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                                    onChange={(event) => {
                                        setMinSegmentMs(Number(event.target.value));
                                        setSplitPreview(null);
                                    }}
                                />
                                <span>ms</span>
                            </label>
                            <div className="flex items-center gap-1">
                                <button type="button" className={btnClass} style={{ color: theme.node.text }} onClick={previewSplit}>
                                    {t("canvas.audioTools.splitDetect")}
                                </button>
                                {splitPreview ? <span>{t("canvas.audioTools.splitPreviewCount", { count: splitPreview.length })}</span> : null}
                            </div>
                        </>
                    ) : (
                        <>
                            <div className="flex flex-wrap items-center gap-1">
                                <button type="button" className={btnClass} style={{ color: theme.node.text }} onClick={() => setSplitPoints((points) => [...points, Math.round(currentTime * 10) / 10].sort((a, b) => a - b))}>
                                    {t("canvas.audioTools.splitAddPoint", { time: formatAudioTime(currentTime) })}
                                </button>
                                {splitPoints.map((point) => (
                                    <button
                                        key={point}
                                        type="button"
                                        className={btnClass}
                                        style={{ color: theme.node.text }}
                                        title={t("canvas.audioTools.splitRemovePoint")}
                                        onClick={() => setSplitPoints((points) => points.filter((item) => item !== point))}
                                    >
                                        {formatAudioTime(point)} ×
                                    </button>
                                ))}
                            </div>
                            <div>{t("canvas.audioTools.splitManualHint")}</div>
                        </>
                    )}
                    <button type="button" className={btnClass} style={{ color: theme.node.text }} onClick={applySplit}>
                        {t("canvas.audioTools.splitApply")}
                    </button>
                    <div>{t("canvas.audioTools.wavNote")}</div>
                </div>
            ) : null}

            {activeTool === "saveVoice" ? (
                <div className="space-y-1.5 text-xs" style={{ color: theme.node.muted }}>
                    <div className="flex items-center gap-1">
                        <input value={voiceName} placeholder={node.title} className={`${inputClass} min-w-0 flex-1`} style={{ borderColor: theme.toolbar.border, color: theme.node.text }} onChange={(event) => setVoiceName(event.target.value)} />
                        <button type="button" className={btnClass} style={{ color: theme.node.text }} onClick={saveVoice}>
                            {t("canvas.audioTools.saveVoiceApply")}
                        </button>
                    </div>
                    <div>{t("canvas.audioUnlock.saveVoiceNote", { defaultValue: "存为音色只存参考样本；要真克隆发声，点「真克隆此样本」提交克隆（付费，弹窗内确认计费）。" })}</div>
                    <button type="button" className={btnClass} style={{ color: theme.node.text }} onClick={() => void openUnlock("clone")}>
                        {t("canvas.audioUnlock.cloneThisSample", { defaultValue: "真克隆此样本" })}
                    </button>
                </div>
            ) : null}

            <CanvasAudioUnlockDialog open={unlock !== null} initialTab={unlock?.tab ?? "clone"} initialFile={unlock?.file ?? null} initialFileName={node.title || "audio.wav"} library={library} onClose={() => setUnlock(null)} />
            {toolError ? (
                <div className="text-xs leading-5" style={{ color: theme.error.strong }}>
                    {toolError}
                </div>
            ) : null}
        </div>
    );
}
