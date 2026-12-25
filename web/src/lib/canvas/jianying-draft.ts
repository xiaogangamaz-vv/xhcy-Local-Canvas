import { saveAs } from "file-saver";

import { createZip } from "@/lib/zip";
import { collectExportMedia, layoutSequence, safeExportFileName, transitionDegradeReport, validateExportSourceRanges, type ExportReportEntry, type JianyingClip, type JianyingProject } from "./jianying-project";
import { resolveSequenceFrame } from "./sequence-frame";
import type { DeliveryManifest } from "./delivery-manifest";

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
/** 素材时长唯一口径：源范围终点（源入点 + 源时长）。draft_content materials 与 draft_meta_info 必须同值，不得一处写有效时长。 */
const materialDurationUs = (clip: JianyingClip) => us((clip.sourceStartSec ?? 0) + (clip.sourceDurationSec ?? clip.durationSec * (clip.speed ?? 1)));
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
    const audioFades: object[] = [];
    const segments: object[] = [];
    // 片段编辑映射：变速进 speed 素材与 segment.speed，音量/静音进 segment.volume，
    // 源范围进 source_timerange（分割段逐段成 clip），淡入淡出进 audio_fades 素材
    // （字段组织参照公开草稿格式的 audio_fade 结构推断，未真机验，报告里明示）。
    const editRefs = (clip: JianyingClip) => {
        const speed = { id: guid(), type: "speed", mode: 0, speed: clip.speed ?? 1, curve_speed: null };
        speeds.push(speed);
        const refs = [speed.id];
        if (clip.fadeInSec || clip.fadeOutSec) {
            const fade = { id: guid(), type: "audio_fade", fade_in_duration: us(clip.fadeInSec ?? 0), fade_out_duration: us(clip.fadeOutSec ?? 0) };
            audioFades.push(fade);
            refs.push(fade.id);
        }
        return refs;
    };
    const sourceRange = (clip: JianyingClip) => range(clip.sourceStartSec ?? 0, clip.sourceDurationSec ?? clip.durationSec * (clip.speed ?? 1));
    layout.main.forEach((segment, index) => {
        const clip = segment.clip;
        const materialId = guid();
        videos.push({
            id: materialId,
            // 图片片段在 5.9 明文格式里与视频素材同结构、仅 type 为 "photo"（源文件未覆盖图片路径，此处按 video 素材结构推断）。
            type: clip.kind === "photo" ? "photo" : "video",
            path: resourcePaths[index],
            material_name: clip.title,
            duration: materialDurationUs(clip),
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
        segments.push({
            ...segmentBase(guid(), materialId, range(segment.startSec, segment.durationSec), 0),
            source_timerange: sourceRange(clip),
            speed: clip.speed ?? 1,
            volume: clip.muted ? 0 : (clip.volume ?? 1),
            last_nonzero_volume: clip.volume || 1,
            extra_material_refs: editRefs(clip),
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
            duration: materialDurationUs(clip),
            category_name: "local",
            check_flag: 1,
            local_material_id: materialId,
            music_id: materialId,
            wave_points: [],
        });
        audioSegments.push({
            ...segmentBase(guid(), materialId, range(segment.startSec, segment.durationSec), 0),
            source_timerange: sourceRange(clip),
            speed: clip.speed ?? 1,
            volume: clip.muted ? 0 : (clip.volume ?? 1),
            last_nonzero_volume: clip.volume || 1,
            extra_material_refs: editRefs(clip),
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
    const pushTextSegment = (text: string, startSec: number, durationSec: number, transformY: number) => {
        const material = textMaterial(text);
        texts.push(material);
        textSegments.push({
            ...segmentBase(guid(), material.id, range(startSec, durationSec), TEXT_TRACK_RENDER_INDEX),
            source_timerange: null,
            speed: 1,
            volume: 1,
            last_nonzero_volume: 1,
            extra_material_refs: [],
            is_tone_modify: false,
            clip: { ...identityClip(), transform: { x: 0, y: transformY } },
            uniform_scale: { on: true, value: 1 },
        });
    };
    // 台词：显式时间（时间线组装）优先；否则按对齐片段范围，且同一产物多段时只落一次不重复。
    const firstSegmentByNode = new Map<string, (typeof layout.main)[number]>();
    for (const segment of layout.main) if (!firstSegmentByNode.has(segment.clip.nodeId)) firstSegmentByNode.set(segment.clip.nodeId, segment);
    for (const subtitle of project.subtitles ?? []) {
        if (typeof subtitle.startSec === "number" && typeof subtitle.durationSec === "number") {
            pushTextSegment(subtitle.text, subtitle.startSec, subtitle.durationSec, SUBTITLE_TRANSFORM_Y);
            continue;
        }
        const segment = firstSegmentByNode.get(subtitle.clipNodeId);
        if (segment) pushTextSegment(subtitle.text, segment.startSec, segment.durationSec, SUBTITLE_TRANSFORM_Y);
    }
    // 文本系统片段：全部落文本轨（subtitle 类贴底、其余居中）；预设/字体/动画/变换
    // 无把握的结构口径不编造，逐条进导出报告（见 buildJianyingDraftPackage）。
    for (const clip of project.textClips ?? []) {
        pushTextSegment(clip.text, clip.startSec, clip.durationSec, clip.kind === "subtitle" ? SUBTITLE_TRANSFORM_Y : 0);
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
            audio_fades: audioFades,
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
            duration: materialDurationUs(clip),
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
            duration: materialDurationUs(clip),
            width: 0,
            height: 0,
            create_time: Math.floor(now / 1e6),
            import_time: Math.floor(now / 1e6),
        })),
    ];
    return {
        draft_id: guid(),
        draft_name: safeExportFileName(project.name),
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
    "- 转场不会带进剪映草稿（草稿转场结构未经真机验证，不编造），请在剪映里添加；分割段、变速、音量、静音、分离音轨会带入，淡入淡出为推断结构、打开后请核对。",
    "- 台词与文本片段会作为文本轨带入；字幕轨为推断格式、未经真机验证，若显示异常可在剪映里删掉该轨，不影响其它轨道。",
    "- 草稿格式锚定剪映专业版 5.9 的明文格式，新版剪映打开时会自动迁移；若无法打开，请升级剪映后重试。",
    "",
];

const CAPCUT_README_LINES = [
    "# CapCut 草稿包使用说明（按剪映草稿格式导出，未在 CapCut 实测）",
    "",
    "本压缩包由星火画布按剪映草稿格式导出（draft_content.json、draft_meta_info.json + Resources/ 素材）。",
    "CapCut 桌面版草稿与剪映同构的部分复用了同一结构，但差异未经实测，不保证 CapCut 能直接打开。",
    "",
    "## 尝试导入方法",
    "",
    "1. 把整个压缩包解压成一个文件夹。",
    "2. 把这个文件夹放进 CapCut 桌面版的草稿目录，重启 CapCut 或刷新草稿列表后打开。",
    "3. 若 CapCut 无法打开或素材标红，请改用剪映打开本包，或在 CapCut 里新建工程后导入 Resources/ 素材手动重排。",
    "",
    "## 注意事项",
    "",
    "- 素材用相对路径（Resources/…），必须整包解压、整包搬运。",
    "- 转场不会带入；分割段、变速、音量、静音、分离音轨、文本轨按剪映口径带入，淡入淡出与字幕轨为推断结构。",
    "",
];

export type JianyingDraftTarget = "jianying" | "capcut";

/** 剪映/CapCut 写出报告：转场降级、淡化推断、文本样式未带、CapCut 未实测，逐条显形。 */
export function jianyingDraftReport(project: JianyingProject, target: JianyingDraftTarget): ExportReportEntry[] {
    const report: ExportReportEntry[] = [...transitionDegradeReport(project.clips, "jianying", target === "capcut" ? "CapCut 草稿" : "剪映草稿")];
    for (const clip of [...project.clips, ...(project.audioClips ?? [])]) {
        if (clip.fadeInSec || clip.fadeOutSec) {
            report.push({ code: "fade-inferred", message: `「${clip.title}」淡入 ${clip.fadeInSec ?? 0} 秒 / 淡出 ${clip.fadeOutSec ?? 0} 秒以推断的 audio_fade 结构写入，未真机验证，打开后请核对` });
        }
        if (clip.muted) report.push({ code: "clip-muted", message: `「${clip.title}」已静音，草稿中音量写 0` });
    }
    for (const clip of project.textClips ?? []) {
        report.push({ code: "text-clip-style-not-carried", message: `文本片段「${clip.text.slice(0, 20)}」（${clip.kind}）已落文本轨，预设/字体/动画/变换未带入（无把握的结构口径）` });
    }
    if (target === "capcut") {
        report.push({ code: "capcut-unverified", message: "CapCut 按剪映草稿格式导出、未在 CapCut 实测，不保证 CapCut 桌面版能直接打开；打不开时请用剪映打开或手动导入素材" });
    }
    return report;
}

/**
 * 纯函数：由工程 + 与 [...clips, ...audioClips] 一一对应的资源相对路径，
 * 产出草稿包的四个文本文件与导出报告。target=capcut 时结构与剪映同构、README 与报告明示未实测。
 */
export function buildJianyingDraftPackage(project: JianyingProject, resourcePaths: string[], target: JianyingDraftTarget = "jianying", delivery?: DeliveryManifest): { files: { name: string; content: string }[]; report: ExportReportEntry[] } {
    const draft = buildDraftContent(project, resourcePaths);
    const meta = buildDraftMeta(project, resourcePaths, draft.duration);
    const allClips = [...project.clips, ...(project.audioClips ?? [])];
    // C3：保留既有 asset_manifest 字段；交付已采用镜头时补充可追溯信息
    // （镜头/候选/存储键/交付路径），与原片包 delivery-manifest.json 同源对账。
    const deliveryByShotKey = new Map((delivery?.rows || []).map((row) => [row.shotId, row]));
    const manifest = {
        generatedBy: "xhcy-canvas",
        assets: allClips.map((clip, index) => {
            const row = clip.shotKey ? deliveryByShotKey.get(clip.shotKey) : undefined;
            return {
                index,
                type: clip.kind ?? "video",
                name: clip.title,
                nodeId: clip.nodeId,
                packedPath: resourcePaths[index],
                ...(row ? { shotId: row.shotId, shotNo: row.shotNo, slotId: row.slotId, storageKey: row.storageKey, deliveryPath: row.path } : {}),
            };
        }),
        ...(delivery ? { delivery: { projectId: delivery.projectId, boardNodeId: delivery.boardNodeId, generatedAt: delivery.generatedAt, rows: delivery.rows } } : {}),
    };
    return {
        files: [
            { name: "draft_content.json", content: JSON.stringify(draft) },
            { name: "draft_meta_info.json", content: JSON.stringify(meta) },
            { name: "asset_manifest.json", content: JSON.stringify(manifest, null, 2) },
            { name: "README.md", content: (target === "capcut" ? CAPCUT_README_LINES : README_LINES).join("\n") },
        ],
        report: jianyingDraftReport(project, target),
    };
}

/** 兼容既有调用：只取文件列表。 */
export function buildJianyingDraftFiles(project: JianyingProject, resourcePaths: string[]): { name: string; content: string }[] {
    return buildJianyingDraftPackage(project, resourcePaths).files;
}

/**
 * 取齐素材字节并打包下载（素材收集走 collectExportMedia 统一口径）。
 * 取不到字节的片段剔除并逐条进报告；全部主序列片段失败时抛错，不产出空包。
 */
export async function exportJianyingDraftZip(project: JianyingProject, fileName: string, target: JianyingDraftTarget = "jianying"): Promise<{ exported: number; droppedTitles: string[]; report: ExportReportEntry[] }> {
    const collected = await collectExportMedia(project);
    const { files, report } = buildJianyingDraftPackage(collected.project, collected.resourcePaths, target);
    const zip = await createZip([...files.map((file) => ({ name: file.name, data: file.content })), ...collected.resourceFiles]);
    const downloadName = safeExportFileName(fileName) || (target === "capcut" ? "capcut-draft" : "jianying-draft");
    saveAs(zip, downloadName.endsWith(".zip") ? downloadName : `${downloadName}.zip`);
    return {
        exported: collected.exported,
        droppedTitles: collected.droppedTitles,
        report: [...(project.exportReport ?? []), ...collected.report, ...report],
    };
}

export type StrictJianyingExportResult = {
    status: "exported" | "blocked" | "needs_audio_confirmation";
    exported: number;
    droppedTitles: string[];
    report: ExportReportEntry[];
};

/**
 * 严格生产交付入口（A5）：先收集实际可读媒体再决定是否下载，避免弹窗清单与
 * 打包读取不一致。必要视频缺失（启用镜产物缺失/主片段素材读不到）、源区间
 * 越界或时长未核实一律拦住完整草稿下载并逐条点名；缺可选音轨先返回清单待
 * 明确确认，确认后至多下载一次。普通部分导出仍走 exportJianyingDraftZip，
 * Premiere/EDL 等共享调用行为不变。
 */
export async function exportJianyingDraftZipStrict(
    project: JianyingProject,
    fileName: string,
    target: JianyingDraftTarget = "jianying",
    options: { confirmMissingAudio?: boolean; delivery?: DeliveryManifest } = {},
): Promise<StrictJianyingExportResult> {
    const blockers: ExportReportEntry[] = [];
    for (const item of project.missingReport ?? []) {
        if (item.enabled) blockers.push({ code: "missing-product", message: `第 ${item.no} 镜${item.reason === "product-missing" ? "的产物节点已被删除" : "还没有产物"}，严格交付已拦住完整草稿下载，请返回修改或停用该镜` });
    }
    blockers.push(...validateExportSourceRanges(project));
    // C3 交付已采用镜头：清单有未采用/失效/越界问题时严格拦截，不以预览版冒充采用版。
    for (const problem of options.delivery?.problems || []) {
        blockers.push({ code: `delivery-${problem.reason}`, message: `${problem.detail}，严格交付已拦住草稿下载` });
    }
    // 视频已删只剩静帧：严格视频交付不允许静帧替代（普通时间线仍可保留静帧）。
    blockers.push(...(project.exportReport ?? []).filter((entry) => entry.code === "video-product-missing"));
    let collected;
    try {
        collected = await collectExportMedia(project);
    } catch (error) {
        blockers.push({ code: "media-unreadable", message: error instanceof Error ? error.message : String(error) });
        return { status: "blocked", exported: 0, droppedTitles: [], report: [...(project.exportReport ?? []), ...blockers] };
    }
    if (collected.droppedMainTitles.length) {
        blockers.push(...collected.report.filter((entry) => entry.code === "media-unreadable"));
    }
    if (blockers.length) {
        return { status: "blocked", exported: 0, droppedTitles: collected.droppedTitles, report: [...(project.exportReport ?? []), ...blockers] };
    }
    if (collected.droppedAudioTitles.length && !options.confirmMissingAudio) {
        return {
            status: "needs_audio_confirmation",
            exported: 0,
            droppedTitles: collected.droppedAudioTitles,
            report: [...(project.exportReport ?? []), { code: "audio-missing-confirm", message: `可选音轨缺失：${collected.droppedAudioTitles.join("、")}。确认后将不带这些音轨导出草稿` }],
        };
    }
    const { files, report } = buildJianyingDraftPackage(collected.project, collected.resourcePaths, target, options.delivery);
    const zip = await createZip([...files.map((file) => ({ name: file.name, data: file.content })), ...collected.resourceFiles]);
    const downloadName = safeExportFileName(fileName) || (target === "capcut" ? "capcut-draft" : "jianying-draft");
    saveAs(zip, downloadName.endsWith(".zip") ? downloadName : `${downloadName}.zip`);
    return {
        status: "exported",
        exported: collected.exported,
        droppedTitles: collected.droppedTitles,
        report: [...(project.exportReport ?? []), ...collected.report, ...report],
    };
}
