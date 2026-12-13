import { saveAs } from "file-saver";

import { createZip } from "@/lib/zip";
import { getMediaBlob } from "@/services/file-storage";
import { layoutSequence, type JianyingClip, type JianyingProject, type SequenceSegment } from "./jianying-project";
import { resolveSequenceFrame } from "./sequence-frame";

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

function safeFileName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_").trim();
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

const audioFormatLines = (pad: string) => [
    `${pad}<samplecharacteristics>`,
    `${pad}  <depth>${AUDIO_DEPTH}</depth>`,
    `${pad}  <samplerate>${AUDIO_SAMPLE_RATE}</samplerate>`,
    `${pad}</samplecharacteristics>`,
];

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
        ...(file.audio
            ? ["            <audio>", ...audioFormatLines("              "), `              <channelcount>${AUDIO_CHANNEL_COUNT}</channelcount>`, "            </audio>"]
            : []),
        "          </media>",
        "        </file>",
    ];
}

function clipitemLines(id: string, segment: SequenceSegment, file: MediaFile, mediaType: "video" | "audio", fps: number): string[] {
    const start = secToFrames(segment.startSec, fps);
    const end = Math.max(start + 1, secToFrames(segment.startSec + segment.durationSec, fps));
    const out = Math.max(1, secToFrames(segment.durationSec, fps));
    return [
        `      <clipitem id="${esc(id)}">`,
        `        <name>${esc(segment.clip.title)}</name>`,
        "        <enabled>TRUE</enabled>",
        `        <duration>${end - start}</duration>`,
        ...rateLines(fps, "        "),
        `        <start>${start}</start>`,
        `        <end>${end}</end>`,
        "        <in>0</in>",
        `        <out>${out}</out>`,
        ...fileLines(file, fps),
        "        <sourcetrack>",
        `          <mediatype>${mediaType}</mediatype>`,
        ...(mediaType === "audio" ? ["          <trackindex>1</trackindex>"] : []),
        "        </sourcetrack>",
        "      </clipitem>",
    ];
}

export type PremiereXmlResult = { xml: string; missingTitles: string[] };

/**
 * 纯函数：工程 + 与 [...clips, ...audioClips] 一一对应的资源相对路径 → FCP7 xmeml XML。
 * 资源路径缺失（空串）的片段沿用既有「缺失素材清单」口径：不落轨、记入 missingTitles，
 * 其余片段按剔除后的序列重新排布（与剪映 zip 导出剔除后重建工程的口径一致），不静默丢段。
 */
export function buildPremiereXml(project: JianyingProject, resourcePaths: string[]): PremiereXmlResult {
    const fps = project.fps;
    const missingTitles: string[] = [];
    const keptMain: JianyingClip[] = [];
    const keptMainPaths: string[] = [];
    const keptAudio: JianyingClip[] = [];
    const keptAudioPaths: string[] = [];
    project.clips.forEach((clip, index) => {
        if (resourcePaths[index]) {
            keptMain.push(clip);
            keptMainPaths.push(resourcePaths[index]);
        } else missingTitles.push(clip.title);
    });
    (project.audioClips ?? []).forEach((clip, index) => {
        const path = resourcePaths[project.clips.length + index];
        if (path) {
            keptAudio.push(clip);
            keptAudioPaths.push(path);
        } else missingTitles.push(clip.title);
    });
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
            durationFrames: secToFrames(clip.durationSec, fps),
            video: clip.kind === "audio" ? undefined : { width: clip.width, height: clip.height },
            // 视频片段的 file 带音频段（自带声音走 embedded 音频轨）；图片无声、纯音频片段只有音频段。
            audio: clip.kind !== "photo",
            defined: false,
        };
        files.set(path, file);
        return file;
    };

    const videoTrack = layout.main.map((segment, index) =>
        clipitemLines(`video-clip-${index + 1}-${hash36(segment.clip.nodeId)}`, segment, fileFor(segment.clip, keptMainPaths[index]), "video", fps).join("\n"),
    );
    // 视频自带声音轨：只收视频片段（图片无声），与主序列同起止。
    const embeddedAudioTrack = layout.main
        .map((segment, index) => ({ segment, index }))
        .filter(({ segment }) => segment.clip.kind !== "photo")
        .map(({ segment, index }) =>
            clipitemLines(`audio-clip-${index + 1}-${hash36(segment.clip.nodeId)}`, segment, fileFor(segment.clip, keptMainPaths[index]), "audio", fps).join("\n"),
        );
    const audioTrack = layout.audio.map((segment, index) =>
        clipitemLines(`audio-clip-${layout.main.length + index + 1}-${hash36(segment.clip.nodeId)}`, segment, fileFor(segment.clip, keptAudioPaths[index]), "audio", fps).join("\n"),
    );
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
    return { xml, missingTitles };
}

const srtTime = (sec: number) => {
    const ms = Math.max(0, Math.round(sec * 1000));
    const pad = (value: number, width = 2) => String(value).padStart(width, "0");
    return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};

/**
 * 已对齐台词的 SRT 字幕文件（Premiere 把 .srt 作为字幕轨导入，与 ComfyReel 的 srtOf 同口径）。
 * 没有可落轨的字幕时返回空串，调用方据此不生成文件。
 */
export function buildPremiereSrt(project: JianyingProject): string {
    const subtitleByClip = new Map((project.subtitles ?? []).map((subtitle) => [subtitle.clipNodeId, subtitle.text]));
    const entries: string[] = [];
    for (const segment of layoutSequence(project).main) {
        const text = subtitleByClip.get(segment.clip.nodeId)?.trim();
        if (!text) continue;
        entries.push(`${entries.length + 1}\n${srtTime(segment.startSec)} --> ${srtTime(segment.startSec + segment.durationSec)}\n${text}\n`);
    }
    return entries.join("\n");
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
    "- 转场和带样式的标题不会带进 Premiere 工程；文字以纯字幕的形式放在 .srt 文件里。",
    "- 视频片段自带的声音在工程里是一条独立音频轨，与画面同起止；图片片段默认时长与画布导出设置一致。",
    "",
];

/**
 * 纯函数：产出 Premiere 工程包的全部文本文件（XML + 素材清单 + 说明 + 可选 SRT）。
 * 素材二进制由调用方按 resourcePaths 打进同包的 Resources/，与剪映包同构。
 */
export function buildPremierePackageFiles(
    project: JianyingProject,
    resourcePaths: string[],
): { files: { name: string; content: string }[]; missingTitles: string[] } {
    const { xml, missingTitles } = buildPremiereXml(project, resourcePaths);
    const srt = buildPremiereSrt(project);
    const base = safeFileName(project.name) || "premiere-project";
    const allClips = [...project.clips, ...(project.audioClips ?? [])];
    const manifest = {
        generatedBy: "xhcy-canvas",
        assets: allClips.map((clip, index) => ({ index, type: clip.kind ?? "video", name: clip.title, nodeId: clip.nodeId, packedPath: resourcePaths[index] ?? "" })),
    };
    const files = [
        { name: `${base}-premiere.xml`, content: xml },
        { name: "asset_manifest.json", content: JSON.stringify(manifest, null, 2) },
        { name: "README.md", content: README_LINES.join("\n") },
        ...(srt ? [{ name: `${base}.srt`, content: srt }] : []),
    ];
    return { files, missingTitles };
}

function safeResourceTitle(title: string) {
    return title.replace(/[\\/:*?"<>|]/g, "_").trim() || "clip";
}

function mediaExtension(blobType: string, clip: JianyingClip) {
    const byMime: Record<string, string> = {
        "video/mp4": "mp4",
        "video/webm": "webm",
        "video/quicktime": "mov",
        "audio/mpeg": "mp3",
        "audio/wav": "wav",
        "audio/x-wav": "wav",
        "audio/ogg": "ogg",
        "audio/mp4": "m4a",
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/webp": "webp",
        "image/gif": "gif",
    };
    if (byMime[blobType]) return byMime[blobType];
    return clip.kind === "audio" ? "mp3" : clip.kind === "photo" ? "png" : "mp4";
}

/**
 * 与 exportJianyingDraftZip 同口径的打包：按 storageKey 逐个取素材，读不到的片段剔除并回报标题；
 * 主序列全军覆没时抛错。包内布局与剪映包同构（文本文件 + Resources/ 素材），XML 里的
 * pathurl 指向包内相对占位，导入 Premiere 后按包内 README 走自带链接媒体流程。
 */
export async function exportPremierePackageZip(project: JianyingProject, fileName: string): Promise<{ exported: number; droppedTitles: string[] }> {
    if (!project.clips.length) throw new Error("没有可导出的片段");
    const keptMain: { clip: JianyingClip; blob: Blob }[] = [];
    const keptAudio: { clip: JianyingClip; blob: Blob }[] = [];
    const droppedTitles: string[] = [];
    const collect = async (clips: JianyingClip[], kept: { clip: JianyingClip; blob: Blob }[]) => {
        for (const clip of clips) {
            let blob: Blob | null = null;
            if (clip.storageKey) {
                try {
                    blob = await getMediaBlob(clip.storageKey);
                } catch {
                    blob = null;
                }
            }
            if (blob) kept.push({ clip, blob });
            else droppedTitles.push(clip.title);
        }
    };
    await collect(project.clips, keptMain);
    await collect(project.audioClips ?? [], keptAudio);
    if (!keptMain.length) {
        throw new Error(`全部主序列片段的素材都读取失败，无法导出：${droppedTitles.join("、")}`);
    }

    const keptClips = keptMain.map((item) => item.clip);
    const frame = resolveSequenceFrame(keptClips);
    const rebuilt: JianyingProject = {
        ...project,
        clips: keptClips,
        audioClips: keptAudio.map((item) => item.clip),
        width: frame.width,
        height: frame.height,
        durationSec: keptClips.reduce((sum, clip) => sum + clip.durationSec, 0),
    };
    const keptAll = [...keptMain, ...keptAudio];
    const resourcePaths = keptAll.map(
        (item, index) => `Resources/${String(index + 1).padStart(2, "0")}-${safeResourceTitle(item.clip.title)}-${hash36(item.clip.storageKey).slice(0, 6)}.${mediaExtension(item.blob.type, item.clip)}`,
    );
    const { files } = buildPremierePackageFiles(rebuilt, resourcePaths);
    const zip = await createZip([
        ...files.map((file) => ({ name: file.name, data: file.content })),
        ...keptAll.map((item, index) => ({ name: resourcePaths[index], data: item.blob })),
    ]);
    const base = safeFileName(fileName) || "premiere-project";
    saveAs(zip, `${base}-premiere.zip`);
    return { exported: keptAll.length, droppedTitles };
}
