import { saveAs } from "file-saver";

import { createZip } from "@/lib/zip";
import { collectExportMedia, layoutSequence, mapTransitionForExport, safeExportFileName, transitionDegradeReport, exportTransitionDurationSec, type ExportReportEntry, type JianyingClip, type JianyingProject } from "./jianying-project";
import { resolveSequenceFrame } from "./sequence-frame";

/**
 * FCPXML 导出（通用 NLE）：把与剪映/Premiere 同源的导出工程写成 FCPXML 1.10，
 * 供 Final Cut Pro 导入，Premiere Pro / DaVinci Resolve 亦可导入 FCPXML。
 *
 * 口径：启用段逐段 asset-clip（start=源入点、duration=有效时长）；变速用 timeMap
 * 表达（源时长→有效时长两点映射，报告注明）；音量用 adjust-volume（dB 换算），
 * 静音写 -96dB；淡入淡出在 FCPXML 无把握的结构口径，不编造、进报告降级；
 * 转场按 mapTransitionForExport 映射（pixel-dissolve 降级 Cross Dissolve 并报告），
 * 转场元素以名称引用 effect 资源（未写 uid，导入后可能需在目标软件里确认转场模板）；
 * 台词与 subtitle 类文本片段写 caption，标题/标注/片头写 title（样式/动画/变换不带，进报告）。
 * 素材 src 用包内相对占位（file://localhost/Resources/…，与 Premiere 包同口径），
 * 不编造用户机器绝对路径；导入后按包内 README 重新链接媒体。
 * 本写出器只保证文件结构，未在 Final Cut / Premiere / DaVinci 真机导入验证（HAND 项）。
 */

const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** 秒 → FCPXML rational 时间（以帧为分母，保证与帧率口径一致；纯函数可测）。 */
export function fcpxmlTime(sec: number, fps: number): string {
    const frames = Math.max(0, Math.round(sec * fps));
    return frames === 0 ? "0s" : `${frames}/${fps}s`;
}

/** 线性音量（1=原音量）→ dB 字符串；0/静音钳到 -96dB（纯函数可测）。 */
export function volumeToDb(volume: number): string {
    if (!Number.isFinite(volume) || volume <= 0) return "-96dB";
    const db = Math.round(20 * Math.log10(volume) * 10) / 10;
    return `${db}dB`;
}

type Asset = { id: string; clip: JianyingClip; path: string; durationSec: number };

export type FcpxmlResult = { xml: string; missingTitles: string[]; report: ExportReportEntry[] };

/**
 * 纯函数：工程 + 与 [...clips, ...audioClips] 一一对应的资源相对路径 → FCPXML。
 * 资源路径缺失的片段不落轨、记入 missingTitles 与报告，其余重新排布（与 Premiere 同口径）。
 */
export function buildFcpxml(project: JianyingProject, resourcePaths: string[]): FcpxmlResult {
    const fps = project.fps;
    const report: ExportReportEntry[] = [];
    const missingTitles: string[] = [];
    const keptMain: { clip: JianyingClip; path: string }[] = [];
    const keptAudio: { clip: JianyingClip; path: string }[] = [];
    project.clips.forEach((clip, index) => {
        if (resourcePaths[index]) keptMain.push({ clip, path: resourcePaths[index] });
        else {
            missingTitles.push(clip.title);
            report.push({ code: "media-unreadable", message: `「${clip.title}」素材缺失，已从 FCPXML 剔除` });
        }
    });
    (project.audioClips ?? []).forEach((clip, index) => {
        const path = resourcePaths[project.clips.length + index];
        if (path) keptAudio.push({ clip, path });
        else {
            missingTitles.push(clip.title);
            report.push({ code: "media-unreadable", message: `「${clip.title}」素材缺失，已从 FCPXML 剔除` });
        }
    });
    const kept: JianyingProject = { ...project, clips: keptMain.map((item) => item.clip), audioClips: keptAudio.map((item) => item.clip) };
    const frame = resolveSequenceFrame(kept.clips);
    const layout = layoutSequence(kept);
    report.push(...transitionDegradeReport(kept.clips, "fcpxml", "FCPXML"));

    const assets = new Map<string, Asset>();
    const assetFor = (clip: JianyingClip, path: string): Asset => {
        // asset 时长必须覆盖引用它的每个片段的源范围终点（源入点 + 源时长）；
        // 同一素材被多个分割段引用时取最大终点，否则 FCP 导入会报素材时长不足。
        const requiredSec = (clip.sourceStartSec ?? 0) + Math.max(clip.sourceDurationSec ?? 0, clip.durationSec * (clip.speed ?? 1));
        const existing = assets.get(path);
        if (existing) {
            existing.durationSec = Math.max(existing.durationSec, requiredSec);
            return existing;
        }
        const asset: Asset = { id: `r${assets.size + 2}`, clip, path, durationSec: requiredSec };
        assets.set(path, asset);
        return asset;
    };
    keptMain.forEach((item) => assetFor(item.clip, item.path));
    keptAudio.forEach((item) => assetFor(item.clip, item.path));

    const transitionNames = new Set<string>();
    layout.main.forEach((segment, index) => {
        if (!segment.clip.transitionAfter || index >= layout.main.length - 1) return;
        const { mapped } = mapTransitionForExport(segment.clip.transitionAfter, "fcpxml");
        if (mapped) transitionNames.add(mapped);
    });
    const effectIdByName = new Map<string, string>();
    let nextId = assets.size + 2;
    for (const name of transitionNames) effectIdByName.set(name, `r${nextId++}`);
    const hasTitleClips = (project.textClips ?? []).some((clip) => clip.kind !== "subtitle");
    const titleEffectId = hasTitleClips ? `r${nextId++}` : "";

    const clipChildren = (clip: JianyingClip, durationSec: number): string[] => {
        const lines: string[] = [];
        const speed = clip.speed ?? 1;
        if (speed !== 1 && clip.kind !== "photo") {
            const sourceDuration = clip.sourceDurationSec ?? durationSec * speed;
            lines.push(
                "              <timeMap>",
                '                <timept time="0s" value="0s" interp="linear"/>',
                `                <timept time="${fcpxmlTime(durationSec, fps)}" value="${fcpxmlTime(sourceDuration, fps)}" interp="linear"/>`,
                "              </timeMap>",
            );
            report.push({ code: "speed-timemap", message: `「${clip.title}」倍速 ${speed}× 以 FCPXML timeMap 表达（源时长 ${sourceDuration} 秒 → 有效时长 ${durationSec} 秒）` });
        }
        if (clip.kind !== "photo" && (clip.muted || (clip.volume !== undefined && clip.volume !== 1))) {
            lines.push(`              <adjust-volume amount="${clip.muted ? "-96dB" : volumeToDb(clip.volume ?? 1)}"/>`);
            if (clip.muted) report.push({ code: "clip-muted", message: `「${clip.title}」已静音，FCPXML 中以 -96dB 表达` });
        }
        if (clip.fadeInSec || clip.fadeOutSec) {
            report.push({ code: "fade-not-mapped", message: `「${clip.title}」淡入 ${clip.fadeInSec ?? 0} 秒 / 淡出 ${clip.fadeOutSec ?? 0} 秒未写入 FCPXML（无把握的结构口径），请在目标软件里补加` });
        }
        return lines;
    };

    const spine: string[] = [];
    layout.main.forEach((segment, index) => {
        const clip = segment.clip;
        const asset = assetFor(clip, keptMain[index].path);
        const children = clipChildren(clip, segment.durationSec);
        const attrs = [
            `ref="${asset.id}"`,
            `offset="${fcpxmlTime(segment.startSec, fps)}"`,
            `name="${esc(clip.title)}"`,
            `start="${fcpxmlTime(clip.sourceStartSec ?? 0, fps)}"`,
            `duration="${fcpxmlTime(segment.durationSec, fps)}"`,
            ...(clip.kind === "photo" ? [] : ['audioRole="dialogue"']),
        ].join(" ");
        if (children.length) spine.push(`            <asset-clip ${attrs}>`, ...children, "            </asset-clip>");
        else spine.push(`            <asset-clip ${attrs}/>`);
        if (clip.transitionAfter && index < layout.main.length - 1) {
            const { mapped } = mapTransitionForExport(clip.transitionAfter, "fcpxml");
            if (mapped) {
                const cutSec = segment.startSec + segment.durationSec;
                const durationSec = exportTransitionDurationSec(clip.transitionAfter, segment.durationSec, layout.main[index + 1].durationSec);
                spine.push(
                    `            <transition name="${esc(mapped)}" offset="${fcpxmlTime(Math.max(0, cutSec - durationSec / 2), fps)}" duration="${fcpxmlTime(durationSec, fps)}">`,
                    `              <video-filter ref="${effectIdByName.get(mapped)}" name="${esc(mapped)}"/>`,
                    "            </transition>",
                );
            }
        }
    });
    // 音频条目（独立音频 + 分离音轨）作 connected clip 挂 lane -1，与主序列同轴。
    layout.audio.forEach((segment, index) => {
        const clip = segment.clip;
        const asset = assetFor(clip, keptAudio[index].path);
        const children = clipChildren(clip, segment.durationSec);
        const attrs = [
            `ref="${asset.id}"`,
            'lane="-1"',
            `offset="${fcpxmlTime(segment.startSec, fps)}"`,
            `name="${esc(clip.title)}"`,
            `start="${fcpxmlTime(clip.sourceStartSec ?? 0, fps)}"`,
            `duration="${fcpxmlTime(segment.durationSec, fps)}"`,
            'audioRole="music"',
        ].join(" ");
        if (children.length) spine.push(`            <asset-clip ${attrs}>`, ...children, "            </asset-clip>");
        else spine.push(`            <asset-clip ${attrs}/>`);
    });
    // 台词与 subtitle 类文本片段 → caption；标题/标注/片头 → title（样式不带，逐条报告）。
    // 每条 caption/title 的 text-style-def id 必须唯一（重复 id 会让 FCP 只认第一份、样式互相覆盖）。
    let textStyleSeq = 0;
    const captionLines = (text: string, startSec: number, durationSec: number, name: string) => {
        const styleId = `ts${++textStyleSeq}`;
        return [
            `            <caption lane="1" offset="${fcpxmlTime(startSec, fps)}" name="${esc(name)}" duration="${fcpxmlTime(durationSec, fps)}" role="iTT?captionFormat=ITT.en">`,
            `              <text><text-style ref="${styleId}">${esc(text)}</text-style></text>`,
            `              <text-style-def id="${styleId}"><text-style font="Helvetica" fontSize="36" fontColor="1 1 1 1" alignment="center"/></text-style-def>`,
            "            </caption>",
        ];
    };
    const segmentByNode = new Map<string, { startSec: number; durationSec: number }>();
    for (const segment of layout.main) if (!segmentByNode.has(segment.clip.nodeId)) segmentByNode.set(segment.clip.nodeId, segment);
    for (const subtitle of project.subtitles ?? []) {
        const segment = segmentByNode.get(subtitle.clipNodeId);
        const startSec = subtitle.startSec ?? segment?.startSec;
        const durationSec = subtitle.durationSec ?? segment?.durationSec;
        if (startSec === undefined || durationSec === undefined) {
            report.push({ code: "subtitle-unaligned", message: `台词「${subtitle.text.slice(0, 20)}」对齐不到现存片段，未写入 FCPXML` });
            continue;
        }
        spine.push(...captionLines(subtitle.text, startSec, durationSec, subtitle.text.slice(0, 30)));
    }
    for (const clip of project.textClips ?? []) {
        if (clip.kind === "subtitle") {
            spine.push(...captionLines(clip.text, clip.startSec, clip.durationSec, clip.text.slice(0, 30)));
            continue;
        }
        const styleId = `ts${++textStyleSeq}`;
        spine.push(
            `            <title ref="${titleEffectId}" lane="2" offset="${fcpxmlTime(clip.startSec, fps)}" name="${esc(clip.text.slice(0, 30))}" duration="${fcpxmlTime(clip.durationSec, fps)}">`,
            `              <text><text-style ref="${styleId}">${esc(clip.text)}</text-style></text>`,
            `              <text-style-def id="${styleId}"><text-style font="Helvetica" fontSize="48" fontColor="1 1 1 1" alignment="center"/></text-style-def>`,
            "            </title>",
        );
        report.push({
            code: "text-clip-style-not-carried",
            message: `文本片段「${clip.text.slice(0, 20)}」（${clip.kind}）以 FCPXML title 导出，预设/字体/动画/变换未带入，标题模板以名称引用、导入后可能需手动指定`,
        });
    }
    if (transitionNames.size) {
        report.push({ code: "transition-effect-name-only", message: "FCPXML 转场以名称引用 effect 资源（未写 uid），导入 Final Cut / Premiere / DaVinci 后请确认转场模板是否被识别" });
    }

    const assetLines = [...assets.values()].map((asset) => {
        const clip = asset.clip;
        const src = `file://localhost/${asset.path.split("/").map(encodeURIComponent).join("/")}`;
        return `    <asset id="${asset.id}" name="${esc(asset.path.split("/").pop() || asset.path)}" src="${esc(src)}" start="0s" duration="${fcpxmlTime(asset.durationSec, fps)}" hasVideo="${clip.kind === "audio" ? 0 : 1}" hasAudio="${clip.kind === "photo" ? 0 : 1}" format="r1" videoSources="1" audioSources="1" audioChannels="2" audioRate="48000"/>`;
    });
    const effectLines = [...[...effectIdByName.entries()].map(([name, id]) => `    <effect id="${id}" name="${esc(name)}"/>`), ...(hasTitleClips ? [`    <effect id="${titleEffectId}" name="Basic Title"/>`] : [])];

    const xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<!DOCTYPE fcpxml>",
        '<fcpxml version="1.10">',
        "  <resources>",
        `    <format id="r1" name="FFVideoFormatRateUndefined" frameDuration="1/${fps}s" width="${Math.max(1, frame.width)}" height="${Math.max(1, frame.height)}"/>`,
        ...assetLines,
        ...effectLines,
        "  </resources>",
        "  <library>",
        `    <event name="${esc(project.name)}">`,
        `      <project name="${esc(project.name)}">`,
        `        <sequence format="r1" duration="${fcpxmlTime(layout.totalSec, fps)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`,
        "          <spine>",
        ...spine,
        "          </spine>",
        "        </sequence>",
        "      </project>",
        "    </event>",
        "  </library>",
        "</fcpxml>",
        "",
    ].join("\n");
    return { xml, missingTitles, report };
}

const README_LINES = [
    "# FCPXML 工程包使用说明",
    "",
    "本压缩包由星火画布导出，包含一份 FCPXML 1.10 工程文件（Final Cut Pro 原生交换格式，Premiere Pro / DaVinci Resolve 亦可导入）和 Resources/ 文件夹里的全部素材。",
    "",
    "## 导入方法",
    "",
    "1. 把整个压缩包解压成一个文件夹。",
    "2. Final Cut Pro：文件 > 导入 > XML，打开包里的 *-fcpxml.xml（.fcpxml 亦可）。Premiere / DaVinci：在媒体池/项目面板导入该 XML。",
    "3. 素材路径是包内相对占位，软件若提示媒体离线，把它重新链接到本文件夹的 Resources/ 目录。",
    "",
    "## 注意事项",
    "",
    "- 本格式未经 Final Cut / Premiere / DaVinci 真机导入验证；转场以名称引用，导入后请确认转场模板被识别，像素溶解已降级为交叉溶解。",
    "- 变速以 timeMap 表达；淡入淡出未写入，请在目标软件里补加；标题类文本的样式/动画未带入。",
    "",
];

/** 纯函数：FCPXML 工程包文本文件（XML + 素材清单 + 说明）。 */
export function buildFcpxmlPackageFiles(project: JianyingProject, resourcePaths: string[]): { files: { name: string; content: string }[]; missingTitles: string[]; report: ExportReportEntry[] } {
    const { xml, missingTitles, report } = buildFcpxml(project, resourcePaths);
    const base = safeExportFileName(project.name) || "fcpxml-project";
    const allClips = [...project.clips, ...(project.audioClips ?? [])];
    const manifest = {
        generatedBy: "xhcy-canvas",
        assets: allClips.map((clip, index) => ({ index, type: clip.kind ?? "video", name: clip.title, nodeId: clip.nodeId, packedPath: resourcePaths[index] ?? "" })),
    };
    return {
        files: [
            { name: `${base}.fcpxml`, content: xml },
            { name: "asset_manifest.json", content: JSON.stringify(manifest, null, 2) },
            { name: "README.md", content: README_LINES.join("\n") },
        ],
        missingTitles,
        report,
    };
}

/** 打包下载 FCPXML 工程包（素材收集口径与剪映/Premiere 包一致）。 */
export async function exportFcpxmlPackageZip(project: JianyingProject, fileName: string): Promise<{ exported: number; droppedTitles: string[]; report: ExportReportEntry[] }> {
    const collected = await collectExportMedia(project);
    const { files, report } = buildFcpxmlPackageFiles(collected.project, collected.resourcePaths);
    const zip = await createZip([...files.map((file) => ({ name: file.name, data: file.content })), ...collected.resourceFiles]);
    const base = safeExportFileName(fileName) || "fcpxml-project";
    saveAs(zip, `${base}-fcpxml.zip`);
    return { exported: collected.exported, droppedTitles: collected.droppedTitles, report: [...(project.exportReport ?? []), ...collected.report, ...report] };
}
