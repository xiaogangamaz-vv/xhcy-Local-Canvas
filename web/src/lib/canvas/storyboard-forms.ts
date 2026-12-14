/**
 * 剧本两种形态（ComfyReel 剧本 L 项）的派生层：分镜表阶段环与剧本正文卡。
 *
 * 与现有看板/舞台 Step 的关系（不造第二套状态源）：
 * - 舞台 Step 0–5（storyboard-mirror 的 deriveStoryboardStages）是生产全流程进度，
 * 确认位只认用户；阶段环是剧本节点自身的三段就绪度——确认镜头 → 准备资产 →
 * 合成提示词，全部从同一份镜像 + 主体库现状现算，不落盘、不新增确认位；
 * - 「确认镜头」直接读镜像 confirmedSteps 的 Step 3 确认位（与舞台同一真源），
 * 环上不提供确认按钮，确认仍走舞台面板；
 * - 看板卡片墙看产物，正文卡按场景把镜头还原成剧本阅读形态（场次/画面/台词），
 * 三者读同一份镜像，改一处处处同步。
 */

import { isStoryboardStepConfirmed, type StoryboardMirror, type StoryboardShotMirror } from "./storyboard-mirror";
import type { Subject } from "./subject-library";

export type ScriptStageId = "confirmShots" | "prepareAssets" | "composePrompts";

export type ScriptStageRingItem = {
    id: ScriptStageId;
    total: number;
    ready: number;
    done: boolean;
    /** 0–1 完成比例（total 为 0 时为 0），环形进度直接消费。 */
    ratio: number;
};

/**
 * 阶段环派生：
 * - confirmShots：Step 3 确认位在手且有镜头即完成（total 恒 1，与舞台 Step 3 同源）；
 * - prepareAssets：被镜头锚定的主体（去重）中已有锁定图的比例；无锚定时 total 为 0、
 * 未完成——资产没锚定到镜头就不算准备好；
 * - composePrompts：分镜图提示词与运动提示词都齐备的镜头比例。
 */
export function deriveScriptStageRing(mirror: StoryboardMirror, subjects: readonly Subject[]): ScriptStageRingItem[] {
    const shots = Array.isArray(mirror?.shots) ? mirror.shots : [];
    const item = (id: ScriptStageId, total: number, ready: number): ScriptStageRingItem => ({
        id,
        total,
        ready,
        done: total > 0 && ready >= total,
        ratio: total > 0 ? Math.min(1, ready / total) : 0,
    });
    const confirmed = shots.length > 0 && isStoryboardStepConfirmed(mirror, 3);
    const anchoredIds = [...new Set(shots.flatMap((shot) => shot.subjectIds ?? []))];
    const byId = new Map((subjects ?? []).map((subject) => [subject.id, subject]));
    const assetsReady = anchoredIds.filter((id) => {
        const subject = byId.get(id);
        return Boolean(subject?.lockImages.some((image) => image.url || image.storageKey));
    }).length;
    const promptsReady = shots.filter((shot) => shot.imagePrompt?.trim() && shot.motionPrompt?.trim()).length;
    return [item("confirmShots", 1, confirmed ? 1 : 0), item("prepareAssets", anchoredIds.length, assetsReady), item("composePrompts", shots.length, promptsReady)];
}

/** 剧本正文卡：一场一张卡，卡内逐镜画面行 + 台词行。 */
export type ScriptBodyCard = {
    /** 场景引用（sceneRef）；无场景引用的镜头归入 sceneRef 为 undefined 的卡。 */
    sceneRef?: string;
    shots: { no: number; title?: string; shotSize?: string; duration?: number; speaker?: string; dialogue?: string }[];
    totalDurationSec: number;
};

/**
 * 正文卡派生：按 sceneRef 首次出现顺序分组（无场景的镜头按出现位置自成一组，
 * 不与有场景的卡合并），镜内顺序同镜像。只读派生，不写回。
 */
export function buildScriptBodyCards(mirror: StoryboardMirror): ScriptBodyCard[] {
    const shots = Array.isArray(mirror?.shots) ? mirror.shots : [];
    const cards: ScriptBodyCard[] = [];
    const byScene = new Map<string, ScriptBodyCard>();
    let anonymous: ScriptBodyCard | null = null;
    for (const shot of shots) {
        const sceneRef = shot.sceneRef?.trim() || undefined;
        let card: ScriptBodyCard;
        if (sceneRef) {
            card = byScene.get(sceneRef) ?? { sceneRef, shots: [], totalDurationSec: 0 };
            if (!byScene.has(sceneRef)) {
                byScene.set(sceneRef, card);
                cards.push(card);
            }
            anonymous = null;
        } else if (anonymous) {
            card = anonymous;
        } else {
            card = { sceneRef: undefined, shots: [], totalDurationSec: 0 };
            anonymous = card;
            cards.push(card);
        }
        card.shots.push({
            no: shot.no,
            title: shot.title,
            shotSize: shot.shotSize,
            duration: shot.duration,
            speaker: shot.speaker,
            dialogue: shot.dialogue,
        });
        card.totalDurationSec += typeof shot.duration === "number" ? shot.duration : 0;
    }
    return cards;
}

/** 剧本正文纯文本（抽取资产的输入源之一）：场次标题 + 逐镜画面/台词，与正文卡同口径。 */
export function buildScriptBodyText(mirror: StoryboardMirror): string {
    const lines: string[] = [];
    for (const card of buildScriptBodyCards(mirror)) {
        if (card.sceneRef) lines.push(``);
        for (const shot of card.shots) {
            const head = [shot.shotSize, shot.title].filter(Boolean).join(" ");
            if (head) lines.push(`第${shot.no}镜 ${head}`);
            if (shot.dialogue) lines.push(shot.speaker ? `${shot.speaker}：${shot.dialogue}` : shot.dialogue);
        }
    }
    return lines.join("\n");
}

export type { StoryboardShotMirror };
