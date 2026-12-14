import { deriveStoryboardStages, validateStoryboardMirror, type StoryboardMirror, type StoryboardShotMirror } from "./storyboard-mirror";
import { postprocessStoryboardMirror, type StoryboardShotDraft } from "./storyboard-postprocess";

/**
 * Agent 剧本专用工具的纯逻辑层（create_script / script_action / episode_check）：
 * 专用工具与 ops 共用这里的校验与组装，不再让 Agent 手写 metadata.storyboard 原始结构。
 * 确认位规则（硬口径）：confirmedSteps 只能由用户确认事件写入——本层所有写路径都
 * 强制保留既有镜像的 confirmedSteps（新建为 []），入参里出现 confirmedSteps 一律忽略，
 * script_action 也没有确认/撤销确认的动作；set_step 只移动当前 Step 定位，不置确认位。
 */

export type ScriptShotInput = {
    no?: number;
    title?: string;
    shotSize?: string;
    duration?: number | string;
    dialogue?: string;
    speaker?: string;
    sceneRef?: string;
    characterNodeIds?: string[];
    state?: StoryboardShotMirror["state"];
};

export type CreateScriptInput = {
    title?: string;
    /** 剧本正文（落节点 content，给人看/改）；缺省时按镜头清单生成一版文本。 */
    scriptText?: string;
    episodeNo?: number;
    shots?: ScriptShotInput[];
    step?: number;
};

export type ScriptActionName = "append_shots" | "replace_shots" | "update_shot" | "remove_shots" | "set_step";

export type ScriptActionInput = {
    action: ScriptActionName;
    shots?: ScriptShotInput[];
    /** update_shot / remove_shots 的目标镜头：稳定 id 优先，其次镜号。 */
    shotId?: string;
    shotNo?: number;
    patch?: ScriptShotInput;
    step?: number;
};

export const SCRIPT_MAX_SHOTS = 200;
export const SCRIPT_TEXT_MAX_CHARS = 32_000;

const SHOT_STATES = ["draft", "ready", "generating", "image_done", "video_done", "failed"] as const;

function cleanText(value: unknown, max = 500): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, max) : undefined;
}

/** 校验并清洗一组镜头入参：逐条报错（带下标），不静默丢镜头。 */
export function sanitizeScriptShots(value: unknown): { shots: StoryboardShotDraft[]; errors: string[] } {
    if (value === undefined) return { shots: [], errors: [] };
    if (!Array.isArray(value)) return { shots: [], errors: ["shots 必须是数组"] };
    if (value.length > SCRIPT_MAX_SHOTS) return { shots: [], errors: [`shots 最多 ${SCRIPT_MAX_SHOTS} 镜，收到 ${value.length} 镜`] };
    const errors: string[] = [];
    const shots: StoryboardShotDraft[] = [];
    value.forEach((item, index) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
            errors.push(`shots[${index}] 必须是对象`);
            return;
        }
        const raw = item as Record<string, unknown>;
        const no = typeof raw.no === "number" && Number.isFinite(raw.no) ? Math.round(raw.no) : index + 1;
        if (no < 1) errors.push(`shots[${index}].no 必须 ≥1`);
        const state = typeof raw.state === "string" && (SHOT_STATES as readonly string[]).includes(raw.state) ? (raw.state as StoryboardShotMirror["state"]) : "draft";
        if (raw.state !== undefined && state === "draft" && raw.state !== "draft") errors.push(`shots[${index}].state 不合法：${String(raw.state)}`);
        shots.push({
            no,
            title: cleanText(raw.title),
            shotSize: cleanText(raw.shotSize, 50),
            duration: typeof raw.duration === "number" || typeof raw.duration === "string" ? raw.duration : undefined,
            dialogue: cleanText(raw.dialogue, 2000),
            speaker: cleanText(raw.speaker, 100),
            sceneRef: cleanText(raw.sceneRef, 200),
            characterNodeIds: Array.isArray(raw.characterNodeIds) ? raw.characterNodeIds.filter((id): id is string => typeof id === "string" && !!id) : undefined,
            state,
        } as StoryboardShotDraft);
    });
    return { shots, errors };
}

function clampStep(value: unknown, fallback: number): number {
    return typeof value === "number" && Number.isFinite(value) ? Math.min(5, Math.max(0, Math.round(value))) : fallback;
}

/** 镜头清单 → 给人看的文本（create_script 无正文时的节点 content）。 */
export function scriptShotsToText(title: string, shots: readonly StoryboardShotMirror[]): string {
    const lines = [`# ${title}`, ""];
    for (const shot of shots) {
        const head = [`镜 ${shot.no}`, shot.shotSize, typeof shot.duration === "number" ? `${shot.duration}s` : undefined, shot.title].filter(Boolean).join(" · ");
        lines.push(head);
        if (shot.dialogue) lines.push(`${shot.speaker ? `${shot.speaker}：` : ""}${shot.dialogue}`);
        lines.push("");
    }
    return lines.join("\n").trimEnd();
}

export type CreateScriptResult = { title: string; content: string; mirror: StoryboardMirror; summary: string[] } | { errors: string[] };

/** create_script 组装：标题/正文/镜像一次算齐，镜像过后处理（景别/时长归一、id 分配），确认位恒为 []。 */
export function buildCreateScript(input: CreateScriptInput): CreateScriptResult {
    const errors: string[] = [];
    const { shots, errors: shotErrors } = sanitizeScriptShots(input.shots);
    errors.push(...shotErrors);
    if (typeof input.scriptText === "string" && input.scriptText.length > SCRIPT_TEXT_MAX_CHARS) errors.push(`scriptText 超过 ${SCRIPT_TEXT_MAX_CHARS} 字上限`);
    if (input.episodeNo !== undefined && (!Number.isInteger(input.episodeNo) || input.episodeNo < 1)) errors.push("episodeNo 必须是 ≥1 的整数");
    if (!shots.length && !cleanText(input.scriptText, SCRIPT_TEXT_MAX_CHARS)) errors.push("create_script 至少需要 shots 或 scriptText 之一");
    if (errors.length) return { errors };
    const title = cleanText(input.title, 200) || (input.episodeNo ? `第 ${input.episodeNo} 集分镜表` : "分镜表");
    const { mirror } = postprocessStoryboardMirror(null, { version: 1, step: clampStep(input.step, shots.length ? 3 : 1), confirmedSteps: [], shots });
    const content = cleanText(input.scriptText, SCRIPT_TEXT_MAX_CHARS) || scriptShotsToText(title, mirror.shots);
    const totalDurationSec = mirror.shots.reduce((sum, shot) => sum + (shot.duration || 0), 0);
    return { title, content, mirror, summary: [`新建剧本「${title}」：${mirror.shots.length} 镜，总时长约 ${totalDurationSec} 秒，确认位为空（待用户确认）`] };
}

export type ScriptActionResult = { mirror: StoryboardMirror; summary: string[] } | { errors: string[] };

function findShotIndex(shots: readonly StoryboardShotMirror[], input: ScriptActionInput): number {
    if (input.shotId) return shots.findIndex((shot) => shot.id === input.shotId);
    if (typeof input.shotNo === "number") return shots.findIndex((shot) => shot.no === input.shotNo);
    return -1;
}

/**
 * script_action 应用：整单成败，失败逐条报错且不改镜像。
 * 所有动作都保留既有 confirmedSteps 与镜头 id/产物继承（走 postprocessStoryboardMirror）。
 */
export function applyScriptAction(mirror: StoryboardMirror, input: ScriptActionInput): ScriptActionResult {
    const current = validateStoryboardMirror(mirror);
    if (!current) return { errors: ["目标节点没有有效的分镜镜像，先用 create_script 建剧本"] };
    const finish = (shots: StoryboardShotDraft[], step: number, summary: string[]): ScriptActionResult => {
        const { mirror: next } = postprocessStoryboardMirror(current, { version: 1, step, confirmedSteps: current.confirmedSteps, shots });
        return { mirror: next, summary };
    };
    if (input.action === "set_step") {
        if (typeof input.step !== "number" || !Number.isInteger(input.step) || input.step < 0 || input.step > 5) return { errors: ["set_step 需要 step 为 0–5 的整数"] };
        return finish(current.shots, input.step, [`当前 Step 移到 ${input.step}（确认位不变，仍为 [${current.confirmedSteps.join(", ")}]）`]);
    }
    if (input.action === "append_shots" || input.action === "replace_shots") {
        const { shots, errors } = sanitizeScriptShots(input.shots);
        if (errors.length) return { errors };
        if (!shots.length) return { errors: [`${input.action} 需要非空 shots`] };
        if (input.action === "append_shots") {
            const maxNo = current.shots.reduce((max, shot) => Math.max(max, shot.no), 0);
            const appended = shots.map((shot, index) => ({ ...shot, no: maxNo + index + 1 }));
            return finish([...current.shots, ...appended], current.step, [`追加 ${appended.length} 镜，现共 ${current.shots.length + appended.length} 镜`]);
        }
        return finish(shots, current.step, [`分镜表整表替换为 ${shots.length} 镜（镜头 id/产物按内容继承，确认位保留）`]);
    }
    if (input.action === "update_shot") {
        const index = findShotIndex(current.shots, input);
        if (index < 0) return { errors: [`找不到目标镜头（shotId=${input.shotId || "—"}，shotNo=${input.shotNo ?? "—"}）`] };
        if (!input.patch || typeof input.patch !== "object") return { errors: ["update_shot 需要 patch"] };
        const { shots: [patch], errors } = sanitizeScriptShots([{ ...input.patch, no: current.shots[index].no }]);
        if (errors.length) return { errors };
        const next = current.shots.map((shot, i) => (i === index ? { ...shot, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)), id: shot.id, imageNodeId: shot.imageNodeId, videoNodeId: shot.videoNodeId } : shot));
        return finish(next, current.step, [`更新镜 ${current.shots[index].no}`]);
    }
    if (input.action === "remove_shots") {
        const index = findShotIndex(current.shots, input);
        if (index < 0) return { errors: [`找不到目标镜头（shotId=${input.shotId || "—"}，shotNo=${input.shotNo ?? "—"}）`] };
        const removed = current.shots[index];
        const next = current.shots.filter((_, i) => i !== index).map((shot, i) => ({ ...shot, no: i + 1 }));
        return finish(next, current.step, [`删除镜 ${removed.no}，其余镜头重新编号，现共 ${next.length} 镜`]);
    }
    return { errors: [`未知 script_action 动作：${String((input as { action?: unknown }).action)}`] };
}

export type EpisodeCheckReport = {
    nodeId: string;
    title: string;
    shotCount: number;
    totalDurationSec: number;
    step: number;
    confirmedSteps: number[];
    stateCounts: Record<string, number>;
    stages: { step: number; total: number; ready: number; done: boolean }[];
    issues: string[];
};

/**
 * episode_check（分集检查）：只读体检一份分镜镜像——镜号连续性、必填字段缺失、
 * 时长缺失、状态分布、阶段进度。问题逐条列出，不改任何状态。
 */
export function checkEpisode(nodeId: string, title: string, mirror: StoryboardMirror, nodeExists: (id: string) => boolean): EpisodeCheckReport {
    const issues: string[] = [];
    const shots = mirror.shots;
    if (!shots.length) issues.push("分镜表为空：还没有镜头");
    const nos = shots.map((shot) => shot.no);
    const duplicateNos = [...new Set(nos.filter((no, index) => nos.indexOf(no) !== index))];
    if (duplicateNos.length) issues.push(`镜号重复：${duplicateNos.join("、")}`);
    const sorted = [...nos].sort((a, b) => a - b);
    const missingNos = sorted.length ? Array.from({ length: sorted[sorted.length - 1] }, (_, i) => i + 1).filter((no) => !nos.includes(no)) : [];
    if (missingNos.length) issues.push(`镜号不连续，缺：${missingNos.join("、")}`);
    for (const shot of shots) {
        const missing: string[] = [];
        if (!shot.title) missing.push("标题/画面描述");
        if (!shot.shotSize) missing.push("景别");
        if (typeof shot.duration !== "number") missing.push("时长");
        if (missing.length) issues.push(`镜 ${shot.no} 缺：${missing.join("、")}`);
        if (shot.state === "failed") issues.push(`镜 ${shot.no} 状态为 failed，待重跑`);
        for (const characterId of shot.characterNodeIds || []) {
            if (!nodeExists(characterId)) issues.push(`镜 ${shot.no} 引用的角色节点不存在：${characterId}`);
        }
    }
    const stateCounts: Record<string, number> = {};
    for (const shot of shots) stateCounts[shot.state] = (stateCounts[shot.state] || 0) + 1;
    return {
        nodeId,
        title,
        shotCount: shots.length,
        totalDurationSec: shots.reduce((sum, shot) => sum + (shot.duration || 0), 0),
        step: mirror.step,
        confirmedSteps: [...mirror.confirmedSteps],
        stateCounts,
        stages: deriveStoryboardStages(mirror, nodeExists),
        issues,
    };
}
