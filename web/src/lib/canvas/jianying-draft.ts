import { saveAs } from "file-saver";

import { createZip } from "@/lib/zip";
import { getMediaBlob } from "@/services/file-storage";
import { layoutSequence, type JianyingClip, type JianyingProject } from "./jianying-project";
import { resolveSequenceFrame } from "./sequence-frame";

/**
 * 剪映草稿写出器：把顺序工程（jianying-project.ts）写成剪映草稿包
 * （draft_content.json + draft_meta_info.json + 素材），供用户解压进剪映草稿目录打开。
 *
 * Adapted from ComfyReel (MIT, Copyright (c) 2026 Terry Jia) — src/timeline/jianying.ts。
 * 取其中的单主轨路径（星火画布没有时间轴编辑模型，片段按顺序首尾相接），
 * 并按源文件同款口径补音频轨；图片片段作为 photo 素材进入视频轨（见 buildDraftContent 内注释）。
 */

// 草稿格式常量：锚定剪映专业版 5.9 的明文草稿格式逆向结果。
// 剪映将来若更换草稿格式，跟版时集中改这一处。
const DRAFT_VERSION = 360000;
const DRAFT_NEW_VERSION = "110.0.0";
const DRAFT_PLATFORM = { app_id: 3704, app_source: "lv", app_version: "5.9.0", os: "windows" };
const VIDEO_CHECK_FLAG = 63487;
// 字幕轨常量（推断，未真机验）：文本轨的组织方式参照 ComfyReel 的 jianying.ts 写出器移植到 5.9 明文格式，
// render_index 取其文本轨口径（15000 起，压在视频轨之上）；星火画布的文本节点不带样式，
// 样式取 ComfyReel 字幕默认值（白字、size = 56/7 ≈ 8、粗体、底部居中 transform y = 1 - 88/50 = -0.76），
// 均为默认值而非实测值，与照片素材字段同等级对待，真机验证前不算已验证。
const TEXT_TRACK_RENDER_INDEX = 15000;
const SUBTITLE_TEXT_SIZE = 8;
const SUBTITLE_TRANSFORM_Y = -0.76;

const us = (sec: number) => Math.max(0, Math.round(sec * 1e6));
const guid = () => crypto.randomUUID().toUpperCase();
const range = (start: number, duration: number) => ({ start: us(start), duration: us(duration) });

/** 与源文件 clip() 的默认值一致：不缩放、不位移、不翻转。 */
const identityClip = () => ({
    alpha: 1,
    flip: { horizontal: false, vertical: false },
    rotation: 0,
    scale: { x: 1, y: 1 },
    transform: { x: 0, y: 0 },
});

function segmentBase(id: string, materialId: string, target: { start: number; duration: number }, render: number) {
    return {
        id,
        material_id: materialId,
        target_timerange: target,
        render_index: render,
        track_render_index: render,
        track_attribute: 0,
        visible: true,
        reverse: false,
        common_keyframes: [],
        keyframe_refs: [],
        enable_adjust: true,
        enable_color_curves: true,
        enable_color_wheels: true,
        enable_lut: true,
        enable_color_correct_adjust: false,
        enable_color_match_adjust: false,
        enable_smart_color_adjust: false,
    };
}

/** 字幕文本素材（推断，未真机验）：字段组织参照 ComfyReel jianying.ts 的 textMaterial，样式为默认值。 */
function textMaterial(text: string) {
    const content = {
        text,
        styles: [
            {
                fill: { alpha: 1, content: { render_type: "solid", solid: { alpha: 1, color: [1, 1, 1] } } },
                range: [0, Array.from(text).length],
                size: SUBTITLE_TEXT_SIZE,
                bold: true,
                italic: false,
                underline: false,
            },
        ],
    };
    return {
        id: guid(),
        type: "text",
        content: JSON.stringify(content),
        alignment: 1,
        typesetting: 0,
        letter_spacing: 0,
        line_spacing: 0.02,
        line_feed: 1,
        line_max_width: 1,
        force_apply_line_max_width: false,
        check_flag: 7,
        global_alpha: 1,
    };
}

function buildDraftContent(project: JianyingProject, resourcePaths: string[]) {
    // 片段排布走与 Premiere 写出器共用的 layoutSequence（jianying-project.ts），不在此另算游标。
    const layout = layoutSequence(project);
    // resourcePaths 与 [...clips, ...audioClips] 一一对应，音频路径从 clips.length 起。
    const videos: object[] = [];
    const audios: object[] = [];
    const speeds: object[] = [];
    const segments: object[] = [];
    layout.main.forEach((segment, index) => {
        const clip = segment.clip;
        const materialId = guid();
        videos.push({
            id: materialId,
            // 图片片段在 5.9 明文格式里与视频素材同结构、仅 type 为 "photo"（源文件未覆盖图片路径，此处按 video 素材结构推断）。
            type: clip.kind === "photo" ? "photo" : "video",
            path: resourcePaths[index],
            material_name: clip.title,
            duration: us(clip.durationSec),
            width: clip.width,
            height: clip.height,
            category_name: "local",
            check_flag: VIDEO_CHECK_FLAG,
            crop_ratio: "free",
            crop_scale: 1,
            crop: { upper_left_x: 0, upper_left_y: 0, upper_right_x: 1, upper_right_y: 0, lower_left_x: 0, lower_left_y: 1, lower_right_x: 1, lower_right_y: 1 },
            local_material_id: "",
            media_path: "",
        });
        const speed = { id: guid(), type: "speed", mode: 0, speed: 1, curve_speed: null };
        speeds.push(speed);
        segments.push({
            ...segmentBase(guid(), materialId, range(segment.startSec, segment.durationSec), 0),
            source_timerange: range(0, clip.durationSec),
            speed: 1,
            volume: 1,
            last_nonzero_volume: 1,
            extra_material_refs: [speed.id],
            is_tone_modify: false,
            clip: identityClip(),
            uniform_scale: { on: true, value: 1 },
            hdr_settings: { intensity: 1, mode: 1, nits: 1000 },
        });
    });

    // 音频轨：片段从 0 依次排布。素材与片段字段与源文件 jianying.ts 的音频路径同款
    // （extract_music 素材、片段无画面变换 clip/uniform_scale/hdr_settings 均为 null）。
    const audioSegments: object[] = [];
    layout.audio.forEach((segment, index) => {
        const clip = segment.clip;
        const materialId = guid();
        audios.push({
            id: materialId,
            type: "extract_music",
            path: resourcePaths[project.clips.length + index],
            name: clip.title,
            duration: us(clip.durationSec),
            category_name: "local",
            check_flag: 1,
            local_material_id: materialId,
            music_id: materialId,
            wave_points: [],
        });
        const speed = { id: guid(), type: "speed", mode: 0, speed: 1, curve_speed: null };
        speeds.push(speed);
        audioSegments.push({
            ...segmentBase(guid(), materialId, range(segment.startSec, segment.durationSec), 0),
            source_timerange: range(0, clip.durationSec),
            speed: 1,
            volume: 1,
            last_nonzero_volume: 1,
            extra_material_refs: [speed.id],
            is_tone_modify: false,
            clip: null,
            uniform_scale: null,
            hdr_settings: null,
        });
    });

    // 字幕轨（推断，未真机验）：台词已在 buildJianyingProject 里对齐到主序列片段（project.subtitles），
    // 这里按片段的 target 范围逐段落轨；对齐不到任何现存片段的字幕不落轨（计数在 project.unalignedSubtitleCount）。
    // 结构参照 ComfyReel jianying.ts 的文本轨：text 素材 + type "text" 轨道，片段无 source_timerange、无 hdr_settings。
    const texts: object[] = [];
    const textSegments: object[] = [];
    const subtitleByClip = new Map((project.subtitles ?? []).map((subtitle) => [subtitle.clipNodeId, subtitle.text]));
    for (const segment of layout.main) {
        const text = subtitleByClip.get(segment.clip.nodeId);
        if (!text) continue;
        const material = textMaterial(text);
        texts.push(material);
        textSegments.push({
            ...segmentBase(guid(), material.id, range(segment.startSec, segment.durationSec), TEXT_TRACK_RENDER_INDEX),
            source_timerange: null,
            speed: 1,
            volume: 1,
            last_nonzero_volume: 1,
            extra_material_refs: [],
            is_tone_modify: false,
            clip: { ...identityClip(), transform: { x: 0, y: SUBTITLE_TRANSFORM_Y } },
            uniform_scale: { on: true, value: 1 },
        });
    }

    const tracks: object[] = [{ id: guid(), type: "video", attribute: 0, flag: 0, is_default_name: true, name: "", segments }];
    if (audioSegments.length) {
        tracks.push({ id: guid(), type: "audio", attribute: 0, flag: 0, is_default_name: true, name: "", segments: audioSegments });
    }
    if (textSegments.length) {
        tracks.push({ id: guid(), type: "text", attribute: 0, flag: 0, is_default_name: true, name: "", segments: textSegments });
    }

    return {
        id: guid(),
        name: project.name,
        duration: us(layout.totalSec),
        fps: project.fps,
        version: DRAFT_VERSION,
        new_version: DRAFT_NEW_VERSION,
        source: "default",
        color_space: 0,
        // 画幅按现存主序列片段现算（唯一口径），不信任调用方传入的 project.width/height 是否已过期。
        canvas_config: { ...resolveSequenceFrame(project.clips), ratio: "original" },
        platform: DRAFT_PLATFORM,
        last_modified_platform: DRAFT_PLATFORM,
        config: { maintrack_adsorb: true, video_mute: false, subtitle_sync: true, lyrics_sync: true, material_save_mode: 0, attachment_info: [] },
        keyframes: { adjusts: [], audios: [], effects: [], filters: [], handwrites: [], stickers: [], texts: [], videos: [] },
        keyframe_graph_list: [],
        relationships: [],
        free_render_index_mode_on: false,
        render_index_track_mode_on: false,
        create_time: 0,
        update_time: 0,
        materials: {
            videos,
            audios,
            texts,
            speeds,
            canvases: [],
            transitions: [],
            material_animations: [],
            sound_channel_mappings: [],
            audio_fades: [],
            effects: [],
            video_effects: [],
            beats: [],
            stickers: [],
            text_templates: [],
            placeholders: [],
            masks: [],
            images: [],
            tail_leaders: [],
            audio_effects: [],
            drafts: [],
            flowers: [],
            handwrites: [],
        },
        tracks,
    };
}

function buildDraftMeta(project: JianyingProject, resourcePaths: string[], draftDurationUs: number) {
    // 与源文件一致：now 用微秒计，create_time / import_time 再换算回秒。
    const now = Date.now() * 1000;
    const audioClips = project.audioClips ?? [];
    // 与源文件一致：本地素材都进 type 0 组，metetype 区分 video / photo / music（音频）。
    const localEntries = [
        ...project.clips.map((clip, index) => ({
            id: guid(),
            file_Path: resourcePaths[index],
            extra_info: clip.title,
            metetype: clip.kind === "photo" ? "photo" : "video",
            duration: us(clip.durationSec),
            width: clip.width,
            height: clip.height,
            create_time: Math.floor(now / 1e6),
            import_time: Math.floor(now / 1e6),
        })),
        ...audioClips.map((clip, index) => ({
            id: guid(),
            file_Path: resourcePaths[project.clips.length + index],
            extra_info: clip.title,
            metetype: "music",
            duration: us(clip.durationSec),
            width: 0,
            height: 0,
            create_time: Math.floor(now / 1e6),
            import_time: Math.floor(now / 1e6),
        })),
    ];
    return {
        draft_id: guid(),
        draft_name: safeFileName(project.name),
        draft_fold_path: "",
        draft_root_path: "",
        draft_removable_storage_device: "",
        draft_cover: "",
        tm_draft_create: now,
        tm_draft_modified: now,
        tm_duration: draftDurationUs,
        draft_timeline_materials_size_: 0,
        draft_materials: [{ type: 0, value: localEntries }, ...[1, 2, 3, 6, 7, 8].map((type) => ({ type, value: [] as object[] }))],
    };
}

const README_LINES = [
    "# 剪映草稿包使用说明",
    "",
    "本压缩包由星火画布导出，包含一份剪映草稿（draft_content.json、draft_meta_info.json）和 Resources/ 文件夹里的全部素材（视频、图片、音频）。",
    "",
    "## 导入方法",
    "",
    "1. 把整个压缩包解压成一个文件夹（不要只挑里面的文件单独拷走）。",
    "2. 把这个文件夹放进剪映的草稿目录（剪映专业版可在设置里查看「草稿位置」）。",
    "3. 重启剪映或刷新草稿列表，在草稿里打开本工程即可。",
    "",
    "## 注意事项",
    "",
    "- 草稿里素材用的是相对路径（Resources/…），必须整包解压、整包搬运；只拷 draft_content.json 一个文件，素材会全部丢失。",
    "- 如果打开后素材标红（未找到），点标红的素材，按路径重新链接到本文件夹 Resources/ 里对应的文件即可。",
    "- 转场不会带进剪映草稿，请在剪映里添加；音频节点会作为独立音频轨带入，从头依次排布。",
    "- 与镜头对齐的文本节点会作为字幕轨带入（连线优先、顺序兜底）；没对齐上的文本不会带入。字幕轨为推断格式、未经真机验证，若显示异常可在剪映里删掉该轨，不影响其它轨道。",
    "- 草稿格式锚定剪映专业版 5.9 的明文格式，新版剪映打开时会自动迁移；若无法打开，请升级剪映后重试。",
    "",
];

/**
 * 纯函数：由工程 + 与 [...clips, ...audioClips] 一一对应的资源相对路径，产出草稿包的四个文本文件。
 */
export function buildJianyingDraftFiles(project: JianyingProject, resourcePaths: string[]): { name: string; content: string }[] {
    const draft = buildDraftContent(project, resourcePaths);
    const meta = buildDraftMeta(project, resourcePaths, draft.duration);
    const allClips = [...project.clips, ...(project.audioClips ?? [])];
    const manifest = {
        generatedBy: "xhcy-canvas",
        assets: allClips.map((clip, index) => ({ index, type: clip.kind ?? "video", name: clip.title, nodeId: clip.nodeId, packedPath: resourcePaths[index] })),
    };
    return [
        { name: "draft_content.json", content: JSON.stringify(draft) },
        { name: "draft_meta_info.json", content: JSON.stringify(meta) },
        { name: "asset_manifest.json", content: JSON.stringify(manifest, null, 2) },
        { name: "README.md", content: README_LINES.join("\n") },
    ];
}

function safeFileName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_").trim();
}

function safeResourceTitle(title: string) {
    return safeFileName(title).replace(/\s+/g, "_").slice(0, 40) || "clip";
}

/** FNV-1a 32 位哈希（与 ComfyReel pack() 的素材命名同款思路），取十六进制前 6 位做短指纹。 */
function fnv1a(value: string) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < value.length; i += 1) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

function videoExtension(mimeType: string) {
    if (mimeType.includes("webm")) return "webm";
    if (mimeType.includes("quicktime")) return "mov";
    return "mp4";
}

function audioExtension(mimeType: string) {
    if (mimeType.includes("wav")) return "wav";
    if (mimeType.includes("mp4") || mimeType.includes("m4a")) return "m4a";
    if (mimeType.includes("ogg")) return "ogg";
    return "mp3";
}

function imageExtension(mimeType: string) {
    if (mimeType.includes("jpeg")) return "jpg";
    if (mimeType.includes("webp")) return "webp";
    if (mimeType.includes("gif")) return "gif";
    return "png";
}

function resourceExtension(clip: JianyingClip, mimeType: string) {
    if (clip.kind === "audio") return audioExtension(mimeType);
    if (clip.kind === "photo") return imageExtension(mimeType);
    return videoExtension(mimeType);
}

/**
 * 取齐素材字节并打包下载。取不到字节的片段会被剔除（记入 droppedTitles），
 * 剩余片段按新顺序重建工程与资源序号后再写草稿，保证时间轴与素材一一对应。
 * 全部主序列片段失败时抛错，不产出空包。
 */
export async function exportJianyingDraftZip(project: JianyingProject, fileName: string): Promise<{ exported: number; droppedTitles: string[] }> {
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
    const keptAudioClips = keptAudio.map((item) => item.clip);
    const frame = resolveSequenceFrame(keptClips);
    const rebuilt: JianyingProject = {
        ...project,
        clips: keptClips,
        audioClips: keptAudioClips,
        width: frame.width,
        height: frame.height,
        durationSec: keptClips.reduce((sum, clip) => sum + clip.durationSec, 0),
    };
    const keptAll = [...keptMain, ...keptAudio];
    const resourcePaths = keptAll.map(
        (item, index) => `Resources/${String(index + 1).padStart(2, "0")}-${safeResourceTitle(item.clip.title)}-${fnv1a(item.clip.storageKey).slice(0, 6)}.${resourceExtension(item.clip, item.blob.type)}`,
    );
    const draftFiles = buildJianyingDraftFiles(rebuilt, resourcePaths).map((file) => ({ name: file.name, data: file.content }));
    const resourceFiles = keptAll.map((item, index) => ({ name: resourcePaths[index], data: item.blob }));
    const zip = await createZip([...draftFiles, ...resourceFiles]);
    const downloadName = safeFileName(fileName) || "jianying-draft";
    saveAs(zip, downloadName.endsWith(".zip") ? downloadName : `${downloadName}.zip`);
    return { exported: keptAll.length, droppedTitles };
}
