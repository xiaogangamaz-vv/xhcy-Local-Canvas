import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, Pause, Play, Plus, Repeat, Sparkles, Trash2, Wand2 } from "lucide-react";

import {
    DIRECTOR_CAMERA_PRESETS,
    DIRECTOR_EASINGS,
    animatableProperties,
    applyAnimationAt,
    buildAiCameraMovePrompt,
    buildCameraPresetTracks,
    cameraTrajectoryPoints,
    mergeGeneratedTracks,
    parseAiCameraMoveResponse,
    readAnimatableValue,
    sampleTrack,
    upsertKeyframe,
    wrapAnimationTime,
    type AiCameraMoveProposal,
    type DirectorCameraPreset,
} from "@/lib/canvas/director3d/animation";
import { DIRECTOR_LIMITS, getActiveCamera, type DirectorAnimEasing, type DirectorAnimProperty, type DirectorSceneState, type DirectorVec3 } from "@/lib/canvas/director3d/scene";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

export type DirectorAnimationPanelProps = {
    scene: DirectorSceneState;
    /** 动画编辑唯一出口（时长/轨道/关键帧/预设/AI 确认后），宿主走既有历史/持久化。 */
    onSceneChange: (scene: DirectorSceneState) => void;
    /**
     * 播放头变化通知：集成方把 animatedScene 喂给视口预览（机位视角），
     * 不要把 animatedScene 持久化（它是采样结果，不是编辑状态）。
     * autoKey 为当前自动帧开关状态。
     */
    onPlayheadChange?: (timeSec: number, animatedScene: DirectorSceneState, autoKey: boolean) => void;
    /**
     * 自动帧接线：开关/播放头变化时通知集成方。集成方在编辑器里改机位
     * （position/target/fov）时，若 autoKey 为 true，应在同一次 onSceneChange 里
     * 对被改属性调用 upsertKeyframe(scene.animation, {targetKind:"camera",targetId,property}, timeSec, 新值)
     * 再落场景——这样播放头处改机位自动打帧，且只产生一条历史。
     */
    onAutoKeyStateChange?: (autoKey: boolean, timeSec: number) => void;
    /** 轨迹线开关：集成方把 points 交给视口 handle.setTrajectory（null 清除）。 */
    onTrajectoryChange?: (points: DirectorVec3[] | null) => void;
    /** 文本模型调用（宿主既有渠道 requestImageQuestion 同路）；未注入时 AI 运镜禁用并明示。 */
    callTextModel?: (prompt: string) => Promise<string>;
};

const actionClass = "flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-45 dark:hover:bg-white/10";
const inputClass = "h-7 rounded-lg border bg-transparent px-2 text-xs outline-none";

/**
 * 动画时间轴面板（第五批泳道 B）：时长/循环、轨道增删、关键帧打点/删帧/拖动改时、
 * 播放/scrub、曲线编辑（缓动+数值+SVG 预览）、自动帧开关、预设运镜、AI 运镜提案确认。
 * 播放预览与自动帧落轨经回调与集成方接线（见 props 注释），面板不直接碰视口。
 */
export function DirectorAnimationPanel({ scene, onSceneChange, onPlayheadChange, onAutoKeyStateChange, onTrajectoryChange, callTextModel }: DirectorAnimationPanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const animation = scene.animation;
    const [playhead, setPlayhead] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [autoKey, setAutoKey] = useState(false);
    const [showTrajectory, setShowTrajectory] = useState(false);
    const [selected, setSelected] = useState<{ trackId: string; keyframeId: string } | null>(null);
    const [newTarget, setNewTarget] = useState("");
    const [newProperty, setNewProperty] = useState<DirectorAnimProperty>("position");
    const [preset, setPreset] = useState<DirectorCameraPreset>("pushIn");
    const [presetAmount, setPresetAmount] = useState(0.4);
    const [aiInstruction, setAiInstruction] = useState("");
    const [aiProposal, setAiProposal] = useState<AiCameraMoveProposal | null>(null);
    const [aiBusy, setAiBusy] = useState(false);
    const [error, setError] = useState("");
    const sceneRef = useRef(scene);
    sceneRef.current = scene;
    const playheadRef = useRef(playhead);
    playheadRef.current = playhead;

    const activeCamera = getActiveCamera(scene);
    const targetOptions = useMemo(
        () => [
            ...scene.cameras.map((camera) => ({ value: `camera:${camera.id}`, label: `${t("canvas.director3d.anim.camera")} · ${camera.name}`, kind: "camera" as const, id: camera.id })),
            ...scene.objects.map((object) => ({ value: `object:${object.id}`, label: `${t("canvas.director3d.anim.object")} · ${object.name}`, kind: "object" as const, id: object.id })),
        ],
        [scene.cameras, scene.objects, t],
    );
    const selectedTarget = targetOptions.find((option) => option.value === newTarget) ?? targetOptions[0];
    const selectedTrack = animation.tracks.find((track) => track.id === selected?.trackId) ?? null;
    const selectedKeyframe = selectedTrack?.keyframes.find((frame) => frame.id === selected?.keyframeId) ?? null;

    const notifyPlayhead = (timeSec: number, autoKeyValue = autoKey) => {
        setPlayhead(timeSec);
        onPlayheadChange?.(timeSec, applyAnimationAt(sceneRef.current, timeSec), autoKeyValue);
        onAutoKeyStateChange?.(autoKeyValue, timeSec);
    };

    // 播放循环：rAF 推进播放头，循环模式折回、非循环到尾暂停。
    useEffect(() => {
        if (!playing) return;
        let raf = 0;
        let last = performance.now();
        const tick = (now: number) => {
            const delta = (now - last) / 1000;
            last = now;
            const current = sceneRef.current.animation;
            let next = playheadRef.current + delta;
            if (next >= current.durationSec) {
                if (current.loop) next = wrapAnimationTime(current, next);
                else {
                    next = current.durationSec;
                    setPlaying(false);
                }
            }
            notifyPlayhead(next);
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playing]);

    // 轨迹线随动画/开关变化刷新。
    useEffect(() => {
        if (!onTrajectoryChange) return;
        onTrajectoryChange(showTrajectory && activeCamera ? cameraTrajectoryPoints(scene, activeCamera.id) : null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showTrajectory, scene.animation, activeCamera?.id]);

    const patchAnimation = (next: DirectorSceneState["animation"]) => onSceneChange({ ...scene, animation: next });
    const runGuarded = (action: () => void) => {
        setError("");
        try {
            action();
        } catch (actionError) {
            setError(actionError instanceof Error ? actionError.message : String(actionError));
        }
    };

    const addTrack = () =>
        runGuarded(() => {
            if (!selectedTarget) throw new Error(t("canvas.director3d.anim.noTarget"));
            if (animation.tracks.length >= DIRECTOR_LIMITS.tracks) throw new Error(t("canvas.director3d.anim.trackLimit", { count: DIRECTOR_LIMITS.tracks }));
            if (animation.tracks.some((track) => track.targetKind === selectedTarget.kind && track.targetId === selectedTarget.id && track.property === newProperty)) {
                throw new Error(t("canvas.director3d.anim.trackExists"));
            }
            const value = readAnimatableValue(scene, selectedTarget.kind, selectedTarget.id, newProperty);
            if (value === null) throw new Error(t("canvas.director3d.anim.noTarget"));
            patchAnimation(upsertKeyframe(animation, { targetKind: selectedTarget.kind, targetId: selectedTarget.id, property: newProperty }, playhead, value));
        });

    const keyframeAtPlayhead = (trackId: string) =>
        runGuarded(() => {
            const track = animation.tracks.find((item) => item.id === trackId);
            if (!track) return;
            const value = readAnimatableValue(scene, track.targetKind, track.targetId, track.property);
            if (value === null) throw new Error(t("canvas.director3d.anim.noTarget"));
            patchAnimation(upsertKeyframe(animation, track, playhead, value));
        });

    const patchKeyframe = (patch: Partial<{ time: number; value: DirectorVec3 | number; easing: DirectorAnimEasing }>) => {
        if (!selectedTrack || !selectedKeyframe) return;
        const keyframes = selectedTrack.keyframes
            .map((frame) => (frame.id === selectedKeyframe.id ? { ...frame, ...patch, time: Math.min(animation.durationSec, Math.max(0, patch.time ?? frame.time)) } : frame))
            .sort((a, b) => a.time - b.time);
        patchAnimation({ ...animation, tracks: animation.tracks.map((track) => (track.id === selectedTrack.id ? { ...track, keyframes } : track)) });
    };

    const dragKeyframe = (event: React.PointerEvent, trackId: string, keyframeId: string) => {
        const strip = (event.currentTarget as HTMLElement).parentElement;
        if (!strip) return;
        event.preventDefault();
        setSelected({ trackId, keyframeId });
        const rect = strip.getBoundingClientRect();
        const move = (moveEvent: PointerEvent) => {
            const ratio = Math.min(1, Math.max(0, (moveEvent.clientX - rect.left) / rect.width));
            const time = Math.round(ratio * animation.durationSec * 100) / 100;
            const track = sceneRef.current.animation.tracks.find((item) => item.id === trackId);
            if (!track) return;
            const keyframes = track.keyframes.map((frame) => (frame.id === keyframeId ? { ...frame, time } : frame)).sort((a, b) => a.time - b.time);
            onSceneChange({ ...sceneRef.current, animation: { ...sceneRef.current.animation, tracks: sceneRef.current.animation.tracks.map((item) => (item.id === trackId ? { ...item, keyframes } : item)) } });
        };
        const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
    };

    const applyPreset = () =>
        runGuarded(() => {
            if (!activeCamera) throw new Error(t("canvas.director3d.anim.noCamera"));
            const tracks = buildCameraPresetTracks(scene, activeCamera.id, preset, { durationSec: animation.durationSec, amount: presetAmount });
            patchAnimation(mergeGeneratedTracks(animation, tracks, animation.durationSec));
        });

    const runAi = async () => {
        if (!callTextModel || !activeCamera || !aiInstruction.trim() || aiBusy) return;
        setAiBusy(true);
        setError("");
        setAiProposal(null);
        try {
            const answer = await callTextModel(buildAiCameraMovePrompt(scene, aiInstruction));
            setAiProposal(parseAiCameraMoveResponse(answer, activeCamera));
        } catch (aiError) {
            setError(aiError instanceof Error ? aiError.message : String(aiError));
        } finally {
            setAiBusy(false);
        }
    };

    // 曲线预览：采样选中轨道，vec 画三条分量线、标量画一条，归一化到 SVG 高度。
    const curvePaths = useMemo(() => {
        if (!selectedTrack || selectedTrack.keyframes.length === 0) return [];
        const samples = 48;
        const series: number[][] = [[], [], []];
        for (let i = 0; i <= samples; i++) {
            const value = sampleTrack(selectedTrack, (animation.durationSec * i) / samples);
            if (Array.isArray(value)) value.forEach((component, index) => series[index].push(component));
            else if (typeof value === "number") series[0].push(value);
        }
        const flat = series.flat();
        const min = Math.min(...flat);
        const max = Math.max(...flat);
        const span = max - min || 1;
        return series
            .filter((line) => line.length > 0)
            .map((line) => line.map((value, index) => `${(index / samples) * 100},${36 - ((value - min) / span) * 32}`).join(" "));
    }, [selectedTrack, animation.durationSec]);

    const targetName = (track: (typeof animation.tracks)[number]) =>
        track.targetKind === "camera" ? (scene.cameras.find((camera) => camera.id === track.targetId)?.name ?? track.targetId) : (scene.objects.find((object) => object.id === track.targetId)?.name ?? track.targetId);

    return (
        <div className="flex flex-col gap-2 text-xs" style={{ color: theme.node.text }}>
            <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" className={actionClass} onClick={() => setPlaying((value) => !value)} title={playing ? t("canvas.director3d.anim.pause") : t("canvas.director3d.anim.play")}>
                    {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                    {playing ? t("canvas.director3d.anim.pause") : t("canvas.director3d.anim.play")}
                </button>
                <input
                    type="range"
                    min={0}
                    max={animation.durationSec}
                    step={0.01}
                    value={playhead}
                    className="min-w-24 flex-1"
                    onChange={(event) => notifyPlayhead(Number(event.target.value))}
                    aria-label={t("canvas.director3d.anim.scrub")}
                />
                <span className="tabular-nums" style={{ color: theme.node.muted }}>
                    {playhead.toFixed(2)}s / {animation.durationSec.toFixed(1)}s
                </span>
                <label className="flex items-center gap-1">
                    {t("canvas.director3d.anim.duration")}
                    <input
                        type="number"
                        min={0.5}
                        max={DIRECTOR_LIMITS.maxDurationSec}
                        step={0.5}
                        value={animation.durationSec}
                        className={`${inputClass} w-16`}
                        style={{ borderColor: theme.node.stroke }}
                        onChange={(event) => patchAnimation({ ...animation, durationSec: Math.min(DIRECTOR_LIMITS.maxDurationSec, Math.max(0.5, Number(event.target.value) || 0.5)) })}
                    />
                </label>
                <button type="button" className={actionClass} style={animation.loop ? { background: theme.toolbar.activeBg } : undefined} onClick={() => patchAnimation({ ...animation, loop: !animation.loop })}>
                    <Repeat className="size-3.5" />
                    {t("canvas.director3d.anim.loop")}
                </button>
                <button
                    type="button"
                    className={actionClass}
                    style={autoKey ? { background: theme.toolbar.activeBg } : undefined}
                    title={t("canvas.director3d.anim.autoKeyHint")}
                    onClick={() => {
                        const next = !autoKey;
                        setAutoKey(next);
                        onAutoKeyStateChange?.(next, playhead);
                    }}
                >
                    <KeyRound className="size-3.5" />
                    {t("canvas.director3d.anim.autoKey")}
                </button>
                <button type="button" className={actionClass} style={showTrajectory ? { background: theme.toolbar.activeBg } : undefined} onClick={() => setShowTrajectory((value) => !value)}>
                    {t("canvas.director3d.anim.trajectory")}
                </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
                <select value={selectedTarget?.value ?? ""} className={inputClass} style={{ borderColor: theme.node.stroke }} onChange={(event) => setNewTarget(event.target.value)}>
                    {targetOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                            {option.label}
                        </option>
                    ))}
                </select>
                <select value={newProperty} className={inputClass} style={{ borderColor: theme.node.stroke }} onChange={(event) => setNewProperty(event.target.value as DirectorAnimProperty)}>
                    {(selectedTarget ? animatableProperties(selectedTarget.kind) : ["position"]).map((property) => (
                        <option key={property} value={property}>
                            {t(`canvas.director3d.anim.property.${property}`)}
                        </option>
                    ))}
                </select>
                <button type="button" className={actionClass} onClick={addTrack}>
                    <Plus className="size-3.5" />
                    {t("canvas.director3d.anim.addTrack")}
                </button>
            </div>

            {animation.tracks.length === 0 ? (
                <p style={{ color: theme.node.muted }}>{t("canvas.director3d.anim.noTracks")}</p>
            ) : (
                <div className="flex flex-col gap-1">
                    {animation.tracks.map((track) => (
                        <div key={track.id} className="flex items-center gap-1.5">
                            <span className="w-28 shrink-0 truncate" title={`${targetName(track)} · ${t(`canvas.director3d.anim.property.${track.property}`)}`}>
                                {targetName(track)} · {t(`canvas.director3d.anim.property.${track.property}`)}
                            </span>
                            <div className="relative h-6 min-w-0 flex-1 rounded" style={{ background: theme.node.fill }}>
                                <div className="absolute inset-y-0 w-px" style={{ left: `${(playhead / animation.durationSec) * 100}%`, background: theme.error.strong }} />
                                {track.keyframes.map((frame) => (
                                    <button
                                        key={frame.id}
                                        type="button"
                                        title={`${frame.time.toFixed(2)}s · ${t(`canvas.director3d.anim.easing.${frame.easing}`)}`}
                                        className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px]"
                                        style={{
                                            left: `${(frame.time / animation.durationSec) * 100}%`,
                                            background: selected?.keyframeId === frame.id ? theme.error.strong : theme.node.text,
                                            cursor: "ew-resize",
                                        }}
                                        onPointerDown={(event) => dragKeyframe(event, track.id, frame.id)}
                                        onClick={() => setSelected({ trackId: track.id, keyframeId: frame.id })}
                                    />
                                ))}
                            </div>
                            <button type="button" className={actionClass} title={t("canvas.director3d.anim.keyAtPlayhead")} onClick={() => keyframeAtPlayhead(track.id)}>
                                <KeyRound className="size-3.5" />
                            </button>
                            <button
                                type="button"
                                className={actionClass}
                                title={t("canvas.director3d.anim.deleteTrack")}
                                onClick={() => patchAnimation({ ...animation, tracks: animation.tracks.filter((item) => item.id !== track.id) })}
                            >
                                <Trash2 className="size-3.5" />
                            </button>
                        </div>
                    ))}
                </div>
            )}

            {selectedTrack && selectedKeyframe ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border px-2 py-1.5" style={{ borderColor: theme.node.stroke }}>
                    <label className="flex items-center gap-1">
                        {t("canvas.director3d.anim.keyTime")}
                        <input
                            type="number"
                            min={0}
                            max={animation.durationSec}
                            step={0.05}
                            value={selectedKeyframe.time}
                            className={`${inputClass} w-16`}
                            style={{ borderColor: theme.node.stroke }}
                            onChange={(event) => patchKeyframe({ time: Number(event.target.value) || 0 })}
                        />
                    </label>
                    <label className="flex items-center gap-1">
                        {t("canvas.director3d.anim.easingLabel")}
                        <select value={selectedKeyframe.easing} className={inputClass} style={{ borderColor: theme.node.stroke }} onChange={(event) => patchKeyframe({ easing: event.target.value as DirectorAnimEasing })}>
                            {DIRECTOR_EASINGS.map((easing) => (
                                <option key={easing} value={easing}>
                                    {t(`canvas.director3d.anim.easing.${easing}`)}
                                </option>
                            ))}
                        </select>
                    </label>
                    {Array.isArray(selectedKeyframe.value) ? (
                        (["X", "Y", "Z"] as const).map((axis, index) => (
                            <label key={axis} className="flex items-center gap-1">
                                {axis}
                                <input
                                    type="number"
                                    step={0.1}
                                    value={(selectedKeyframe.value as DirectorVec3)[index]}
                                    className={`${inputClass} w-16`}
                                    style={{ borderColor: theme.node.stroke }}
                                    onChange={(event) => {
                                        const next = [...(selectedKeyframe.value as DirectorVec3)] as DirectorVec3;
                                        next[index] = Number(event.target.value) || 0;
                                        patchKeyframe({ value: next });
                                    }}
                                />
                            </label>
                        ))
                    ) : (
                        <label className="flex items-center gap-1">
                            {t("canvas.director3d.anim.keyValue")}
                            <input
                                type="number"
                                step={selectedTrack.property === "fov" ? 1 : 0.05}
                                value={selectedKeyframe.value}
                                className={`${inputClass} w-16`}
                                style={{ borderColor: theme.node.stroke }}
                                onChange={(event) => patchKeyframe({ value: Number(event.target.value) || 0 })}
                            />
                        </label>
                    )}
                    <button
                        type="button"
                        className={actionClass}
                        onClick={() => {
                            patchAnimation({ ...animation, tracks: animation.tracks.map((track) => (track.id === selectedTrack.id ? { ...track, keyframes: track.keyframes.filter((frame) => frame.id !== selectedKeyframe.id) } : track)) });
                            setSelected(null);
                        }}
                    >
                        <Trash2 className="size-3.5" />
                        {t("canvas.director3d.anim.deleteKey")}
                    </button>
                    <svg viewBox="0 0 100 40" className="h-10 w-32 shrink-0" aria-label={t("canvas.director3d.anim.curvePreview")}>
                        {curvePaths.map((points, index) => (
                            <polyline key={index} points={points} fill="none" stroke={["#0891b2", "#eab308", "#f472b6"][index]} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
                        ))}
                        <line x1={(playhead / animation.durationSec) * 100} y1={0} x2={(playhead / animation.durationSec) * 100} y2={40} stroke={theme.error.strong} strokeWidth={0.8} />
                    </svg>
                </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-1.5">
                <select value={preset} className={inputClass} style={{ borderColor: theme.node.stroke }} onChange={(event) => setPreset(event.target.value as DirectorCameraPreset)}>
                    {DIRECTOR_CAMERA_PRESETS.map((item) => (
                        <option key={item} value={item}>
                            {t(`canvas.director3d.anim.preset.${item}`)}
                        </option>
                    ))}
                </select>
                <label className="flex items-center gap-1">
                    {t("canvas.director3d.anim.presetAmount")}
                    <input type="number" step={0.05} value={presetAmount} className={`${inputClass} w-16`} style={{ borderColor: theme.node.stroke }} onChange={(event) => setPresetAmount(Number(event.target.value) || 0)} />
                </label>
                <button type="button" className={actionClass} disabled={!activeCamera} onClick={applyPreset}>
                    <Wand2 className="size-3.5" />
                    {t("canvas.director3d.anim.applyPreset")}
                </button>
                <span style={{ color: theme.node.muted }}>{t("canvas.director3d.anim.presetHint")}</span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
                <input
                    value={aiInstruction}
                    placeholder={t("canvas.director3d.anim.aiPlaceholder")}
                    className={`${inputClass} min-w-40 flex-1`}
                    style={{ borderColor: theme.node.stroke }}
                    onChange={(event) => setAiInstruction(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") void runAi();
                    }}
                />
                <button type="button" className={actionClass} disabled={!callTextModel || !activeCamera || aiBusy || !aiInstruction.trim()} onClick={() => void runAi()}>
                    <Sparkles className="size-3.5" />
                    {aiBusy ? t("canvas.director3d.anim.aiBusy") : t("canvas.director3d.anim.aiGenerate")}
                </button>
                {!callTextModel ? <span style={{ color: theme.node.muted }}>{t("canvas.director3d.anim.aiNoChannel")}</span> : null}
            </div>
            {aiProposal ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border px-2 py-1.5" style={{ borderColor: theme.node.stroke }}>
                    <span className="min-w-0 flex-1">
                        {t("canvas.director3d.anim.aiProposal", { count: aiProposal.tracks.length, duration: aiProposal.durationSec })}
                        {aiProposal.summary ? ` · ${aiProposal.summary}` : ""}
                    </span>
                    <button
                        type="button"
                        className={actionClass}
                        onClick={() =>
                            runGuarded(() => {
                                patchAnimation(mergeGeneratedTracks(animation, aiProposal.tracks, aiProposal.durationSec));
                                setAiProposal(null);
                            })
                        }
                    >
                        {t("canvas.director3d.anim.aiApply")}
                    </button>
                    <button type="button" className={actionClass} onClick={() => setAiProposal(null)}>
                        {t("canvas.director3d.anim.aiDiscard")}
                    </button>
                </div>
            ) : null}
            {error ? (
                <p className="whitespace-pre-wrap" style={{ color: theme.error.text }}>
                    {error}
                </p>
            ) : null}
        </div>
    );
}
