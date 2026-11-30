/**
 * 分镜表节点的结构化镜像（metadata.storyboard）：给程序与 Agent 读的进度数据，
 * 与《项目状态》文本节点（给人看）双写，约定见 storyboard-production 技能的「项目状态与续跑」。
 * 阶段完成度不落盘：deriveStoryboardStages 按产物现状现算，产物被改坏会自动回退、补齐会自动完成。
 */

export type StoryboardShotState = "draft" | "ready" | "generating" | "image_done" | "video_done" | "failed";

export type StoryboardShotMirror = {
    no: number;
    title?: string;
    characterNodeIds?: string[];
    sceneRef?: string;
    imageNodeId?: string;
    videoNodeId?: string;
    state: StoryboardShotState;
};

export type StoryboardMirror = {
    version: 1;
    /** 当前停留的 Step（0-5），只作定位；完成度看 deriveStoryboardStages 的派生结果。 */
    step: number;
    /** 已被用户确认的 Step 编号；只能由用户确认事件写入，Agent 不得自填。 */
    confirmedSteps: number[];
    shots: StoryboardShotMirror[];
};

export type StoryboardStageProgress = { step: number; total: number; ready: number; done: boolean };

const SHOT_STATES: StoryboardShotState[] = ["draft", "ready", "generating", "image_done", "video_done", "failed"];

/**
 * 按产物完整度派生 Step 0-5 的进度（借 ComfyReel stages() 的思路：完成度现算不存）。
 * 校验边界：Step 2 只校验 shots 引用的角色节点是否还存在，不校验锁定图是否已出图
 * （镜像里没有出图凭据，硬校验只会误报）；sceneRef 是文本引用，本档不做存在性校验。
 * 对空镜、缺字段、脏数据只降级不抛错。
 */
export function deriveStoryboardStages(mirror: StoryboardMirror, nodeExists: (id: string) => boolean): StoryboardStageProgress[] {
    const shots = Array.isArray(mirror?.shots) ? mirror.shots : [];
    const confirmed = new Set(Array.isArray(mirror?.confirmedSteps) ? mirror.confirmedSteps : []);
    const exists = (id: string) => {
        try {
            return !!nodeExists(id);
        } catch {
            return false;
        }
    };
    const stateOf = (shot: StoryboardShotMirror) => shot?.state || "draft";
    const stage = (step: number, total: number, ready: number, done: boolean = total > 0 && ready >= total): StoryboardStageProgress => ({ step, total, ready, done });

    // Step 0 素材定调：已有分镜产出即算起步（total 恒为 1）。
    const step0 = stage(0, 1, shots.length > 0 ? 1 : 0);
    // Step 1 剧本确认：只认用户确认位。
    const step1 = stage(1, 1, confirmed.has(1) ? 1 : 0);
    // Step 2 角色场景锁定：shots 引用的角色节点（去重）全部存在；无引用不算完成。
    const characterIds = [...new Set(shots.flatMap((shot) => (Array.isArray(shot?.characterNodeIds) ? shot.characterNodeIds : [])))].filter((id) => typeof id === "string" && !!id);
    const step2 = stage(2, characterIds.length, characterIds.filter((id) => exists(id)).length);
    // Step 3 分镜表确认：确认位在手，且全部镜头已脱离 draft。
    const nonDraft = shots.filter((shot) => stateOf(shot) !== "draft").length;
    const step3 = stage(3, shots.length, nonDraft, confirmed.has(3) && shots.length > 0 && nonDraft === shots.length);
    // Step 4 逐镜生成：全部镜头出片（video_done），ready 为已出片数。
    const step4 = stage(4, shots.length, shots.filter((shot) => stateOf(shot) === "video_done").length);
    // Step 5 串联交付：Step 4 完成后再认用户确认位。
    const step5 = stage(5, 1, step4.done && confirmed.has(5) ? 1 : 0);
    return [step0, step1, step2, step3, step4, step5];
}

/**
 * 校验并归一未知数据为 StoryboardMirror；结构坏了返回 null（读取方据此回退读文本状态），不抛错。
 * 严格处：version 必须是 1、shots 必须是数组、每镜必须有数字镜号、state（存在时）必须合法。
 * 宽容处：可选文本字段类型不对时丢弃该字段；confirmedSteps 只保留 0-5 的整数并去重排序；step 夹到 0-5。
 */
export function validateStoryboardMirror(value: unknown): StoryboardMirror | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    if (raw.version !== 1) return null;
    if (raw.step !== undefined && typeof raw.step !== "number") return null;
    if (raw.confirmedSteps !== undefined && !Array.isArray(raw.confirmedSteps)) return null;
    if (!Array.isArray(raw.shots)) return null;

    const text = (field: unknown) => (typeof field === "string" && field ? field : undefined);
    const shots: StoryboardShotMirror[] = [];
    for (const item of raw.shots) {
        if (!item || typeof item !== "object" || Array.isArray(item)) return null;
        const shot = item as Record<string, unknown>;
        if (typeof shot.no !== "number" || !Number.isFinite(shot.no)) return null;
        if (shot.state !== undefined && !SHOT_STATES.includes(shot.state as StoryboardShotState)) return null;
        shots.push({
            no: shot.no,
            title: text(shot.title),
            characterNodeIds: Array.isArray(shot.characterNodeIds) ? shot.characterNodeIds.filter((id): id is string => typeof id === "string" && !!id) : undefined,
            sceneRef: text(shot.sceneRef),
            imageNodeId: text(shot.imageNodeId),
            videoNodeId: text(shot.videoNodeId),
            state: (shot.state as StoryboardShotState | undefined) || "draft",
        });
    }

    const step = typeof raw.step === "number" && Number.isFinite(raw.step) ? Math.min(5, Math.max(0, Math.round(raw.step))) : 0;
    const confirmedSteps = [...new Set((Array.isArray(raw.confirmedSteps) ? raw.confirmedSteps : []).filter((s): s is number => typeof s === "number" && Number.isInteger(s) && s >= 0 && s <= 5))].sort((a, b) => a - b);
    return { version: 1, step, confirmedSteps, shots };
}
