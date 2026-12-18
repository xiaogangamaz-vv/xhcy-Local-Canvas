import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Circle, Compass, Square } from "lucide-react";

import { createAnimTrack, createKeyframe, mergeGeneratedTracks } from "@/lib/canvas/director3d/animation";
import { DIRECTOR_LIMITS, getActiveCamera, type DirectorSceneState, type DirectorVec3 } from "@/lib/canvas/director3d/scene";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

export type DirectorVirtualCameraPanelProps = {
    scene: DirectorSceneState;
    /** 录制轨迹确认导入为动画轨道时回写场景（集成方走既有历史/持久化）。 */
    onSceneChange: (scene: DirectorSceneState) => void;
    /** 虚拟机位实时预览：集成方把 position/target 喂视口机位预览（不落场景）。 */
    onPreviewCamera?: (position: DirectorVec3, target: DirectorVec3) => void;
};

type RecordedSample = { time: number; position: DirectorVec3; target: DirectorVec3 };

const actionClass = "flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-45 dark:hover:bg-white/10";
const SAMPLE_INTERVAL_MS = 100;

/**
 * 手机虚拟相机面板（第五批泳道 B）：本机陀螺仪（DeviceOrientationEvent）+ 屏幕
 * 摇杆驱动当前机位，录制位置/朝向轨迹并导入为动画轨道。
 *
 * 跨设备扫码配对评估结论（收尾批泳道 F）：当前部署形态不允许，故不做入口——
 * ① canvas-agent 服务只绑 127.0.0.1（server/http.ts listen 回环地址），手机
 * 根本连不到；改绑局域网等于把带全量工具权限（含付费生成）的 token 通道
 * 暴露给同 Wi-Fi 所有设备，二维码里放 token 即长期凭证外泄面，安全模型不允许。
 * ② 手机陀螺仪在 iOS 上要求安全上下文（HTTPS），局域网 http://192.168.x
 * 不是安全上下文，DeviceOrientationEvent.requestPermission 不可用；自签
 * 证书又要用户手动信任。③ web 是静态部署、无信令服务器，WebRTC 配对需
 * 新增信令+STUN 服务与配对码生命周期管理，超出本地形态。
 * 替代路径保留：手机浏览器打开已部署的 HTTPS 画布用本机陀螺仪（同设备），
 * 或桌面摇杆手动运镜录制；面板 crossDeviceNote 明示，不冒充已连接。
 */
export function DirectorVirtualCameraPanel({ scene, onSceneChange, onPreviewCamera }: DirectorVirtualCameraPanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const camera = getActiveCamera(scene);
    const [gyroState, setGyroState] = useState<"idle" | "on" | "unsupported" | "denied">("idle");
    const [recording, setRecording] = useState(false);
    const [samples, setSamples] = useState<RecordedSample[]>([]);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    // 虚拟机位状态：位置（摇杆移动）+ 偏航/俯仰（陀螺仪或摇杆外圈拖动）。
    const stateRef = useRef<{ position: DirectorVec3; yaw: number; pitch: number; calibrated: { alpha: number; beta: number } | null }>({
        position: camera ? [...camera.position] : [4, 2.5, 6],
        yaw: 0,
        pitch: 0,
        calibrated: null,
    });
    const recordingRef = useRef<{ startedAt: number; samples: RecordedSample[] } | null>(null);
    const sceneRef = useRef(scene);
    sceneRef.current = scene;

    const currentView = (): { position: DirectorVec3; target: DirectorVec3 } => {
        const { position, yaw, pitch } = stateRef.current;
        const forward: DirectorVec3 = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
        return { position: [...position], target: [position[0] + forward[0] * 5, position[1] + forward[1] * 5, position[2] + forward[2] * 5] };
    };

    const emitPreview = () => {
        const view = currentView();
        onPreviewCamera?.(view.position, view.target);
    };

    // 录制采样定时器。
    useEffect(() => {
        if (!recording) return;
        const timer = setInterval(() => {
            const session = recordingRef.current;
            if (!session) return;
            const view = currentView();
            session.samples.push({ time: (performance.now() - session.startedAt) / 1000, position: view.position, target: view.target });
            setSamples([...session.samples]);
        }, SAMPLE_INTERVAL_MS);
        return () => clearInterval(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [recording]);

    const enableGyro = async () => {
        setError("");
        if (typeof DeviceOrientationEvent === "undefined") {
            setGyroState("unsupported");
            return;
        }
        const requestPermission = (DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> }).requestPermission;
        if (typeof requestPermission === "function") {
            try {
                const result = await requestPermission();
                if (result !== "granted") {
                    setGyroState("denied");
                    return;
                }
            } catch (permissionError) {
                setGyroState("denied");
                setError(permissionError instanceof Error ? permissionError.message : String(permissionError));
                return;
            }
        }
        stateRef.current.calibrated = null;
        setGyroState("on");
    };

    useEffect(() => {
        if (gyroState !== "on") return;
        const onOrientation = (event: DeviceOrientationEvent) => {
            if (event.alpha === null || event.beta === null) return;
            const state = stateRef.current;
            if (!state.calibrated) state.calibrated = { alpha: event.alpha, beta: event.beta };
            // 相对校准姿态的偏航/俯仰（度→弧度），俯仰钳 ±80° 防翻转。
            let yawDeg = state.calibrated.alpha - event.alpha;
            if (yawDeg > 180) yawDeg -= 360;
            if (yawDeg < -180) yawDeg += 360;
            state.yaw = (yawDeg * Math.PI) / 180;
            state.pitch = Math.max(-1.4, Math.min(1.4, (((event.beta - state.calibrated.beta) * Math.PI) / 180) * -1));
            emitPreview();
        };
        window.addEventListener("deviceorientation", onOrientation);
        return () => window.removeEventListener("deviceorientation", onOrientation);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [gyroState]);

    /** 摇杆：拖动偏移映射为相机平面移动速度（按住持续移动，松手停）。 */
    const joystickRef = useRef<{ pointerId: number; centerX: number; centerY: number; dx: number; dy: number } | null>(null);
    useEffect(() => {
        const timer = setInterval(() => {
            const stick = joystickRef.current;
            if (!stick || (Math.abs(stick.dx) < 0.05 && Math.abs(stick.dy) < 0.05)) return;
            const state = stateRef.current;
            const speed = 2.5 * (SAMPLE_INTERVAL_MS / 1000);
            const forward: DirectorVec3 = [Math.sin(state.yaw), 0, -Math.cos(state.yaw)];
            const right: DirectorVec3 = [Math.cos(state.yaw), 0, Math.sin(state.yaw)];
            state.position = [
                state.position[0] + (forward[0] * -stick.dy + right[0] * stick.dx) * speed,
                Math.max(0.2, state.position[1]),
                state.position[2] + (forward[2] * -stick.dy + right[2] * stick.dx) * speed,
            ];
            emitPreview();
        }, SAMPLE_INTERVAL_MS);
        return () => clearInterval(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const resetToCamera = () => {
        const active = getActiveCamera(sceneRef.current);
        if (!active) return;
        stateRef.current.position = [...active.position];
        stateRef.current.calibrated = null;
        emitPreview();
    };

    const toggleRecording = () => {
        if (recording) {
            setRecording(false);
            return;
        }
        recordingRef.current = { startedAt: performance.now(), samples: [] };
        setSamples([]);
        setNotice("");
        setRecording(true);
    };

    const importRecording = () => {
        setError("");
        try {
            const active = getActiveCamera(scene);
            if (!active) throw new Error(t("canvas.director3d.virtualCam.noCamera"));
            if (samples.length < 2) throw new Error(t("canvas.director3d.virtualCam.tooFewSamples"));
            const duration = Math.min(DIRECTOR_LIMITS.maxDurationSec, Math.max(0.5, samples[samples.length - 1].time));
            // 降采样到单轨上限内，首尾必留。
            const stride = Math.max(1, Math.ceil(samples.length / DIRECTOR_LIMITS.keyframesPerTrack));
            const picked = samples.filter((_, index) => index % stride === 0 || index === samples.length - 1);
            const positionTrack = createAnimTrack("camera", active.id, "position", picked.map((sample) => createKeyframe(Math.min(duration, sample.time), sample.position, "linear")));
            const targetTrack = createAnimTrack("camera", active.id, "target", picked.map((sample) => createKeyframe(Math.min(duration, sample.time), sample.target, "linear")));
            onSceneChange({ ...scene, animation: mergeGeneratedTracks(scene.animation, [positionTrack, targetTrack], duration) });
            setNotice(t("canvas.director3d.virtualCam.imported", { count: picked.length, duration: duration.toFixed(1) }));
            setSamples([]);
            recordingRef.current = null;
        } catch (importError) {
            setError(importError instanceof Error ? importError.message : String(importError));
        }
    };

    return (
        <div className="flex flex-col gap-2 text-xs" style={{ color: theme.node.text }}>
            <p style={{ color: theme.node.muted }}>{t("canvas.director3d.virtualCam.crossDeviceNote")}</p>
            <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" className={actionClass} disabled={gyroState === "on" || !camera} onClick={() => void enableGyro()}>
                    <Compass className="size-3.5" />
                    {gyroState === "on" ? t("canvas.director3d.virtualCam.gyroOn") : t("canvas.director3d.virtualCam.enableGyro")}
                </button>
                <button type="button" className={actionClass} disabled={!camera} onClick={resetToCamera}>
                    {t("canvas.director3d.virtualCam.resetView")}
                </button>
                <label className="flex items-center gap-1">
                    {t("canvas.director3d.virtualCam.height")}
                    <input
                        type="range"
                        min={0.2}
                        max={10}
                        step={0.1}
                        defaultValue={stateRef.current.position[1]}
                        onChange={(event) => {
                            stateRef.current.position[1] = Number(event.target.value);
                            emitPreview();
                        }}
                    />
                </label>
            </div>
            {gyroState === "unsupported" ? <p style={{ color: theme.error.text }}>{t("canvas.director3d.virtualCam.gyroUnsupported")}</p> : null}
            {gyroState === "denied" ? <p style={{ color: theme.error.text }}>{t("canvas.director3d.virtualCam.gyroDenied")}</p> : null}
            <div className="flex items-center gap-3">
                <div
                    className="relative size-28 shrink-0 touch-none rounded-full border"
                    style={{ borderColor: theme.node.stroke, background: theme.node.fill }}
                    aria-label={t("canvas.director3d.virtualCam.joystick")}
                    onPointerDown={(event) => {
                        const rect = event.currentTarget.getBoundingClientRect();
                        joystickRef.current = { pointerId: event.pointerId, centerX: rect.left + rect.width / 2, centerY: rect.top + rect.height / 2, dx: 0, dy: 0 };
                        event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                        const stick = joystickRef.current;
                        if (!stick || stick.pointerId !== event.pointerId) return;
                        stick.dx = Math.max(-1, Math.min(1, (event.clientX - stick.centerX) / 48));
                        stick.dy = Math.max(-1, Math.min(1, (event.clientY - stick.centerY) / 48));
                    }}
                    onPointerUp={() => (joystickRef.current = null)}
                    onPointerCancel={() => (joystickRef.current = null)}
                >
                    <div className="absolute left-1/2 top-1/2 size-8 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ background: theme.node.muted }} />
                </div>
                <div className="flex flex-col gap-1.5">
                    <button type="button" className={actionClass} disabled={!camera} onClick={toggleRecording}>
                        {recording ? <Square className="size-3.5" /> : <Circle className="size-3.5" style={{ color: theme.error.strong }} />}
                        {recording ? t("canvas.director3d.virtualCam.stopRecord") : t("canvas.director3d.virtualCam.startRecord")}
                    </button>
                    <span style={{ color: theme.node.muted }}>
                        {samples.length > 0 ? t("canvas.director3d.virtualCam.recorded", { count: samples.length, duration: samples[samples.length - 1].time.toFixed(1) }) : t("canvas.director3d.virtualCam.recordHint")}
                    </span>
                    <button type="button" className={actionClass} disabled={recording || samples.length < 2} onClick={importRecording}>
                        {t("canvas.director3d.virtualCam.importTrack")}
                    </button>
                </div>
            </div>
            {notice ? <p style={{ color: theme.node.muted }}>{notice}</p> : null}
            {error ? (
                <p className="whitespace-pre-wrap" style={{ color: theme.error.text }}>
                    {error}
                </p>
            ) : null}
        </div>
    );
}
