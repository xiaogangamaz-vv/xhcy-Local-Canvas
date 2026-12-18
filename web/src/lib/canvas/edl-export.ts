import { saveAs } from "file-saver";

import { createZip } from "@/lib/zip";
import { collectExportMedia, layoutSequence, mapTransitionForExport, safeExportFileName, transitionDegradeReport, exportTransitionDurationSec, type ExportReportEntry, type JianyingClip, type JianyingProject } from "./jianying-project";

/**
 * EDL 导出（CMX3600）：视频段事件表（源入出/记录入出时间码）、转场 C/D 标记与
 * 溶解时长（帧）、音频通道标记（视频自带声 VA、独立/分离音频 A/A2）。
 * EDL 表达不了音量/淡入淡出/文本样式：逐条进报告，不静默丢弃；
 * 变速以源范围与记录范围之比隐含表达并在报告注明；字幕请另导 SRT。
 * Reel 名取包内素材文件名（去扩展名、大写、限长），不编造绝对路径。
 * 本写出器只保证文件结构，未在目标软件真机导入验证（HAND 项）。
 */

/** 帧数 → CMX 时间码 HH:MM:SS:FF（非丢帧，纯函数可测）。 */
export function framesToTimecode(frames: number, fps: number): string {
    const total = Math.max(0, Math.round(frames));
    const pad = (value: number) => String(value).padStart(2, "0");
    const ff = total % fps;
    const seconds = Math.floor(total / fps);
    return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}:${pad(ff)}`;
}

/** 秒 → CMX 时间码（先四舍五入到整帧，纯函数可测）。 */
export function secondsToTimecode(sec: number, fps: number): string {
    return framesToTimecode(Math.round(sec * fps), fps);
}

/** 素材路径 → EDL reel 名（文件名去扩展名、大写、非字母数字转下划线、限 32 字符）。 */
export function edlReelName(resourcePath: string): string {
    const base = (resourcePath.split("/").pop() || resourcePath).replace(/\.[^.]+$/, "");
    return (
        base
            .toUpperCase()
            .replace(/[^A-Z0-9_]/g, "_")
            .slice(0, 32) || "REEL"
    );
}

export type EdlResult = { edl: string; missingTitles: string[]; report: ExportReportEntry[] };

/**
 * 纯函数：工程 + 与 [...clips, ...audioClips] 一一对应的资源相对路径 → CMX3600 EDL。
 * 资源路径缺失的片段不落事件、记入 missingTitles 与报告，其余重新排布。
 */
export function buildEdl(project: JianyingProject, resourcePaths: string[]): EdlResult {
    const fps = project.fps;
    const report: ExportReportEntry[] = [];
    const missingTitles: string[] = [];
    const keptMain: { clip: JianyingClip; path: string }[] = [];
    const keptAudio: { clip: JianyingClip; path: string }[] = [];
    project.clips.forEach((clip, index) => {
        if (resourcePaths[index]) keptMain.push({ clip, path: resourcePaths[index] });
        else {
            missingTitles.push(clip.title);
            report.push({ code: "media-unreadable", message: `「${clip.title}」素材缺失，已从 EDL 剔除` });
        }
    });
    (project.audioClips ?? []).forEach((clip, index) => {
        const path = resourcePaths[project.clips.length + index];
        if (path) keptAudio.push({ clip, path });
        else {
            missingTitles.push(clip.title);
            report.push({ code: "media-unreadable", message: `「${clip.title}」素材缺失，已从 EDL 剔除` });
        }
    });
    const kept: JianyingProject = { ...project, clips: keptMain.map((item) => item.clip), audioClips: keptAudio.map((item) => item.clip) };
    const layout = layoutSequence(kept);
    report.push(...transitionDegradeReport(kept.clips, "edl", "EDL"));

    const lines: string[] = [`TITLE: ${project.name}`, "FCM: NON-DROP FRAME", ""];
    let eventNo = 0;
    const eventLine = (reel: string, channel: string, transition: string, sourceIn: number, sourceOut: number, recordIn: number, recordOut: number) => {
        eventNo += 1;
        const num = String(eventNo).padStart(3, "0");
        lines.push(`${num}  ${reel.padEnd(32)} ${channel.padEnd(4)} ${transition.padEnd(8)} ${secondsToTimecode(sourceIn, fps)} ${secondsToTimecode(sourceOut, fps)} ${secondsToTimecode(recordIn, fps)} ${secondsToTimecode(recordOut, fps)}`);
    };
    const clipNotes = (clip: JianyingClip, path: string) => {
        lines.push(`* FROM CLIP NAME: ${clip.title}`, `* SOURCE FILE: ${path}`);
        if (clip.speed && clip.speed !== 1) {
            report.push({ code: "speed-implied", message: `「${clip.title}」倍速 ${clip.speed}× 在 EDL 中以源范围与记录范围之比隐含表达，导入后请核对变速是否被识别` });
            lines.push(`* SPEED: ${clip.speed}x`);
        }
        if (clip.muted) report.push({ code: "clip-muted", message: `「${clip.title}」已静音，EDL 中以无音频通道标记表达` });
        if (clip.volume !== undefined && clip.volume !== 1 && !clip.muted) {
            report.push({ code: "volume-not-mapped", message: `「${clip.title}」音量 ${clip.volume} 未写入 EDL（格式无音量字段）` });
        }
        if (clip.fadeInSec || clip.fadeOutSec) {
            report.push({ code: "fade-not-mapped", message: `「${clip.title}」淡入 ${clip.fadeInSec ?? 0} 秒 / 淡出 ${clip.fadeOutSec ?? 0} 秒未写入 EDL（格式无淡化字段）` });
        }
    };

    layout.main.forEach((segment, index) => {
        const clip = segment.clip;
        const path = keptMain[index].path;
        const sourceIn = clip.sourceStartSec ?? 0;
        const sourceOut = sourceIn + (clip.sourceDurationSec ?? segment.durationSec * (clip.speed ?? 1));
        // 转场挂在前一片段的 transitionAfter 上，落到本事件的 D 标记（溶解时长为帧数）。
        const prev = index > 0 ? layout.main[index - 1].clip : undefined;
        const mapped = prev?.transitionAfter ? mapTransitionForExport(prev.transitionAfter, "edl") : { mapped: null, degraded: false };
        // 溶解帧数与预览/MP4 同口径：0.5 秒钳到相邻较短段一半，不再固定 0.5 秒。
        const dissolveFrames = prev?.transitionAfter ? Math.max(1, Math.round(exportTransitionDurationSec(prev.transitionAfter, layout.main[index - 1].durationSec, segment.durationSec) * fps)) : 0;
        const transition = mapped.mapped === "D" ? `D ${String(dissolveFrames).padStart(3, "0")}` : "C";
        if (mapped.mapped === "D") {
            lines.push(`* TRANSITION: DISSOLVE ${dissolveFrames} FRAMES AT CUT (handles not extended)`);
        }
        const channel = clip.kind === "photo" || clip.muted ? "V" : "VA";
        eventLine(edlReelName(path), channel, transition, sourceIn, sourceOut, segment.startSec, segment.startSec + segment.durationSec);
        clipNotes(clip, path);
        lines.push("");
    });
    layout.audio.forEach((segment, index) => {
        const clip = segment.clip;
        if (clip.muted) {
            report.push({ code: "clip-muted", message: `音频「${clip.title}」已静音，EDL 中跳过该音频事件` });
            return;
        }
        const path = keptAudio[index].path;
        const sourceIn = clip.sourceStartSec ?? 0;
        const sourceOut = sourceIn + (clip.sourceDurationSec ?? segment.durationSec * (clip.speed ?? 1));
        eventLine(edlReelName(path), index % 2 === 0 ? "A" : "A2", "C", sourceIn, sourceOut, segment.startSec, segment.startSec + segment.durationSec);
        clipNotes(clip, path);
        lines.push("");
    });
    if (project.subtitles?.length) {
        report.push({ code: "subtitles-not-in-edl", message: `${project.subtitles.length} 条分镜台词未写入 EDL（格式无字幕轨），请另导 SRT 字幕文件` });
    }
    for (const clip of project.textClips ?? []) {
        report.push({ code: "text-clip-not-in-edl", message: `文本片段「${clip.text.slice(0, 20)}」（${clip.kind}）未写入 EDL（格式无文本轨）` });
    }
    return { edl: lines.join("\n"), missingTitles, report };
}

const README_LINES = [
    "# EDL 工程包使用说明",
    "",
    "本压缩包由星火画布导出，包含一份 CMX3600 EDL 事件表和 Resources/ 文件夹里的全部素材。",
    "",
    "## 导入方法",
    "",
    "1. 把整个压缩包解压成一个文件夹，先把 Resources/ 里的素材导入目标软件的媒体池。",
    "2. 导入 *-edl.edl，软件按 reel 名（素材文件名）与时间码重建时间线；媒体离线时重新链接到 Resources/。",
    "",
    "## 注意事项",
    "",
    "- EDL 只有剪辑点与溶解标记：音量、淡入淡出、字幕、文本样式都不在其中（字幕请另导 SRT）。",
    "- 黑场/白场/像素溶解已降级为溶解标记；变速以源/记录范围之比隐含，导入后请核对。",
    "- 本格式未经目标软件真机导入验证。",
    "",
];

/** 纯函数：EDL 工程包文本文件（EDL + 素材清单 + 说明）。 */
export function buildEdlPackageFiles(project: JianyingProject, resourcePaths: string[]): { files: { name: string; content: string }[]; missingTitles: string[]; report: ExportReportEntry[] } {
    const { edl, missingTitles, report } = buildEdl(project, resourcePaths);
    const base = safeExportFileName(project.name) || "edl-project";
    const allClips = [...project.clips, ...(project.audioClips ?? [])];
    const manifest = {
        generatedBy: "xhcy-canvas",
        assets: allClips.map((clip, index) => ({ index, type: clip.kind ?? "video", name: clip.title, nodeId: clip.nodeId, packedPath: resourcePaths[index] ?? "" })),
    };
    return {
        files: [
            { name: `${base}.edl`, content: edl },
            { name: "asset_manifest.json", content: JSON.stringify(manifest, null, 2) },
            { name: "README.md", content: README_LINES.join("\n") },
        ],
        missingTitles,
        report,
    };
}

/** 打包下载 EDL 工程包（素材收集口径与剪映/Premiere 包一致）。 */
export async function exportEdlPackageZip(project: JianyingProject, fileName: string): Promise<{ exported: number; droppedTitles: string[]; report: ExportReportEntry[] }> {
    const collected = await collectExportMedia(project);
    const { files, report } = buildEdlPackageFiles(collected.project, collected.resourcePaths);
    const zip = await createZip([...files.map((file) => ({ name: file.name, data: file.content })), ...collected.resourceFiles]);
    const base = safeExportFileName(fileName) || "edl-project";
    saveAs(zip, `${base}-edl.zip`);
    return { exported: collected.exported, droppedTitles: collected.droppedTitles, report: [...(project.exportReport ?? []), ...collected.report, ...report] };
}
