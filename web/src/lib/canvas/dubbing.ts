/**
 * 配音编排层（E1）：把「一段文本 / 一组分镜台词」变成逐句生成的音频节点。
 * 本模块只管纯编排——分段、节点落位计划、顺序执行与失败口径；真正的生成走
 * services/api/audio.ts 的 requestAudioGeneration + storeGeneratedAudio（与画布
 * 派发同一条上游路径），节点写入走调用方注入的画布桥（applyOps），本层不碰 UI。
 *
 * 执行口径：
 * - 逐句顺序生成（一句落盘成功才发下一句）：与画布生成的并发调度互不干扰，
 *   失败定位到句、取消不留半成品。
 * - 单句失败不中断整批：该句节点落 error 状态 + 上游原文，其余句继续；结果里逐句回报。
 * - 取消时删掉正在生成的那句占位节点（它从未产出内容），未开始的句子不再建节点。
 * - 分镜逐句的镜头关联只记在音频节点 metadata 上（shotId/shotNo/speaker，见
 *   types/canvas.ts 的配音留痕字段），B1 音轨按 shotId 反查认领。
 */

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { scrubPresentedErrorText } from "@/services/api/request";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";
import type { UploadedFile } from "@/services/file-storage";

import type { StoryboardMirror } from "./storyboard-mirror";
import { parseDialogueLine } from "./storyboard-rule-engine";

export type DubbingSegment = {
    /** 本批内稳定键（UI 列表与状态回报用）。 */
    key: string;
    /** 要念的文本（台词原文，不拼说话人——说话人是元数据，不是台词）。 */
    text: string;
    /** 展示标签，同时用作生成节点的标题来源。 */
    label: string;
    shotId?: string;
    shotNo?: number;
    speaker?: string;
};

/** 配音的文本来源：文本节点取正文，音频节点取它当初的提示词（重配/续配场景）。 */
export function dubbingSourceText(node: Pick<CanvasNodeData, "metadata">): string {
    return node.metadata?.content?.trim() || node.metadata?.prompt?.trim() || "";
}

/**
 * 按行拆分：逐行 trim、丢空行；整段模式由调用方自己组一句，不走这里。
 * 「角色名：台词」行按选角解析拆出说话人（与分镜规则引擎共用 parseDialogueLine，
 * 含间隔号连接名 #12a）：名字进 speaker 元数据、不念出来；不命中的行整行作台词。
 */
export function splitTextSegments(text: string): DubbingSegment[] {
    return text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line, index) => {
            const parsed = parseDialogueLine(line);
            return parsed
                ? { key: `line-${index}`, text: parsed.text, label: parsed.text, speaker: parsed.speaker }
                : { key: `line-${index}`, text: line, label: line };
        });
}

/** 分镜逐句：只取有台词的镜头；shot.id 缺失（早期镜像）时只记 shotNo，shotId 留空不编造。 */
export function storyboardDubbingSegments(mirror: StoryboardMirror): DubbingSegment[] {
    const segments: DubbingSegment[] = [];
    for (const shot of mirror.shots) {
        const dialogue = shot.dialogue?.trim();
        if (!dialogue) continue;
        segments.push({
            key: `shot-${shot.no}`,
            text: dialogue,
            label: shot.title ? `镜头${shot.no} ${shot.title}` : `镜头${shot.no}`,
            shotId: shot.id || undefined,
            shotNo: shot.no,
            speaker: shot.speaker?.trim() || undefined,
        });
    }
    return segments;
}

export type DubbingNodeSpec = {
    id: string;
    title: string;
    position: { x: number; y: number };
    width: number;
    height: number;
    metadata: CanvasNodeMetadata;
};

/** 音频节点落位：源节点右侧 96（与派发生成子节点的偏移口径一致），逐句向下错开（节点高 + 24）。 */
export function buildDubbingNodeSpecs(
    source: Pick<CanvasNodeData, "position" | "width">,
    segments: DubbingSegment[],
    createId: () => string,
    provenance?: { voicePresetId?: string; voicePresetName?: string },
): DubbingNodeSpec[] {
    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
    const x = source.position.x + source.width + 96;
    return segments.map((segment, index) => ({
        id: createId(),
        title: segment.label.slice(0, 32) || "配音",
        position: { x, y: source.position.y + index * (spec.height + 24) },
        width: spec.width,
        height: spec.height,
        metadata: {
            prompt: segment.text,
            status: "loading",
            ...(segment.shotId ? { shotId: segment.shotId } : {}),
            ...(segment.shotNo !== undefined ? { shotNo: segment.shotNo } : {}),
            ...(segment.speaker ? { speaker: segment.speaker } : {}),
            ...(provenance?.voicePresetId ? { voicePresetId: provenance.voicePresetId, voicePresetName: provenance.voicePresetName } : {}),
        },
    }));
}

export type DubbingSegmentStatus = "pending" | "running" | "succeeded" | "failed" | "cancelled";

// —— 配音任务取消注册表（B3 收编任务中心）——
// 一次配音整批在任务 store 里是一条 source="dubbing" 的记录，但运行本体（AbortController）
// 由配音对话框持有，任务中心无从直接触达。对话框开跑时按任务 id 登记 controller，任务中心
// 取消配音任务时经 cancelDubbingTask 转发 abort；运行中取消与排队取消（调度器
// cancelQueuedGeneration 负责结清排队记录）共同覆盖整批生命周期。配音不提供任务中心重试——
// 重跑要在对话框里重新选句开跑，所以这里只有取消、没有 retry 登记面。
const dubbingTaskControllers = new Map<string, AbortController>();

export function registerDubbingTaskController(taskId: string, controller: AbortController) {
    dubbingTaskControllers.set(taskId, controller);
}

export function unregisterDubbingTaskController(taskId: string) {
    dubbingTaskControllers.delete(taskId);
}

/** 转发取消到配音对话框的 AbortController；返回 false 表示该任务没有在跑的配音运行（如已结束或已注销）。 */
export function cancelDubbingTask(taskId: string): boolean {
    const controller = dubbingTaskControllers.get(taskId);
    if (!controller) return false;
    controller.abort();
    return true;
}

export type DubbingRunDeps = {
    /** 建占位音频节点（loading 态）；返回 false 表示建节点被拒（整句按失败计，继续下一句）。 */
    createNode: (spec: DubbingNodeSpec) => Promise<boolean>;
    /** 把占位节点与源节点连线：尽力而为，失败不影响生成（如 kind 准入不收的组合）。 */
    connectNode: (nodeId: string) => Promise<void>;
    /** 真正的生成：内部走 requestAudioGeneration + storeGeneratedAudio，失败抛原文 Error。 */
    generate: (text: string, signal: AbortSignal) => Promise<UploadedFile>;
    /** 生成成功后把音频落进占位节点（写 content/存储键/生成参数/留痕）。 */
    completeNode: (nodeId: string, audio: UploadedFile) => Promise<void>;
    /** 生成失败后把占位节点落 error 态（errorDetails 记原文）。 */
    failNode: (nodeId: string, error: string) => Promise<void>;
    /** 取消时移除正在生成的占位节点。 */
    removeNode: (nodeId: string) => Promise<void>;
    onSegmentStatus?: (index: number, status: DubbingSegmentStatus, error?: string) => void;
};

export type DubbingRunResult = {
    createdNodeIds: string[];
    succeeded: number;
    failed: Array<{ index: number; error: string }>;
    cancelled: boolean;
};

export async function runDubbingSegments(segments: DubbingSegment[], specs: DubbingNodeSpec[], deps: DubbingRunDeps, signal: AbortSignal): Promise<DubbingRunResult> {
    const result: DubbingRunResult = { createdNodeIds: [], succeeded: 0, failed: [], cancelled: false };
    for (let index = 0; index < segments.length; index += 1) {
        if (signal.aborted) {
            result.cancelled = true;
            deps.onSegmentStatus?.(index, "cancelled");
            break;
        }
        const spec = specs[index];
        deps.onSegmentStatus?.(index, "running");
        const created = await deps.createNode(spec).catch(() => false);
        if (!created) {
            const error = "音频节点创建失败";
            result.failed.push({ index, error });
            deps.onSegmentStatus?.(index, "failed", error);
            continue;
        }
        result.createdNodeIds.push(spec.id);
        await deps.connectNode(spec.id).catch(() => undefined);
        try {
            const audio = await deps.generate(segments[index].text, signal);
            await deps.completeNode(spec.id, audio);
            result.succeeded += 1;
            deps.onSegmentStatus?.(index, "succeeded");
        } catch (error) {
            if (signal.aborted) {
                await deps.removeNode(spec.id).catch(() => undefined);
                result.createdNodeIds = result.createdNodeIds.filter((id) => id !== spec.id);
                result.cancelled = true;
                deps.onSegmentStatus?.(index, "cancelled");
                break;
            }
            const message = scrubPresentedErrorText(error instanceof Error ? error.message : String(error));
            await deps.failNode(spec.id, message).catch(() => undefined);
            result.failed.push({ index, error: message });
            deps.onSegmentStatus?.(index, "failed", message);
        }
    }
    return result;
}
