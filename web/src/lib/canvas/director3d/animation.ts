import { nanoid } from "nanoid";

import {
    DIRECTOR_LIMITS,
    getActiveCamera,
    type DirectorAnimEasing,
    type DirectorAnimProperty,
    type DirectorAnimTrack,
    type DirectorAnimation,
    type DirectorCameraShot,
    type DirectorKeyframe,
    type DirectorSceneState,
    type DirectorVec3,
} from "./scene";

// 导演台动画引擎（第五批泳道 B）：轨道采样（关键帧插值 + 5 种缓动）、把某时刻动画
// 应用到场景得到新场景、预设运镜生成轨道、轨迹点列、AI 运镜 prompt + 严格解析。
// 纯逻辑层，不依赖 three/DOM；AI 调用经注入的 callTextModel 走宿主既有文本渠道
// （与 sequence-ai-edit 同模式），本模块只产出提案，确认落轨由面板/用户决定。

export const DIRECTOR_EASINGS: DirectorAnimEasing[] = ["linear", "easeIn", "easeOut", "easeInOut", "step"];

/** 缓动函数：入参为段内进度 0–1。step 为阶跃（段内保持前帧值，段末跳变）。 */
export function applyEasing(easing: DirectorAnimEasing, t: number): number {
    const x = Math.min(1, Math.max(0, t));
    switch (easing) {
        case "linear":
            return x;
        case "easeIn":
            return x * x;
        case "easeOut":
            return 1 - (1 - x) * (1 - x);
        case "easeInOut":
            return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
        case "step":
            return x >= 1 ? 1 : 0;
    }
}

const isVec = (value: DirectorVec3 | number): value is DirectorVec3 => Array.isArray(value);

function lerpValue(a: DirectorVec3 | number, b: DirectorVec3 | number, t: number): DirectorVec3 | number {
    if (isVec(a) && isVec(b)) return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    const av = typeof a === "number" ? a : 0;
    const bv = typeof b === "number" ? b : 0;
    return av + (bv - av) * t;
}

/**
 * 采样一条轨道在 time 秒的值。关键帧按 time 升序（不假设入参已排序）；
 * 首帧前取首帧值、末帧后取末帧值；段内按「前一帧的 easing」插值
 * （缓动描述离开该帧的节奏，与主流 DCC 一致）。空轨道返回 null。
 */
export function sampleTrack(track: DirectorAnimTrack, time: number): DirectorVec3 | number | null {
    const frames = [...track.keyframes].sort((a, b) => a.time - b.time);
    if (frames.length === 0) return null;
    if (time <= frames[0].time) return isVec(frames[0].value) ? [...frames[0].value] : frames[0].value;
    const last = frames[frames.length - 1];
    if (time >= last.time) return isVec(last.value) ? [...last.value] : last.value;
    for (let i = 0; i < frames.length - 1; i++) {
        const a = frames[i];
        const b = frames[i + 1];
        if (time >= a.time && time <= b.time) {
            const span = b.time - a.time;
            const progress = span <= 0 ? 1 : (time - a.time) / span;
            return lerpValue(a.value, b.value, applyEasing(a.easing, progress));
        }
    }
    return isVec(last.value) ? [...last.value] : last.value;
}

/** 循环模式下把任意时刻折回 [0, durationSec]；非循环钳制。durationSec<=0 返回 0。 */
export function wrapAnimationTime(animation: DirectorAnimation, time: number): number {
    const duration = animation.durationSec;
    if (!(duration > 0)) return 0;
    if (!animation.loop) return Math.min(duration, Math.max(0, time));
    const wrapped = time % duration;
    return wrapped < 0 ? wrapped + duration : wrapped;
}

/**
 * 把动画在 time 秒的状态应用到场景，返回新场景（不改入参）。
 * 只覆盖有轨道的属性；轨道目标已不存在时跳过该轨（不抛错，消毒层也会清掉）。
 * 机位 position/target/fov、物体 position/rotationY 生效；其余组合忽略。
 */
export function applyAnimationAt(scene: DirectorSceneState, time: number): DirectorSceneState {
    const at = wrapAnimationTime(scene.animation, time);
    if (scene.animation.tracks.length === 0) return scene;
    let cameras = scene.cameras;
    let objects = scene.objects;
    for (const track of scene.animation.tracks) {
        const value = sampleTrack(track, at);
        if (value === null) continue;
        if (track.targetKind === "camera") {
            if (!cameras.some((camera) => camera.id === track.targetId)) continue;
            cameras = cameras.map((camera) => {
                if (camera.id !== track.targetId) return camera;
                if (track.property === "position" && isVec(value)) return { ...camera, position: value };
                if (track.property === "target" && isVec(value)) return { ...camera, target: value };
                if (track.property === "fov" && typeof value === "number") return { ...camera, fov: Math.min(120, Math.max(10, value)) };
                return camera;
            });
        } else {
            if (!objects.some((object) => object.id === track.targetId)) continue;
            objects = objects.map((object) => {
                if (object.id !== track.targetId) return object;
                if (track.property === "position" && isVec(value)) return { ...object, position: value };
                if (track.property === "rotationY" && typeof value === "number") return { ...object, rotationY: value };
                return object;
            });
        }
    }
    return { ...scene, cameras, objects };
}

/** 读某目标某属性的当前值（打帧用）；目标不存在返回 null。 */
export function readAnimatableValue(scene: DirectorSceneState, targetKind: "camera" | "object", targetId: string, property: DirectorAnimProperty): DirectorVec3 | number | null {
    if (targetKind === "camera") {
        const camera = scene.cameras.find((item) => item.id === targetId);
        if (!camera) return null;
        if (property === "position") return [...camera.position];
        if (property === "target") return [...camera.target];
        if (property === "fov") return camera.fov;
        return null;
    }
    const object = scene.objects.find((item) => item.id === targetId);
    if (!object) return null;
    if (property === "position") return [...object.position];
    if (property === "rotationY") return object.rotationY;
    return null;
}

/** 某目标可动画的属性清单（面板增轨下拉用）。 */
export function animatableProperties(targetKind: "camera" | "object"): DirectorAnimProperty[] {
    return targetKind === "camera" ? ["position", "target", "fov"] : ["position", "rotationY"];
}

export function createAnimTrack(targetKind: "camera" | "object", targetId: string, property: DirectorAnimProperty, keyframes: DirectorKeyframe[] = []): DirectorAnimTrack {
    return { id: nanoid(), targetKind, targetId, property, keyframes: [...keyframes].sort((a, b) => a.time - b.time) };
}

export function createKeyframe(time: number, value: DirectorVec3 | number, easing: DirectorAnimEasing = "easeInOut"): DirectorKeyframe {
    return { id: nanoid(), time, value: isVec(value) ? [...value] : value, easing };
}

/**
 * 在轨道 time 处打帧（纯函数，返回新 animation）：同轨已有 |Δt|<0.01s 的帧则
 * 覆盖其值（保留 id 与 easing），否则插入新帧；超单轨上限抛错显形不静默丢。
 * 轨道不存在时按 target/property 新建轨道（自动帧与打点共用此入口）。
 */
export function upsertKeyframe(
    animation: DirectorAnimation,
    target: { targetKind: "camera" | "object"; targetId: string; property: DirectorAnimProperty },
    time: number,
    value: DirectorVec3 | number,
    easing: DirectorAnimEasing = "easeInOut",
): DirectorAnimation {
    const at = Math.min(animation.durationSec, Math.max(0, time));
    const index = animation.tracks.findIndex((track) => track.targetKind === target.targetKind && track.targetId === target.targetId && track.property === target.property);
    if (index < 0) {
        if (animation.tracks.length >= DIRECTOR_LIMITS.tracks) throw new Error(`轨道数已达上限 ${DIRECTOR_LIMITS.tracks}，无法新增轨道`);
        return { ...animation, tracks: [...animation.tracks, createAnimTrack(target.targetKind, target.targetId, target.property, [createKeyframe(at, value, easing)])] };
    }
    const track = animation.tracks[index];
    const existing = track.keyframes.find((frame) => Math.abs(frame.time - at) < 0.01);
    let keyframes: DirectorKeyframe[];
    if (existing) {
        keyframes = track.keyframes.map((frame) => (frame.id === existing.id ? { ...frame, time: at, value: isVec(value) ? [...value] : value } : frame));
    } else {
        if (track.keyframes.length >= DIRECTOR_LIMITS.keyframesPerTrack) throw new Error(`单轨关键帧已达上限 ${DIRECTOR_LIMITS.keyframesPerTrack}，无法继续打帧`);
        keyframes = [...track.keyframes, createKeyframe(at, value, easing)];
    }
    keyframes.sort((a, b) => a.time - b.time);
    return { ...animation, tracks: animation.tracks.map((item, i) => (i === index ? { ...item, keyframes } : item)) };
}

/** 机位在整段动画中的轨迹点列（供视口画轨迹线）；无 position 轨道返回单点或空。 */
export function cameraTrajectoryPoints(scene: DirectorSceneState, cameraId: string, samples = 60): DirectorVec3[] {
    const camera = scene.cameras.find((item) => item.id === cameraId);
    if (!camera) return [];
    const track = scene.animation.tracks.find((item) => item.targetKind === "camera" && item.targetId === cameraId && item.property === "position");
    if (!track || track.keyframes.length === 0) return [[...camera.position]];
    const count = Math.max(2, Math.min(240, Math.round(samples)));
    const points: DirectorVec3[] = [];
    for (let i = 0; i < count; i++) {
        const time = (scene.animation.durationSec * i) / (count - 1);
        const value = sampleTrack(track, time);
        if (value && isVec(value)) points.push(value);
    }
    return points;
}

// ---- 预设运镜 ----

export type DirectorCameraPreset = "pushIn" | "pullOut" | "pan" | "truck" | "follow" | "orbit" | "crane" | "handheld";
export const DIRECTOR_CAMERA_PRESETS: DirectorCameraPreset[] = ["pushIn", "pullOut", "pan", "truck", "follow", "orbit", "crane", "handheld"];

export type CameraPresetOptions = {
    /** 运镜时长（秒），缺省取 animation.durationSec，钳 0.5–120。 */
    durationSec?: number;
    /** 幅度（米或比例，语义随预设）：推/拉为移动距离占比、摇为目标横移米数、移/升降为米、环绕为角度比例、手持为抖动米数。缺省 0.4。 */
    amount?: number;
    easing?: DirectorAnimEasing;
    /** follow 预设的跟随目标物体 id；缺省取场景第一个物体。 */
    followObjectId?: string;
    /** handheld 抖动种子（同种子同轨迹，可复现），缺省 1。 */
    seed?: number;
};

const sub = (a: DirectorVec3, b: DirectorVec3): DirectorVec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: DirectorVec3, b: DirectorVec3): DirectorVec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scaleVec = (a: DirectorVec3, s: number): DirectorVec3 => [a[0] * s, a[1] * s, a[2] * s];
const length = (a: DirectorVec3) => Math.hypot(a[0], a[1], a[2]);
const normalize = (a: DirectorVec3): DirectorVec3 => {
    const len = length(a) || 1;
    return [a[0] / len, a[1] / len, a[2] / len];
};
/** 水平右向（视线 × 上 的反向取右手系右方）。 */
const rightOf = (forward: DirectorVec3): DirectorVec3 => normalize([forward[2], 0, -forward[0]]);

/** 确定性伪随机（mulberry32），手持抖动同种子可复现、单测可断言。 */
function seededRandom(seed: number): () => number {
    let state = seed >>> 0 || 1;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * 预设运镜生成轨道（纯函数，只生成不落场景；面板确认后并入 animation）。
 * 以机位当前 position/target 为起点。返回的轨道应替换同目标同属性旧轨
 * （mergePresetTracks 处理）。机位不存在抛错显形。
 */
export function buildCameraPresetTracks(scene: DirectorSceneState, cameraId: string, preset: DirectorCameraPreset, options: CameraPresetOptions = {}): DirectorAnimTrack[] {
    const camera = scene.cameras.find((item) => item.id === cameraId);
    if (!camera) throw new Error("预设运镜失败：机位不存在");
    const duration = Math.min(DIRECTOR_LIMITS.maxDurationSec, Math.max(0.5, options.durationSec ?? scene.animation.durationSec));
    const amount = options.amount ?? 0.4;
    const easing = options.easing ?? "easeInOut";
    const start = camera.position;
    const target = camera.target;
    const forward = normalize(sub(target, start));
    const right = rightOf(forward);
    const distance = length(sub(target, start));
    const twoFrames = (from: DirectorVec3, to: DirectorVec3): DirectorKeyframe[] => [createKeyframe(0, from, easing), createKeyframe(duration, to, easing)];
    const positionTrack = (frames: DirectorKeyframe[]) => createAnimTrack("camera", cameraId, "position", frames);
    const targetTrack = (frames: DirectorKeyframe[]) => createAnimTrack("camera", cameraId, "target", frames);

    switch (preset) {
        case "pushIn": {
            // 沿视线推进 amount 比例距离（钳 5%–90%，不穿过目标）。
            const ratio = Math.min(0.9, Math.max(0.05, amount));
            return [positionTrack(twoFrames(start, add(start, scaleVec(forward, distance * ratio))))];
        }
        case "pullOut": {
            const ratio = Math.min(2, Math.max(0.05, amount));
            return [positionTrack(twoFrames(start, add(start, scaleVec(forward, -distance * ratio))))];
        }
        case "pan": {
            // 机位不动、注视点横移 amount 米（缺省 0.4m 偏小，面板传米数）。
            return [targetTrack(twoFrames(target, add(target, scaleVec(right, amount))))];
        }
        case "truck": {
            const offset = scaleVec(right, amount);
            return [positionTrack(twoFrames(start, add(start, offset))), targetTrack(twoFrames(target, add(target, offset)))];
        }
        case "crane": {
            const offset: DirectorVec3 = [0, amount, 0];
            return [positionTrack(twoFrames(start, add(start, offset))), targetTrack(twoFrames(target, add(target, offset)))];
        }
        case "orbit": {
            // 绕注视点水平环绕，amount 为整圈比例（0.25=90°，钳 ±1 圈），8 段采样保弧线。
            const turns = Math.min(1, Math.max(-1, amount === 0.4 ? 0.25 : amount));
            const offset = sub(start, target);
            const frames: DirectorKeyframe[] = [];
            const segments = 8;
            for (let i = 0; i <= segments; i++) {
                const angle = turns * Math.PI * 2 * (i / segments);
                const cos = Math.cos(angle);
                const sin = Math.sin(angle);
                frames.push(createKeyframe((duration * i) / segments, [target[0] + offset[0] * cos + offset[2] * sin, start[1], target[2] - offset[0] * sin + offset[2] * cos], "linear"));
            }
            return [positionTrack(frames)];
        }
        case "follow": {
            // 跟随：机位保持与目标物体的初始相对偏移，目标有 position 轨道则同步采样，
            // 无轨道则退化为「朝目标物体当前位置平移 amount 米」并注视它。
            const subject = scene.objects.find((object) => object.id === options.followObjectId) ?? scene.objects[0];
            if (!subject) throw new Error("跟随运镜失败：场景里没有可跟随的物体");
            const subjectTrack = scene.animation.tracks.find((track) => track.targetKind === "object" && track.targetId === subject.id && track.property === "position");
            const offset = sub(start, subject.position);
            const frames: DirectorKeyframe[] = [];
            const targetFrames: DirectorKeyframe[] = [];
            const segments = 8;
            for (let i = 0; i <= segments; i++) {
                const time = (duration * i) / segments;
                const sampled = subjectTrack ? sampleTrack(subjectTrack, time) : null;
                const subjectPos = sampled && isVec(sampled) ? sampled : subject.position;
                frames.push(createKeyframe(time, add(subjectPos, offset), "linear"));
                targetFrames.push(createKeyframe(time, [subjectPos[0], subjectPos[1] + 1.4, subjectPos[2]], "linear"));
            }
            return [positionTrack(frames), targetTrack(targetFrames)];
        }
        case "handheld": {
            // 手持抖动：每 0.25s 一个抖动帧（幅度 amount 米，缺省面板传 ~0.03），
            // 首尾帧回原位便于循环；注视点反向微抖模拟手持朝向漂移。
            const random = seededRandom(options.seed ?? 1);
            const amp = Math.min(0.5, Math.max(0.005, amount === 0.4 ? 0.03 : amount));
            const steps = Math.max(2, Math.round(duration / 0.25));
            const frames: DirectorKeyframe[] = [];
            const targetFrames: DirectorKeyframe[] = [];
            for (let i = 0; i <= steps; i++) {
                const edge = i === 0 || i === steps;
                const jitter: DirectorVec3 = edge ? [0, 0, 0] : [(random() * 2 - 1) * amp, (random() * 2 - 1) * amp * 0.7, (random() * 2 - 1) * amp];
                frames.push(createKeyframe((duration * i) / steps, add(start, jitter), "linear"));
                targetFrames.push(createKeyframe((duration * i) / steps, add(target, scaleVec(jitter, -1.5)), "linear"));
            }
            return [positionTrack(frames), targetTrack(targetFrames)];
        }
    }
}

/** 把预设/AI 生成的轨道并入 animation：同目标同属性旧轨被替换，其余保留；时长取 max。 */
export function mergeGeneratedTracks(animation: DirectorAnimation, generated: DirectorAnimTrack[], durationSec?: number): DirectorAnimation {
    const replaced = new Set(generated.map((track) => `${track.targetKind}:${track.targetId}:${track.property}`));
    const kept = animation.tracks.filter((track) => !replaced.has(`${track.targetKind}:${track.targetId}:${track.property}`));
    const tracks = [...kept, ...generated];
    if (tracks.length > DIRECTOR_LIMITS.tracks) throw new Error(`轨道数将超过上限 ${DIRECTOR_LIMITS.tracks}，未并入`);
    const duration = Math.min(DIRECTOR_LIMITS.maxDurationSec, Math.max(0.5, durationSec ?? animation.durationSec));
    return { ...animation, durationSec: duration, tracks };
}

// ---- AI 运镜 ----

export type AiCameraMoveProposal = {
    /** 生成的轨道（提案，未落场景；用户确认后经 mergeGeneratedTracks 并入）。 */
    tracks: DirectorAnimTrack[];
    durationSec: number;
    /** 模型给的一句话运镜说明（可空）。 */
    summary: string;
};

/** AI 运镜 prompt：把机位/物体现状喂给文本模型，要求严格 JSON 轨道。 */
export function buildAiCameraMovePrompt(scene: DirectorSceneState, instruction: string): string {
    const camera = getActiveCamera(scene);
    const lines = [
        "你是 3D 导演台的摄影指导。根据用户要求为当前机位设计一段运镜动画，只输出一个 JSON 对象，不要解释、不要 Markdown 代码块。",
        `用户要求：${instruction.trim()}`,
        camera
            ? `当前机位：position=${JSON.stringify(camera.position)} target=${JSON.stringify(camera.target)} fov=${camera.fov}（坐标单位米，Y 向上，地面 y=0）`
            : "当前没有机位（不应发生）",
        scene.objects.length ? `场景物体：${scene.objects.map((object) => `${object.name}(${object.kind})@${JSON.stringify(object.position)}`).join("；")}` : "场景暂无物体",
        `当前动画时长 ${scene.animation.durationSec} 秒。`,
        "JSON 格式严格如下：",
        '{"durationSec":6,"summary":"一句话说明运镜","tracks":[{"property":"position","keyframes":[{"time":0,"value":[x,y,z],"easing":"easeInOut"},{"time":6,"value":[x,y,z],"easing":"easeInOut"}]}]}',
        "规则：property 只认 position/target/fov；position/target 的 value 是 [x,y,z] 三个数字，fov 的 value 是 10–120 的数字；easing 只认 linear/easeIn/easeOut/easeInOut/step；每条轨道至少 2 个关键帧，time 在 0 到 durationSec 之间且递增，首帧 time=0；durationSec 在 0.5–120 之间；机位不要沉到地面以下（y>=0.2），不要穿过注视目标。",
    ];
    return lines.join("\n");
}

function parseJsonObject(text: string, label: string): Record<string, unknown> {
    const raw = (text || "").trim();
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error(`${label}响应里没有 JSON 对象，原文：${raw.slice(0, 200) || "（空）"}`);
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw.slice(start, end + 1));
    } catch (error) {
        throw new Error(`${label}响应 JSON 解析失败：${error instanceof Error ? error.message : String(error)}；原文：${raw.slice(0, 200)}`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${label}响应不是 JSON 对象，原文：${raw.slice(0, 200)}`);
    return parsed as Record<string, unknown>;
}

const finiteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * 解析 AI 运镜响应（严格校验，畸形整单抛错显形、不落脏轨）：
 * tracks 1–3 条、property 只认 position/target/fov 且不重复、每轨 ≥2 帧、
 * time 递增且在 [0,durationSec]、value 形态与 property 匹配、easing 合法。
 * 结果是提案——调用方确认后才 mergeGeneratedTracks 落轨。
 */
export function parseAiCameraMoveResponse(text: string, camera: DirectorCameraShot): AiCameraMoveProposal {
    const root = parseJsonObject(text, "AI 运镜");
    if (!finiteNumber(root.durationSec) || root.durationSec < 0.5 || root.durationSec > DIRECTOR_LIMITS.maxDurationSec) {
        throw new Error(`AI 运镜 durationSec 非法：${String(root.durationSec)}（须 0.5–${DIRECTOR_LIMITS.maxDurationSec}），整单拒绝`);
    }
    const durationSec = root.durationSec;
    if (!Array.isArray(root.tracks) || root.tracks.length === 0 || root.tracks.length > 3) throw new Error("AI 运镜 tracks 须为 1–3 条轨道数组，整单拒绝");
    const seenProperties = new Set<string>();
    const tracks: DirectorAnimTrack[] = [];
    for (const [trackIndex, rawTrack] of root.tracks.entries()) {
        if (!rawTrack || typeof rawTrack !== "object" || Array.isArray(rawTrack)) throw new Error(`AI 运镜 tracks[${trackIndex}] 不是对象，整单拒绝`);
        const item = rawTrack as Record<string, unknown>;
        const property = item.property;
        if (property !== "position" && property !== "target" && property !== "fov") throw new Error(`AI 运镜 tracks[${trackIndex}] property 非法：${String(property)}（只认 position/target/fov），整单拒绝`);
        if (seenProperties.has(property)) throw new Error(`AI 运镜 property 重复：${property}，整单拒绝`);
        seenProperties.add(property);
        if (!Array.isArray(item.keyframes) || item.keyframes.length < 2 || item.keyframes.length > DIRECTOR_LIMITS.keyframesPerTrack) {
            throw new Error(`AI 运镜 ${property} 轨道关键帧须 2–${DIRECTOR_LIMITS.keyframesPerTrack} 个，整单拒绝`);
        }
        const keyframes: DirectorKeyframe[] = [];
        let previousTime = -Infinity;
        for (const [frameIndex, rawFrame] of item.keyframes.entries()) {
            if (!rawFrame || typeof rawFrame !== "object" || Array.isArray(rawFrame)) throw new Error(`AI 运镜 ${property} keyframes[${frameIndex}] 不是对象，整单拒绝`);
            const frame = rawFrame as Record<string, unknown>;
            if (!finiteNumber(frame.time) || frame.time < 0 || frame.time > durationSec) throw new Error(`AI 运镜 ${property} keyframes[${frameIndex}] time 非法：${String(frame.time)}（须 0–${durationSec}），整单拒绝`);
            if (frame.time <= previousTime && frameIndex > 0) throw new Error(`AI 运镜 ${property} 关键帧 time 未严格递增（${previousTime} → ${frame.time}），整单拒绝`);
            previousTime = frame.time;
            const easing = frame.easing === undefined ? "easeInOut" : frame.easing;
            if (!DIRECTOR_EASINGS.includes(easing as DirectorAnimEasing)) throw new Error(`AI 运镜 ${property} keyframes[${frameIndex}] easing 非法：${String(frame.easing)}，整单拒绝`);
            let value: DirectorVec3 | number;
            if (property === "fov") {
                if (!finiteNumber(frame.value) || frame.value < 10 || frame.value > 120) throw new Error(`AI 运镜 fov keyframes[${frameIndex}] value 非法：${String(frame.value)}（须 10–120），整单拒绝`);
                value = frame.value;
            } else {
                if (!Array.isArray(frame.value) || frame.value.length !== 3 || !frame.value.every(finiteNumber)) {
                    throw new Error(`AI 运镜 ${property} keyframes[${frameIndex}] value 须为 [x,y,z] 三个数字，整单拒绝`);
                }
                value = [frame.value[0], frame.value[1], frame.value[2]] as DirectorVec3;
            }
            keyframes.push(createKeyframe(frame.time, value, easing as DirectorAnimEasing));
        }
        tracks.push(createAnimTrack("camera", camera.id, property, keyframes));
    }
    return { tracks, durationSec, summary: typeof root.summary === "string" ? root.summary.trim() : "" };
}
