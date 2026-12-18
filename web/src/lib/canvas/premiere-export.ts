import { saveAs } from "file-saver";

import { createZip } from "@/lib/zip";
import {
    collectExportMedia,
    layoutSequence,
    mapTransitionForExport,
    safeExportFileName,
    transitionDegradeReport,
    exportTransitionDurationSec,
    type ExportReportEntry,
    type JianyingClip,
    type JianyingProject,
    type SequenceSegment,
} from "./jianying-project";
import { resolveSequenceFrame } from "./sequence-frame";
import { buildSubtitleSrt } from "./subtitle-export";

/**
 * Premiere 工程写出器：把与剪映导出同源的顺序工程（jianying-project.ts）写成
 * FCP7 xmeml XML，供 Premiere Pro「文件 > 导入」打开。
 *
 * 结构口径参照 ComfyReel (MIT, Copyright (c) 2026 Terry Jia) — src/timeline/premiere.ts 的写出器语义
 * （抄结构语义，不抄代码文本）：xmeml version="5"、project > sequence、video/audio 分轨、
 * clipitem 的 start/end/in/out 一律按帧计、file 在首次使用处全量定义、后续按 id 空引用、
 * pathurl 用 file://localhost/ 前缀 + 逐段 encodeURIComponent。
 * 与 ComfyReel 的差异：我们没有时间轴编辑模型，片段按 layoutSequence 首尾相接、in 恒为 0；
 * 视频片段自带的声音按 ComfyReel 的 embedded 口径落一条独立音频轨（图片片段无声，不落）。
 *
 * pathurl 写的是包内相对占位（file://localhost/Resources/…），不是用户机器上的绝对路径：
 * 导入后 Premiere 会提示链接媒体，把它指向解压包里的 Resources 文件夹即可（README 里有说明）。
 * ComfyReel 另发重链脚本把占位改写成本机绝对路径；本期先不发脚本，重链走 Premiere 自带流程。
 */

// FCP7 XML 音频格式常量（与 ComfyReel premiere.ts 的 audioFormat 同口径）。
const AUDIO_DEPTH = 16;
const AUDIO_SAMPLE_RATE = 48000;
const AUDIO_CHANNEL_COUNT = 2;

const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** 秒→帧：四舍五入到整帧，负数夹到 0（与 ComfyReel secToFrames 同口径）。 */
const secToFrames = (sec: number, fps: number) => Math.max(0, Math.round(sec * fps));

/** FNV-1a 32 位哈希的 base36 形式，只用来给 file / clipitem 生成稳定 id。 */
function hash36(value: string) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < value.length; i += 1) {
        hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193);
    }
    return (hash >>> 0).toString(36);
}

const rateLines = (fps: number, pad: string) => [`${pad}<rate>`, `${pad}  <timebase>${fps}</timebase>`, `${pad}  <ntsc>FALSE</ntsc>`, `${pad}</rate>`];

const videoFormatLines = (width: number, height: number, fps: number, pad: string) => [
    `${pad}<samplecharacteristics>`,
    ...rateLines(fps, `${pad}  `),
    `${pad}  <width>${Math.max(1, Math.round(width))}</width>`,
    `${pad}  <height>${Math.max(1, Math.round(height))}</height>`,
    `${pad}  <anamorphic>FALSE</anamorphic>`,
    `${pad}  <pixelaspectratio>square</pixelaspectratio>`,
    `${pad}  <fielddominance>none</fielddominance>`,
    `${pad}</samplecharacteristics>`,
];

const audioFormatLines = (pad: string) => [`${pad}<samplecharacteristics>`, `${pad}  <depth>${AUDIO_DEPTH}</depth>`, `${pad}  <samplerate>${AUDIO_SAMPLE_RATE}</samplerate>`, `${pad}</samplecharacteristics>`];

type MediaFile = {
    id: string;
    name: string;
    url: string;
    durationFrames: number;
    video?: { width: number; height: number };
    audio: boolean;
    defined: boolean;
};

function fileLines(file: MediaFile, fps: number): string[] {
    if (file.defined) return [`        <file id="${esc(file.id)}"/>`];
    file.defined = true;
    return [
        `        <file id="${esc(file.id)}">`,
        `          <name>${esc(file.name)}</name>`,
        `          <pathurl>${esc(file.url)}</pathurl>`,
        ...rateLines(fps, "          "),
        `          <duration>${file.durationFrames}</duration>`,
        "          <media>",
        ...(file.video ? ["            <video>", ...videoFormatLines(file.video.width, file.video.height, fps, "              "), "            </video>"] : []),
        ...(file.audio ? ["            <audio>", ...audioFormatLines("              "), `              <channelcount>${AUDIO_CHANNEL_COUNT}</channelcount>`, "            </audio>"] : []),
        "          </media>",
        "        </file>",
    ];
}

/** 音量/淡入淡出 → FCP7 Audio Levels filter（level 参数 + 淡化关键帧，结构推断未真机验）。 */
function audioLevelsLines(clip: JianyingClip, durationSec: number, fps: number): string[] {
    const volume = clip.volume ?? 1;
    if (volume === 1 && !clip.fadeInSec && !clip.fadeOutSec) return [];
    const totalFrames = Math.max(1, secToFrames(durationSec, fps));
    const keyframes: string[] = [];
    if (clip.fadeInSec) {
        keyframes.push(
            "            <keyframe>",
            "              <when>0</when>",
            "              <value>0</value>",
            "            </keyframe>",
            "            <keyframe>",
            `              <when>${Math.min(totalFrames, secToFrames(clip.fadeInSec, fps))}</when>`,
            `              <value>${volume}</value>`,
            "            </keyframe>",
        );
    }
    if (clip.fadeOutSec) {
        keyframes.push(
            "            <keyframe>",
            `              <when>${Math.max(0, totalFrames - secToFrames(clip.fadeOutSec, fps))}</when>`,
            `              <value>${volume}</value>`,
            "            </keyframe>",
            "            <keyframe>",
            `              <when>${totalFrames}</when>`,
            "              <value>0</value>",
            "            </keyframe>",
        );
    }
    return [
        "        <filter>",
        "          <effect>",
        "            <name>Audio Levels</name>",
        "            <effectid>audiolevels</effectid>",
        "            <effecttype>audiolevels</effecttype>",
        "            <mediatype>audio</mediatype>",
        "            <parameter>",
        "              <parameterid>level</parameterid>",
        "              <name>Level</name>",
        "              <valuemin>0</valuemin>",
        "              <valuemax>3.98107</valuemax>",
        `              <value>${volume}</value>`,
        ...keyframes,
        "            </parameter>",
        "          </effect>",
        "        </filter>",
    ];
}

function clipitemLines(id: string, segment: SequenceSegment, file: MediaFile, mediaType: "video" | "audio", fps: number): string[] {
    const clip = segment.clip;
    const start = secToFrames(segment.startSec, fps);
    const end = Math.max(start + 1, secToFrames(segment.startSec + segment.durationSec, fps));
    // 源入出点：分割段/变速都由此表达（out-in 与 end-start 之比即倍速，报告注明）。
    const inFrame = secToFrames(clip.sourceStartSec ?? 0, fps);
    const sourceFrames = Math.max(1, secToFrames(clip.sourceDurationSec ?? segment.durationSec * (clip.speed ?? 1), fps));
    return [
        `      <clipitem id="${esc(id)}">`,
        `        <name>${esc(clip.title)}</name>`,
        "        <enabled>TRUE</enabled>",
        `        <duration>${end - start}</duration>`,
        ...rateLines(fps, "        "),
        `        <start>${start}</start>`,
        `        <end>${end}</end>`,
        `        <in>${inFrame}</in>`,
        `        <out>${inFrame + sourceFrames}</out>`,
        ...fileLines(file, fps),
        "        <sourcetrack>",
        `          <mediatype>${mediaType}</mediatype>`,
        ...(mediaType === "audio" ? ["          <trackindex>1</trackindex>"] : []),
        "        </sourcetrack>",
        ...(mediaType === "audio" ? audioLevelsLines(clip, segment.durationSec, fps) : []),
        "      </clipitem>",
    ];
}

/** 转场 → FCP7 transitionitem（居中于剪辑点，时长走 exportTransitionDurationSec 口径）。先定时长帧数再居中，避免两端各自取整把时长撑大 1 帧。 */
function transitionLines(effectName: string, cutSec: number, durationSec: number, fps: number): string[] {
    const durationFrames = Math.max(1, Math.round(durationSec * fps));
    const start = Math.max(0, secToFrames(cutSec, fps) - Math.floor(durationFrames / 2));
    const end = start + durationFrames;
    return [
        "      <transitionitem>",
        `        <start>${start}</start>`,
        `        <end>${end}</end>`,
        "        <alignment>center</alignment>",
        "        <effect>",
        `          <name>${esc(effectName)}</name>`,
        `          <effectid>${esc(effectName)}</effectid>`,
        "          <effecttype>transition</effecttype>",
        "          <mediatype>video</mediatype>",
        "          <wipeaccuracy>100</wipeaccuracy>",
        "          <startratio>0</startratio>",
        "          <endratio>1</endratio>",
        "          <reverse>FALSE</reverse>",
        "        </effect>",
        "      </transitionitem>",
    ];
}

export type PremiereXmlResult = { xml: string; missingTitles: string[]; report: ExportReportEntry[] };

/**
 * 纯函数：工程 + 与 [...clips, ...audioClips] 一一对应的资源相对路径 → FCP7 xmeml XML。
 * 资源路径缺失（空串）的片段沿用既有「缺失素材清单」口径：不落轨、记入 missingTitles，
 * 其余片段按剔除后的序列重新排布（与剪映 zip 导出剔除后重建工程的口径一致），不静默丢段。
 */
export function buildPremiereXml(project: JianyingProject, resourcePaths: string[]): PremiereXmlResult {
    const fps = project.fps;
    const missingTitles: string[] = [];
    const report: ExportReportEntry[] = [];
    const keptMain: JianyingClip[] = [];
    const keptMainPaths: string[] = [];
    const keptAudio: JianyingClip[] = [];
    const keptAudioPaths: string[] = [];
    project.clips.forEach((clip, index) => {
        if (resourcePaths[index]) {
            keptMain.push(clip);
            keptMainPaths.push(resourcePaths[index]);
        } else {
            missingTitles.push(clip.title);
            report.push({ code: "media-unreadable", message: `「${clip.title}」素材缺失，已从 Premiere 工程剔除` });
        }
    });
    (project.audioClips ?? []).forEach((clip, index) => {
        const path = resourcePaths[project.clips.length + index];
        if (path) {
            keptAudio.push(clip);
            keptAudioPaths.push(path);
        } else {
            missingTitles.push(clip.title);
            report.push({ code: "media-unreadable", message: `「${clip.title}」素材缺失，已从 Premiere 工程剔除` });
        }
    });
    report.push(...transitionDegradeReport(keptMain, "premiere", "Premiere 工程"));
    for (const clip of [...keptMain, ...keptAudio]) {
        if (clip.speed && clip.speed !== 1) {
            report.push({ code: "speed-implied", message: `「${clip.title}」倍速 ${clip.speed}× 以源入出点与时间线时长之比表达，导入后请核对变速` });
        }
        if (clip.fadeInSec || clip.fadeOutSec) {
            report.push({ code: "fade-inferred", message: `「${clip.title}」淡入 ${clip.fadeInSec ?? 0} 秒 / 淡出 ${clip.fadeOutSec ?? 0} 秒以 Audio Levels 关键帧写入（推断结构，未真机验证）` });
        }
    }
    for (const clip of project.textClips ?? []) {
        if (clip.kind !== "subtitle") {
            report.push({ code: "text-clip-not-carried", message: `文本片段「${clip.text.slice(0, 20)}」（${clip.kind}）未写入 Premiere 工程（FCP7 XML 无标题轨），subtitle 类已进同包 SRT` });
        }
    }
    const kept: JianyingProject = { ...project, clips: keptMain, audioClips: keptAudio, subtitles: project.subtitles };
    // 序列画幅按剔除缺失后的现存片段现算（唯一口径），不沿用可能已过期的 project.width/height。
    const frame = resolveSequenceFrame(keptMain);
    const layout = layoutSequence(kept);

    const files = new Map<string, MediaFile>();
    const fileFor = (clip: JianyingClip, path: string): MediaFile => {
        const existing = files.get(path);
        if (existing) return existing;
        const file: MediaFile = {
            id: `file-${files.size + 1}-${hash36(clip.storageKey || path)}`,
            name: path.split("/").pop() || path,
            url: `file://localhost/${path.split("/").map(encodeURIComponent).join("/")}`,
            durationFrames: secToFrames((clip.sourceStartSec ?? 0) + (clip.sourceDurationSec ?? clip.durationSec * (clip.speed ?? 1)), fps),
            video: clip.kind === "audio" ? undefined : { width: clip.width, height: clip.height },
            // 视频片段的 file 带音频段（自带声音走 embedded 音频轨）；图片无声、纯音频片段只有音频段。
            audio: clip.kind !== "photo",
            defined: false,
        };
        files.set(path, file);
        return file;
    };

    const videoTrack: string[] = [];
    layout.main.forEach((segment, index) => {
        videoTrack.push(clipitemLines(`video-clip-${index + 1}-${hash36(segment.clip.nodeId)}`, segment, fileFor(segment.clip, keptMainPaths[index]), "video", fps).join("\n"));
        if (segment.clip.transitionAfter && index < layout.main.length - 1) {
            const { mapped } = mapTransitionForExport(segment.clip.transitionAfter, "premiere");
            if (mapped) {
                const durationSec = exportTransitionDurationSec(segment.clip.transitionAfter, segment.durationSec, layout.main[index + 1].durationSec);
                videoTrack.push(transitionLines(mapped, segment.startSec + segment.durationSec, durationSec, fps).join("\n"));
            }
        }
    });
    // 视频自带声音轨：只收视频片段（图片无声），与主序列同起止。
    for (const segment of layout.main) {
        if (segment.clip.muted && segment.clip.kind !== "photo") {
            report.push({ code: "clip-muted", message: `「${segment.clip.title}」已静音，Premiere 工程中跳过其自带声音轨片段` });
        }
    }
    const embeddedAudioTrack = layout.main
        .map((segment, index) => ({ segment, index }))
        .filter(({ segment }) => segment.clip.kind !== "photo" && !segment.clip.muted)
        .map(({ segment, index }) => clipitemLines(`audio-clip-${index + 1}-${hash36(segment.clip.nodeId)}`, segment, fileFor(segment.clip, keptMainPaths[index]), "audio", fps).join("\n"));
    const audioTrack = layout.audio.flatMap((segment, index) => {
        if (segment.clip.muted) {
            report.push({ code: "clip-muted", message: `音频「${segment.clip.title}」已静音，Premiere 工程中跳过该音频片段` });
            return [];
        }
        return [clipitemLines(`audio-clip-${layout.main.length + index + 1}-${hash36(segment.clip.nodeId)}`, segment, fileFor(segment.clip, keptAudioPaths[index]), "audio", fps).join("\n")];
    });
    const trackLines = (items: string[]) => ["          <track>", ...items, "            <enabled>TRUE</enabled>", "            <locked>FALSE</locked>", "          </track>"];

    const xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<!DOCTYPE xmeml>",
        '<xmeml version="5">',
        "  <project>",
        `    <name>${esc(`${project.name} Project`)}</name>`,
        "    <children>",
        '      <sequence id="xhcy-sequence">',
        `        <name>${esc(project.name)}</name>`,
        `        <duration>${Math.max(1, secToFrames(layout.totalSec, fps))}</duration>`,
        ...rateLines(fps, "        "),
        "        <timecode>",
        ...rateLines(fps, "          "),
        "          <string>00:00:00:00</string>",
        "          <frame>0</frame>",
        "          <displayformat>NDF</displayformat>",
        "        </timecode>",
        "        <media>",
        "          <video>",
        "            <format>",
        ...videoFormatLines(frame.width, frame.height, fps, "              "),
        "            </format>",
        ...(videoTrack.length ? trackLines(videoTrack) : []),
        "          </video>",
        "          <audio>",
        "            <format>",
        ...audioFormatLines("              "),
        "            </format>",
        ...(embeddedAudioTrack.length ? trackLines(embeddedAudioTrack) : []),
        ...(audioTrack.length ? trackLines(audioTrack) : []),
        "          </audio>",
        "        </media>",
        "      </sequence>",
        "    </children>",
        "  </project>",
        "</xmeml>",
        "",
    ].join("\n");
    return { xml, missingTitles, report };
}

/**
 * 已对齐台词 + subtitle 类文本片段的 SRT（与 subtitle-export 同一口径，不再各写一份）。
 * 没有可落轨的字幕时返回空串，调用方据此不生成文件。
 */
export function buildPremiereSrt(project: JianyingProject): string {
    return buildSubtitleSrt(project).srt;
}

const README_LINES = [
    "# Premiere 工程包使用说明",
    "",
    "本压缩包由星火画布导出，包含一份 Premiere Pro 工程文件（FCP7 XML 格式）和 Resources/ 文件夹里的全部素材（视频、图片、音频）。",
    "",
    "## 导入方法",
    "",
    "1. 把整个压缩包解压成一个文件夹（不要只挑里面的文件单独拷走）。",
    "2. 在 Premiere Pro 里选「文件 > 导入」，打开包里的 *-premiere.xml。",
    "3. XML 里的素材路径是包内相对占位，Premiere 若提示链接媒体，把它指向本文件夹的 Resources/ 目录即可一次全部链接。",
    "4. 若工程带了同名 .srt 文件，把它一并导入即为字幕轨。",
    "",
    "## 注意事项",
    "",
    "- 转场（溶解/黑场/白场/像素溶解）、分割段、变速、音量、淡入淡出、静音、分离音轨会带入；带样式的标题不会，文字以纯字幕放在 .srt 文件里。",
    "- 视频片段自带的声音在工程里是一条独立音频轨，与画面同起止；静音片段不落声音轨。",
    "",
];

/**
 * 纯函数：产出 Premiere 工程包的全部文本文件（XML + 素材清单 + 说明 + 可选 SRT）与导出报告。
 * 素材二进制由调用方按 resourcePaths 打进同包的 Resources/，与剪映包同构。
 */
export function buildPremierePackageFiles(project: JianyingProject, resourcePaths: string[]): { files: { name: string; content: string }[]; missingTitles: string[]; report: ExportReportEntry[] } {
    const { xml, missingTitles, report } = buildPremiereXml(project, resourcePaths);
    const subtitle = buildSubtitleSrt(project);
    const base = safeExportFileName(project.name) || "premiere-project";
    const allClips = [...project.clips, ...(project.audioClips ?? [])];
    const manifest = {
        generatedBy: "xhcy-canvas",
        assets: allClips.map((clip, index) => ({ index, type: clip.kind ?? "video", name: clip.title, nodeId: clip.nodeId, packedPath: resourcePaths[index] ?? "" })),
    };
    const files = [
        { name: `${base}-premiere.xml`, content: xml },
        { name: "asset_manifest.json", content: JSON.stringify(manifest, null, 2) },
        { name: "README.md", content: README_LINES.join("\n") },
        ...(subtitle.srt ? [{ name: `${base}.srt`, content: subtitle.srt }] : []),
    ];
    return { files, missingTitles, report: [...report, ...subtitle.report] };
}

/**
 * 打包下载 Premiere 工程包（素材收集走 collectExportMedia 统一口径）；
 * 主序列全军覆没时抛错。包内布局与剪映包同构，XML pathurl 指向包内相对占位。
 */
export async function exportPremierePackageZip(project: JianyingProject, fileName: string): Promise<{ exported: number; droppedTitles: string[]; report: ExportReportEntry[] }> {
    const collected = await collectExportMedia(project);
    const { files, report } = buildPremierePackageFiles(collected.project, collected.resourcePaths);
    const zip = await createZip([...files.map((file) => ({ name: file.name, data: file.content })), ...collected.resourceFiles]);
    const base = safeExportFileName(fileName) || "premiere-project";
    saveAs(zip, `${base}-premiere.zip`);
    return { exported: collected.exported, droppedTitles: collected.droppedTitles, report: [...(project.exportReport ?? []), ...collected.report, ...report] };
}
