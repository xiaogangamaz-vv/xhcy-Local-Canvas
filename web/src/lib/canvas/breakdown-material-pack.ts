/**
 * 拉片素材包导出（LibTV 对照泳道 B）：把分镜表 + 关键帧引用 + 逐镜多参提示词
 * 打包成 JSON / Markdown 两个真文件，供 Seedance 等多参考模型或外部工具消费。
 * 两种来源共用一份组装：拉片拆解稿（带代表帧 data URL 与实测起止）与已落盘的
 * 分镜镜像（关键帧引用为产物节点 id，缩略图有 data URL 才内嵌）。
 *
 * 诚实口径：音频维度无输入时写明示文案不编造；关键帧只有引用没有字节时
 * （节点 id / 非 data URL）如实标「仅引用」，不假装打包了图片文件。
 */

import { saveAs } from "file-saver";

import { BREAKDOWN_AUDIO_NOT_ANALYZED, formatTimecode, type BreakdownShot } from "./video-breakdown";
import type { StoryboardShotMirror } from "./storyboard-mirror";

export type MaterialPackShot = {
    no: number;
    title?: string;
    shotSize?: string;
    durationSec?: number;
    /** 源视频起止（拉片实测；镜像来源无此数据则缺省）。 */
    sourceStartSec?: number;
    sourceEndSec?: number;
    composition?: string;
    narrative?: string;
    cameraMovement?: string;
    action?: string;
    audioNote: string;
    /** 关键帧引用：data URL（内嵌字节）或节点 id（仅引用）；都没有则缺省。 */
    keyframeRef?: string;
    keyframeEmbedded: boolean;
    /** 逐镜多参提示词（Seedance 等多参考模型可直接粘贴）。 */
    prompt: string;
};

export type BreakdownMaterialPack = {
    kind: "xhcy-breakdown-material-pack";
    version: 1;
    title: string;
    exportedAt: string;
    source: "breakdown" | "storyboard";
    shotCount: number;
    totalDurationSec: number;
    notes: string[];
    shots: MaterialPackShot[];
};

/** 逐镜多参提示词：把多维分析拼成一段可直接喂多参考模型的描述，缺维不编造。 */
export function buildShotMaterialPrompt(shot: Omit<MaterialPackShot, "prompt" | "keyframeEmbedded">): string {
    const parts = [
        shot.shotSize ? `${shot.shotSize}` : "",
        shot.title || "",
        shot.action ? `动作：${shot.action}` : "",
        shot.cameraMovement ? `运镜：${shot.cameraMovement}` : "",
        shot.composition ? `构图：${shot.composition}` : "",
        shot.narrative ? `叙事：${shot.narrative}` : "",
        shot.durationSec ? `时长约 ${Number(shot.durationSec.toFixed(1))} 秒` : "",
        shot.keyframeRef ? "参考图为本镜关键帧，主体身份、服装与场景与参考图保持一致" : "",
    ].filter(Boolean);
    return parts.join("；");
}

function finishPack(title: string, source: BreakdownMaterialPack["source"], shots: MaterialPackShot[]): BreakdownMaterialPack {
    return {
        kind: "xhcy-breakdown-material-pack",
        version: 1,
        title: title.trim() || "未命名拉片",
        exportedAt: new Date().toISOString(),
        source,
        shotCount: shots.length,
        totalDurationSec: Number(shots.reduce((sum, shot) => sum + (shot.durationSec || 0), 0).toFixed(3)),
        notes: [
            "音频维度：拉片只分析画面帧，无音频输入的镜头 audioNote 为明示未分析，不含编造的音频描述。",
            "关键帧：keyframeEmbedded=true 时 keyframeRef 是内嵌 data URL；false 时只是画布节点引用，图片字节不在包内。",
            "prompt 为逐镜多参提示词，可与关键帧一起喂 Seedance 等多参考模型；效果以目标模型为准。",
        ],
        shots,
    };
}

/** 拉片拆解稿 → 素材包（关键帧为代表帧 data URL，内嵌）。 */
export function buildMaterialPackFromBreakdown(title: string, shots: readonly BreakdownShot[]): BreakdownMaterialPack {
    return finishPack(
        title,
        "breakdown",
        shots.map((shot, index) => {
            const base: Omit<MaterialPackShot, "prompt" | "keyframeEmbedded"> = {
                no: index + 1,
                title: shot.summary,
                shotSize: shot.shotSize,
                durationSec: Number(shot.duration.toFixed(3)),
                sourceStartSec: Number(shot.start.toFixed(3)),
                sourceEndSec: Number(shot.end.toFixed(3)),
                composition: shot.composition,
                narrative: shot.narrative,
                cameraMovement: shot.cameraMovement,
                action: shot.action,
                audioNote: shot.audioNote || BREAKDOWN_AUDIO_NOT_ANALYZED,
                keyframeRef: shot.frameDataUrl,
            };
            return { ...base, keyframeEmbedded: Boolean(shot.frameDataUrl?.startsWith("data:image/")), prompt: buildShotMaterialPrompt(base) };
        }),
    );
}

/** 分镜镜像 → 素材包（关键帧引用产物节点；thumbnailDataUrl 有则内嵌）。 */
export function buildMaterialPackFromStoryboard(
    title: string,
    shots: readonly StoryboardShotMirror[],
    thumbnailDataUrlByShotNo?: ReadonlyMap<number, string>,
): BreakdownMaterialPack {
    return finishPack(
        title,
        "storyboard",
        shots.map((shot) => {
            const thumbnail = thumbnailDataUrlByShotNo?.get(shot.no);
            const base: Omit<MaterialPackShot, "prompt" | "keyframeEmbedded"> = {
                no: shot.no,
                title: shot.title,
                shotSize: shot.shotSize,
                durationSec: shot.duration,
                composition: shot.composition,
                narrative: shot.narrative,
                cameraMovement: shot.cameraMovement,
                action: shot.action,
                audioNote: shot.audioNote || BREAKDOWN_AUDIO_NOT_ANALYZED,
                keyframeRef: thumbnail || shot.imageNodeId || shot.videoNodeId,
            };
            return { ...base, keyframeEmbedded: Boolean(thumbnail?.startsWith("data:image/")), prompt: shot.motionPrompt?.trim() || buildShotMaterialPrompt(base) };
        }),
    );
}

const cell = (value?: string | number) => (value === undefined || value === "" ? "—" : String(value).replace(/\|/g, "\\|").replace(/\n/g, " "));

/** 素材包 Markdown：分镜表 + 逐镜提示词 + 关键帧（内嵌图直接渲染，仅引用标节点 id）。 */
export function buildMaterialPackMarkdown(pack: BreakdownMaterialPack): string {
    const lines: string[] = [
        `# ${pack.title} · 拉片素材包`,
        "",
        `导出时间：${pack.exportedAt} ｜ 来源：${pack.source === "breakdown" ? "参考视频拉片拆解" : "分镜表"} ｜ 共 ${pack.shotCount} 镜 ｜ 总时长 ${pack.totalDurationSec} 秒`,
        "",
        ...pack.notes.map((note) => `> ${note}`),
        "",
        "| 镜号 | 源起止 | 景别 | 内容 | 叙事 | 运镜 | 动作 | 构图 | 音频参考 | 时长 |",
        "|---|---|---|---|---|---|---|---|---|---|",
        ...pack.shots.map((shot) =>
            [
                shot.no,
                shot.sourceStartSec !== undefined && shot.sourceEndSec !== undefined ? `${formatTimecode(shot.sourceStartSec)}–${formatTimecode(shot.sourceEndSec)}` : "—",
                cell(shot.shotSize),
                cell(shot.title),
                cell(shot.narrative),
                cell(shot.cameraMovement),
                cell(shot.action),
                cell(shot.composition),
                cell(shot.audioNote),
                shot.durationSec !== undefined ? `${Number(shot.durationSec.toFixed(1))}s` : "—",
            ].join(" | "),
        ).map((row) => `| ${row} |`),
        "",
        "## 逐镜多参提示词与关键帧",
        "",
    ];
    for (const shot of pack.shots) {
        lines.push(`### 镜头 ${shot.no}${shot.title ? ` · ${shot.title}` : ""}`, "", shot.prompt || "（无提示词）", "");
        if (shot.keyframeEmbedded && shot.keyframeRef) lines.push(`![镜头${shot.no}关键帧](${shot.keyframeRef})`, "");
        else if (shot.keyframeRef) lines.push(`关键帧引用（仅节点 id，图片字节不在包内）：\`${shot.keyframeRef}\``, "");
        else lines.push("关键帧：无", "");
    }
    return lines.join("\n");
}

function safeBase(title: string): string {
    return (title.trim() || "未命名拉片").replace(/[\\/:*?"<>|]/g, "_");
}

/** 真生成并下载素材包文件（JSON 或 Markdown），返回文件名供 UI 显形。 */
export function downloadMaterialPack(pack: BreakdownMaterialPack, format: "json" | "markdown"): string {
    const filename = `${safeBase(pack.title)}-拉片素材包.${format === "json" ? "json" : "md"}`;
    const content = format === "json" ? JSON.stringify(pack, null, 2) : buildMaterialPackMarkdown(pack);
    saveAs(new Blob([content], { type: format === "json" ? "application/json;charset=utf-8" : "text/markdown;charset=utf-8" }), filename);
    return filename;
}
