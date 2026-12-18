/**
 * 多镜头 multishot 本地组装/编排（收尾批泳道 A 第 8 项）。
 * 当前平台模型契约不支持单请求多镜头（无 multishot 参数声明），不冒充单请求：
 * 本地把分镜组装成有序镜头清单（提示词/时长/时间段），派发时逐镜建配置节点
 * 独立生成（独立计费、失败不连坐），界面明示这一口径。组装文本同时产出
 * 单视频分镜提示词（供复制或未来单请求模型），与逐镜派发同源不漂移。
 */

import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

export type MultishotShot = {
    /** 来源节点 id（组内成员）；手工新增镜头为空。 */
    sourceNodeId?: string;
    title: string;
    prompt: string;
    durationSec: number;
};

export type MultishotPlan = {
    shots: MultishotShot[];
    totalDurationSec: number;
    /** 单请求多镜头是否受当前模型契约支持：恒 false，派发逐镜进行并明示。 */
    singleRequestSupported: false;
    skipped: Array<{ nodeId: string; title: string; reason: "no_prompt" }>;
};

export const MULTISHOT_DEFAULT_DURATION_SEC = 5;

function clampDuration(value: unknown): number {
    const seconds = Math.floor(Number(value) || 0);
    return seconds >= 1 && seconds <= 60 ? seconds : MULTISHOT_DEFAULT_DURATION_SEC;
}

/** 从组内成员组装镜头清单：带提示词的配置/视频节点按成员序成镜，无提示词点名跳过。 */
export function assembleMultishotPlan(members: readonly CanvasNodeData[]): MultishotPlan {
    const shots: MultishotShot[] = [];
    const skipped: MultishotPlan["skipped"] = [];
    for (const member of members) {
        if (member.type !== CanvasNodeType.Config && member.type !== CanvasNodeType.Video) continue;
        const prompt = (member.metadata?.composerContent ?? member.metadata?.prompt ?? "").trim();
        if (!prompt) {
            skipped.push({ nodeId: member.id, title: member.title || member.id, reason: "no_prompt" });
            continue;
        }
        shots.push({ sourceNodeId: member.id, title: member.title || `镜头 ${shots.length + 1}`, prompt, durationSec: clampDuration(member.metadata?.seconds) });
    }
    return { shots, totalDurationSec: shots.reduce((sum, shot) => sum + shot.durationSec, 0), singleRequestSupported: false, skipped };
}

/** 单视频分镜组装文本：时间段 + 镜头提示词，与逐镜派发同源。 */
export function buildMultishotAssembledPrompt(shots: readonly MultishotShot[], locale: string): string {
    const en = locale.toLowerCase().startsWith("en");
    let cursor = 0;
    const lines = shots.map((shot, index) => {
        const start = cursor;
        cursor += shot.durationSec;
        return en ? `Shot ${index + 1} (${start}s-${cursor}s): ${shot.prompt}` : `镜头${index + 1}（${start}s-${cursor}s）：${shot.prompt}`;
    });
    return [en ? "Multi-shot video, cut between shots in order:" : "多镜头视频，按顺序切镜：", ...lines].join("\n");
}

export type MultishotBuildResult = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    /** 逐镜派发清单（配置节点 id + 提示词），接线方逐项走既有生成路径。 */
    dispatch: Array<{ nodeId: string; title: string; prompt: string }>;
};

/**
 * 逐镜派发建节点：每镜一个视频配置节点横排，镜头源节点（若有）连入对应配置作参考；
 * 配置节点带 seconds=镜头时长、generationMode=video。不自动生成，派发由接线方确认后执行。
 */
export function buildMultishotNodes(plan: MultishotPlan, options: { origin: { x: number; y: number }; createId: (kind: string) => string; groupId?: string }): MultishotBuildResult {
    const nodes: CanvasNodeData[] = [];
    const connections: CanvasConnection[] = [];
    const dispatch: MultishotBuildResult["dispatch"] = [];
    plan.shots.forEach((shot, index) => {
        const id = options.createId("config");
        nodes.push({
            id,
            type: CanvasNodeType.Config,
            title: shot.title,
            position: { x: options.origin.x + index * 340, y: options.origin.y },
            width: 300,
            height: 220,
            metadata: {
                generationMode: "video",
                composerContent: shot.prompt,
                prompt: shot.prompt,
                seconds: String(shot.durationSec),
                ...(options.groupId ? { groupId: options.groupId } : {}),
            },
        });
        if (shot.sourceNodeId) connections.push({ id: options.createId("connection"), fromNodeId: shot.sourceNodeId, toNodeId: id });
        dispatch.push({ nodeId: id, title: shot.title, prompt: shot.prompt });
    });
    return { nodes, connections, dispatch };
}
