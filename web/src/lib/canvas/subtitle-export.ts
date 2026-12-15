import { saveAs } from "file-saver";

import { layoutSequence, safeExportFileName, type ExportReportEntry, type JianyingProject } from "./jianying-project";

/**
 * SRT 字幕导出：分镜台词 cue（project.subtitles）与文本系统 subtitle 类片段
 * （project.textClips 中 kind="subtitle"）合并、按起点排序后写成标准 SRT。
 * 标题/标注/片头不是字幕，不进 SRT，逐条进报告点名（可走 FCPXML title / 剪映文本轨）。
 */

export type SubtitleCue = { startSec: number; endSec: number; text: string };

/** SRT 时间戳 HH:MM:SS,mmm（纯函数可测）。 */
export function srtTimestamp(sec: number): string {
    const ms = Math.max(0, Math.round(sec * 1000));
    const pad = (value: number, width = 2) => String(value).padStart(width, "0");
    return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

/** cue 列表 → SRT 文本；空列表返回空串，调用方据此不生成文件。 */
export function buildSrtText(cues: readonly SubtitleCue[]): string {
    const sorted = [...cues].filter((cue) => cue.text.trim() && cue.endSec > cue.startSec).sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
    return sorted.map((cue, index) => `${index + 1}\n${srtTimestamp(cue.startSec)} --> ${srtTimestamp(cue.endSec)}\n${cue.text.trim()}\n`).join("\n");
}

/**
 * 工程 → SRT：台词优先用显式 startSec/durationSec（时间线组装口径），
 * 没有显式时间时按对齐片段的排布范围（节点顺序导出口径，与既有 Premiere SRT 一致）。
 */
export function buildSubtitleSrt(project: JianyingProject): { srt: string; cueCount: number; report: ExportReportEntry[] } {
    const report: ExportReportEntry[] = [];
    const cues: SubtitleCue[] = [];
    const segmentByNode = new Map<string, { startSec: number; durationSec: number }>();
    for (const segment of layoutSequence(project).main) {
        if (!segmentByNode.has(segment.clip.nodeId)) segmentByNode.set(segment.clip.nodeId, segment);
    }
    for (const subtitle of project.subtitles ?? []) {
        if (typeof subtitle.startSec === "number" && typeof subtitle.durationSec === "number") {
            cues.push({ startSec: subtitle.startSec, endSec: subtitle.startSec + subtitle.durationSec, text: subtitle.text });
            continue;
        }
        const segment = segmentByNode.get(subtitle.clipNodeId);
        if (!segment) {
            report.push({ code: "subtitle-unaligned", message: `台词「${subtitle.text.slice(0, 20)}」对齐不到现存片段，未写入 SRT` });
            continue;
        }
        cues.push({ startSec: segment.startSec, endSec: segment.startSec + segment.durationSec, text: subtitle.text });
    }
    for (const clip of project.textClips ?? []) {
        if (clip.kind === "subtitle") {
            cues.push({ startSec: clip.startSec, endSec: clip.startSec + clip.durationSec, text: clip.text });
        } else {
            report.push({ code: "text-clip-not-subtitle", message: `文本片段「${clip.text.slice(0, 20)}」（${clip.kind}）不是字幕类，未写入 SRT` });
        }
    }
    const srt = buildSrtText(cues);
    return { srt, cueCount: srt ? cues.filter((cue) => cue.text.trim() && cue.endSec > cue.startSec).length : 0, report };
}

/**
 * 单独下载 .srt 文件（无字幕时抛错显形，不产出空文件）。
 * 报告口径与其它五格式一致：组装期报告（缺失镜台词跳过、文本错位等）在前，
 * SRT 自身报告在后——单独看 SRT 报告也不能以为无缺失。
 */
export function downloadSubtitleSrt(project: JianyingProject, fileName: string): { cueCount: number; report: ExportReportEntry[] } {
    const { srt, cueCount, report } = buildSubtitleSrt(project);
    if (!srt) throw new Error("没有可导出的字幕（分镜台词与 subtitle 类文本片段都为空）");
    const base = safeExportFileName(fileName) || "subtitles";
    saveAs(new Blob([srt], { type: "text/plain;charset=utf-8" }), base.endsWith(".srt") ? base : `${base}.srt`);
    return { cueCount, report: [...(project.exportReport ?? []), ...report] };
}
