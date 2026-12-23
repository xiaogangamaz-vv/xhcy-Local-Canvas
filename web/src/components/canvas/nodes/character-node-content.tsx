import { useEffect, useRef, useState } from "react";
import { Modal } from "antd";
import { useTranslation } from "react-i18next";
import { AtSign, Check, Download, ImageOff, ImagePlus, Loader2, Maximize2, Music2, Pencil, RefreshCw, Sparkles, Trash2, Upload, X } from "lucide-react";

import { CHARACTER_VOICE_ACCEPT, characterVoiceDurationLabel, validateCharacterVoiceSample, type CharacterVoiceRejectReason } from "@/lib/canvas/character-voice";
import { imageMetadata } from "@/lib/canvas/canvas-node-factory";
import { requestAudioGeneration } from "@/services/api/audio";
import { getMediaBlob, resolveMediaUrl, uploadMediaFile } from "@/services/file-storage";
import { getImageBlob, uploadImage } from "@/services/image-storage";
import { useConfigStore } from "@/stores/use-config-store";
import type { CanvasNodeData, CharacterVoice } from "@/types/canvas";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";

import { CanvasAudioUnlockDialog, type AudioUnlockTab } from "../canvas-audio-unlock-dialog";

/**
 * 角色卡（角色卡形态批）：顶部 @+角色名+「重新编辑」，提示词区（只读/编辑两态，
 * 编辑后可重新生成角色图），图片预览区（点击放大/下载/更换），音色区（上传/
 * 拖入/从画布音频节点选取/生成音频，未设置时「设置角色音色」占位条）。
 *
 * 数据兼容（只增不删）：角色名仍是 node.title，角色图仍是 metadata.content/storageKey
 * （作为图片参考参与生成），提示词仍是 metadata.prompt；新增 characterVoice /
 * characterImageStatus / characterImageError 三个可选字段，老节点打开不丢数据。
 * 生成态不写 metadata.status（骨架会整面替换内容），只写 characterImageStatus，
 * 失败原文落 characterImageError 在卡内显形。重新生成走宿主 ai.generateImage
 * （现有生图链路，有现图时作参考图编辑），提交前内联计费确认；音色克隆/设计走
 * 现有 CanvasAudioUnlockDialog（自带计费勾选），结果经 onVoiceCreated 回写本卡。
 *
 * 文案暂用本地双语表：i18n locale 文件正被另一批改动占用，集成时把 COPY 迁入
 * canvas.character.* 即可，键名已按该命名空间预留语义。
 */
const COPY = {
    reEdit: ["重新编辑", "Re-edit"],
    cancel: ["取消", "Cancel"],
    done: ["完成", "Done"],
    namePlaceholder: ["角色名", "Character name"],
    promptPlaceholder: ["描述这个角色的外貌、服装与气质，点「重新编辑」改写后可重新生成角色图…", "Describe this character's look, outfit and aura. Re-edit to rewrite and regenerate…"],
    regenerate: ["重新生成图片", "Regenerate image"],
    generateImage: ["生成图片", "Generate image"],
    regenConfirm: ["将调用当前生图模型重新生成角色图，可能产生费用。确认生成？", "This calls the current image model and may incur charges. Generate?"],
    regenConfirmYes: ["确认生成", "Generate"],
    generating: ["生成中…", "Generating…"],
    cancelWait: ["取消等待（上游可能已计费）", "Cancel wait (upstream may still bill)"],
    staleGenerating: ["生成状态残留：上次生成可能已中断（刷新/关闭页面），没有在跑的任务。", "Stale generating state: the last run may have been interrupted; nothing is running."],
    clearState: ["清除状态", "Clear state"],
    dismiss: ["关闭", "Dismiss"],
    hostNotWired: ["宿主生图未接线，无法重新生成", "Host image generation is not wired up"],
    emptyPrompt: ["提示词为空，先写角色描述再生成", "Prompt is empty; write a character description first"],
    noImageReturned: ["生图未返回图片", "Image generation returned no image"],
    uploadImage: ["上传角色图", "Upload character image"],
    replaceImage: ["更换", "Replace"],
    download: ["下载", "Download"],
    viewLarge: ["放大查看", "View large"],
    downloadFailed: ["下载失败", "Download failed"],
    voice: ["音色", "Voice"],
    setVoice: ["设置角色音色", "Set character voice"],
    dropHint: ["从画布拖入音频", "Drag audio from canvas"],
    dropSubHint: ["也可拖入音频文件，或点击从画布音频节点选取", "or drop an audio file, or click to pick a canvas audio node"],
    upload: ["上传", "Upload"],
    generateAudio: ["生成音频", "Generate audio"],
    durationHint: ["2–15.2 秒 · 建议 ≤ 5 秒", "2–15.2s · ≤ 5s suggested"],
    pickFromCanvas: ["从画布音频节点选取", "Pick from canvas audio nodes"],
    noCanvasAudio: ["画布上还没有带音频的音频节点；可上传文件，或把音频文件拖到这里。", "No audio node with audio on this canvas yet; upload a file or drop one here."],
    removeVoice: ["移除音色", "Remove voice"],
    changeVoice: ["更换", "Change"],
    cloneFromSample: ["用样本克隆音色", "Clone voice from sample"],
    voiceIdLabel: ["平台音色", "Platform voice"],
    sampleLabel: ["音色样本", "Voice sample"],
    overSuggested: ["样本超过建议的 5 秒，已设置；克隆/合成效果可能不如短样本。", "Sample is over the suggested 5s; set anyway, cloning may work less well."],
    voiceSet: ["音色已设置", "Voice set"],
    ttsTextPlaceholder: ["试听文本", "Preview text"],
    ttsPreview: ["合成试听", "Synthesize preview"],
    ttsBilling: ["合成试听会调用语音模型（产生费用，首次合成可能收音色费）", "Preview synthesis calls the speech model (charges apply; first synthesis may include a voice fee)"],
    ttsConfirm: ["我已了解计费口径，确认合成", "I understand the billing, confirm"],
    voiceSourceMissing: ["音色样本文件已不在本地，重新上传或移除音色。", "Voice sample file is no longer stored locally; re-upload or remove the voice."],
    rejectFormat: ["不是支持的音频格式（mp3/wav/m4a/aac/ogg/flac/webm），未设置。", "Unsupported audio format (mp3/wav/m4a/aac/ogg/flac/webm); not set."],
    rejectSize: ["音频超过 20MB 上限，未设置。", "Audio exceeds the 20MB limit; not set."],
    rejectTooShort: ["音频短于 2 秒，未设置。", "Audio is shorter than 2s; not set."],
    rejectTooLong: ["音频长于 15.2 秒，未设置。", "Audio is longer than 15.2s; not set."],
    rejectUnknownDuration: ["读不出这段音频的时长（浏览器解不了该编码），未设置；换 mp3/wav 再试。", "Could not read this audio's duration (browser cannot decode it); not set. Try mp3/wav."],
} as const;

type CopyKey = keyof typeof COPY;
const REJECT_COPY: Record<CharacterVoiceRejectReason, CopyKey> = {
    format: "rejectFormat",
    size: "rejectSize",
    tooShort: "rejectTooShort",
    tooLong: "rejectTooLong",
    unknownDuration: "rejectUnknownDuration",
};

/** 浏览器读音频时长（秒）；读不出/超时给 null，由校验层拦截明示。 */
function readAudioDurationSec(blob: Blob): Promise<number | null> {
    return new Promise((resolve) => {
        const url = URL.createObjectURL(blob);
        const audio = document.createElement("audio");
        const timer = window.setTimeout(() => finish(null), 10000);
        const finish = (value: number | null) => {
            window.clearTimeout(timer);
            URL.revokeObjectURL(url);
            resolve(value);
        };
        audio.onloadedmetadata = () => finish(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null);
        audio.onerror = () => finish(null);
        audio.src = url;
    });
}

export function CharacterNodeContent({ node, theme, pluginContext, onMetadataChange }: CanvasNodeContentProps) {
    const { t, i18n } = useTranslation();
    const L = (key: CopyKey) => COPY[key][i18n.language.startsWith("en") ? 1 : 0];
    const config = useConfigStore((state) => state.config);
    const imageFileRef = useRef<HTMLInputElement | null>(null);
    const voiceFileRef = useRef<HTMLInputElement | null>(null);
    const image = node.metadata?.content;
    const storageKey = node.metadata?.storageKey;
    const prompt = node.metadata?.prompt || "";
    const voice = node.metadata?.characterVoice;
    const imageStatus = node.metadata?.characterImageStatus;
    const imageError = node.metadata?.characterImageError;

    const [editing, setEditing] = useState(false);
    const [draftPrompt, setDraftPrompt] = useState(prompt);
    const [draftName, setDraftName] = useState(node.title);
    const [confirmRegen, setConfirmRegen] = useState(false);
    const [localGenerating, setLocalGenerating] = useState(false);
    const abortRef = useRef<AbortController | null>(null);
    const [viewerOpen, setViewerOpen] = useState(false);
    const [downloadError, setDownloadError] = useState("");

    // 源缺失/加载失败面（沿用旧角色卡口径）：content 非空但指向死资源时不再只剩破图。
    const [imageFailed, setImageFailed] = useState<"missing" | "load" | null>(null);
    const imageRef = useRef(image);
    imageRef.current = image;
    useEffect(() => {
        setImageFailed(null);
    }, [image]);

    const [voiceExpanded, setVoiceExpanded] = useState(false);
    const [voiceError, setVoiceError] = useState("");
    const [voiceWarning, setVoiceWarning] = useState("");
    const [dragOver, setDragOver] = useState(false);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [unlockTab, setUnlockTab] = useState<AudioUnlockTab | null>(null);
    const [unlockFile, setUnlockFile] = useState<Blob | null>(null);
    const [voiceUrl, setVoiceUrl] = useState("");
    const [voiceMissing, setVoiceMissing] = useState(false);
    const [ttsText, setTtsText] = useState("");
    const [ttsBilling, setTtsBilling] = useState(false);
    const [ttsBusy, setTtsBusy] = useState(false);
    const [ttsError, setTtsError] = useState("");

    // 音色样本重开解析：url 是当次 blob 地址，刷新后靠 storageKey 换新地址；文件不在了明示。
    useEffect(() => {
        let cancelled = false;
        setVoiceMissing(false);
        if (!voice?.storageKey) {
            setVoiceUrl(voice?.url || "");
            return;
        }
        void resolveMediaUrl(voice.storageKey, "").then((url) => {
            if (cancelled) return;
            setVoiceUrl(url);
            setVoiceMissing(!url);
        });
        return () => {
            cancelled = true;
        };
    }, [voice?.storageKey, voice?.url]);

    const patch = (value: Parameters<NonNullable<typeof onMetadataChange>>[1]) => onMetadataChange?.(node.id, value);
    const stop = (event: React.MouseEvent) => event.stopPropagation();

    /* ------------------------------------------------------------ 编辑/生成 */
    const startEditing = () => {
        setDraftPrompt(prompt);
        setDraftName(node.title);
        setConfirmRegen(false);
        setEditing(true);
    };
    const finishEditing = () => {
        patch({ prompt: draftPrompt });
        const name = draftName.trim();
        if (name && name !== node.title) pluginContext?.updateNode({ title: name });
        setConfirmRegen(false);
        setEditing(false);
    };

    const regenerate = async () => {
        const text = draftPrompt.trim();
        if (!text) {
            patch({ characterImageStatus: "error", characterImageError: L("emptyPrompt") });
            return;
        }
        if (!pluginContext) {
            patch({ characterImageStatus: "error", characterImageError: L("hostNotWired") });
            return;
        }
        patch({ prompt: draftPrompt, characterImageStatus: "generating", characterImageError: undefined });
        const name = draftName.trim();
        if (name && name !== node.title) pluginContext.updateNode({ title: name });
        setConfirmRegen(false);
        setLocalGenerating(true);
        const controller = new AbortController();
        abortRef.current = controller;
        try {
            const result = await pluginContext.ai.generateImage(text, {
                count: 1,
                references: image && !imageFailed ? [image] : undefined,
                signal: controller.signal,
            });
            const first = result.images?.[0];
            if (!first) throw new Error(L("noImageReturned"));
            const uploaded = await uploadImage(first);
            patch({ ...imageMetadata(uploaded), characterImageStatus: undefined, characterImageError: undefined });
            setEditing(false);
        } catch (error) {
            patch({ characterImageStatus: "error", characterImageError: error instanceof Error ? error.message : String(error) });
        } finally {
            setLocalGenerating(false);
            abortRef.current = null;
        }
    };

    const handleImageError = () => {
        const atImage = image;
        if (!storageKey) {
            setImageFailed("load");
            return;
        }
        void getImageBlob(storageKey)
            .catch(() => null)
            .then((blob) => {
                if (imageRef.current === atImage) setImageFailed(blob ? "load" : "missing");
            });
    };

    const pickImage = async (file: File | undefined) => {
        if (!file) return;
        try {
            const uploaded = await uploadImage(file);
            patch({ ...imageMetadata(uploaded), characterImageStatus: undefined, characterImageError: undefined });
        } catch (error) {
            patch({ characterImageStatus: "error", characterImageError: error instanceof Error ? error.message : String(error) });
        }
    };

    const downloadImage = async () => {
        if (!image) return;
        setDownloadError("");
        try {
            const response = await fetch(image);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const blob = await response.blob();
            const ext = blob.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = `${node.title || "character"}.${ext}`;
            link.click();
            URL.revokeObjectURL(url);
        } catch (error) {
            setDownloadError(`${L("downloadFailed")}：${error instanceof Error ? error.message : String(error)}`);
        }
    };

    /* ------------------------------------------------------------ 音色 */
    const acceptVoiceBlob = async (blob: Blob, name: string, source: CharacterVoice["source"]) => {
        setVoiceError("");
        setVoiceWarning("");
        const durationSec = await readAudioDurationSec(blob);
        const verdict = validateCharacterVoiceSample({ name, mimeType: blob.type, bytes: blob.size, durationSec });
        if (!verdict.ok) {
            setVoiceError(`${L(REJECT_COPY[verdict.reason!])}${durationSec ? `（${durationSec.toFixed(1)}s）` : ""}`);
            return;
        }
        try {
            const uploaded = await uploadMediaFile(blob, "character-voice");
            patch({
                characterVoice: {
                    source,
                    url: uploaded.url,
                    storageKey: uploaded.storageKey,
                    mimeType: uploaded.mimeType,
                    durationMs: uploaded.durationMs ?? Math.round((durationSec ?? 0) * 1000),
                    name,
                    // 换样本保留已克隆的 voiceId（样本与平台音色是两件事，不互相清掉）。
                    ...(voice?.voiceId ? { voiceId: voice.voiceId } : {}),
                },
            });
            if (verdict.overSuggested) setVoiceWarning(L("overSuggested"));
            setVoiceExpanded(false);
            setPickerOpen(false);
        } catch (error) {
            setVoiceError(error instanceof Error ? error.message : String(error));
        }
    };

    const acceptCanvasAudioNode = async (audioNode: CanvasNodeData) => {
        const content = audioNode.metadata?.content;
        if (!content) return;
        try {
            const blob = audioNode.metadata?.storageKey ? await getMediaBlob(audioNode.metadata.storageKey).catch(() => null) : null;
            const resolved = blob ?? (await (await fetch(content)).blob());
            await acceptVoiceBlob(resolved, audioNode.title || "canvas-audio", "canvas");
        } catch (error) {
            setVoiceError(error instanceof Error ? error.message : String(error));
        }
    };

    const canvasAudioNodes = (pluginContext?.getNodes() ?? []).filter((item) => item.type === "audio" && item.metadata?.content);

    const openUnlock = async (tab: AudioUnlockTab, withSample: boolean) => {
        setVoiceError("");
        if (withSample && voice?.storageKey) {
            const blob = await getMediaBlob(voice.storageKey).catch(() => null);
            if (!blob) {
                setVoiceError(L("voiceSourceMissing"));
                return;
            }
            setUnlockFile(blob);
        } else {
            setUnlockFile(null);
        }
        setUnlockTab(tab);
    };

    const synthesizePreview = async () => {
        if (!voice?.voiceId || ttsBusy) return;
        setTtsBusy(true);
        setTtsError("");
        try {
            const text = ttsText.trim() || (i18n.language.startsWith("en") ? `Hello, I am ${node.title}.` : `你好，我是${node.title}。`);
            const blob = await requestAudioGeneration({ ...config, model: config.audioModel, audioVoice: voice.voiceId }, text);
            const uploaded = await uploadMediaFile(blob, "character-voice");
            patch({ characterVoice: { ...voice, url: uploaded.url, storageKey: uploaded.storageKey, mimeType: uploaded.mimeType, durationMs: uploaded.durationMs } });
        } catch (error) {
            setTtsError(error instanceof Error ? error.message : String(error));
        } finally {
            setTtsBusy(false);
        }
    };

    /* ------------------------------------------------------------ 样式件 */
    const inset = { background: theme.node.fill, color: theme.node.text } as const;
    const pillButton = "flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-40";
    const pillStyle = { background: theme.node.fill, borderColor: theme.node.stroke, color: theme.node.text } as const;
    const generating = imageStatus === "generating";

    return (
        <div className="flex h-full w-full flex-col gap-2.5 overflow-hidden p-3.5" style={{ background: theme.node.panel, color: theme.node.text }}>
            {/* 顶部：@ + 角色名 + 重新编辑 */}
            <div className="flex shrink-0 items-center gap-2">
                <span className="grid size-6 shrink-0 place-items-center rounded-full" style={{ background: theme.node.fill, color: theme.node.muted }}>
                    <AtSign className="size-3.5" />
                </span>
                {editing ? (
                    <input
                        value={draftName}
                        onChange={(event) => setDraftName(event.target.value)}
                        onMouseDown={stop}
                        placeholder={L("namePlaceholder")}
                        className="min-w-0 flex-1 rounded-md bg-transparent px-1 py-0.5 text-[15px] font-semibold outline-none"
                        style={{ color: theme.node.text, boxShadow: `inset 0 0 0 1px ${theme.node.stroke}` }}
                    />
                ) : (
                    <span className="min-w-0 flex-1 truncate text-[15px] font-semibold" title={node.title} onDoubleClick={startEditing}>
                        {node.title}
                    </span>
                )}
                {editing ? (
                    <>
                        <button type="button" className={pillButton} style={pillStyle} onMouseDown={stop} onClick={() => setEditing(false)}>
                            <X className="size-3.5" />
                            {L("cancel")}
                        </button>
                        <button type="button" className={pillButton} style={{ ...pillStyle, background: theme.node.activeStroke, color: theme.node.panel, borderColor: theme.node.activeStroke }} onMouseDown={stop} onClick={finishEditing}>
                            <Check className="size-3.5" />
                            {L("done")}
                        </button>
                    </>
                ) : (
                    <button type="button" className={pillButton} style={pillStyle} onMouseDown={stop} onClick={startEditing}>
                        <Pencil className="size-3.5" />
                        {L("reEdit")}
                    </button>
                )}
            </div>

            {/* 提示词区：只读 / 编辑两态 */}
            <div className="flex min-h-[72px] flex-1 flex-col rounded-2xl" style={inset}>
                {editing ? (
                    <>
                        <textarea
                            value={draftPrompt}
                            onChange={(event) => setDraftPrompt(event.target.value)}
                            onMouseDown={stop}
                            onKeyDown={(event) => {
                                if (event.key === "Escape") setEditing(false);
                            }}
                            placeholder={L("promptPlaceholder")}
                            autoFocus
                            className="thin-scrollbar min-h-0 w-full flex-1 resize-none bg-transparent px-3.5 py-3 text-[13px] leading-6 outline-none"
                            style={{ color: theme.node.text }}
                        />
                        <div className="flex shrink-0 flex-wrap items-center gap-2 px-3.5 pb-3">
                            {confirmRegen ? (
                                <>
                                    <span className="w-full text-xs leading-5" style={{ color: theme.node.muted }}>
                                        {L("regenConfirm")}
                                        {pluginContext ? `（${pluginContext.ai.defaultModel("image").split("::").pop()}）` : ""}
                                    </span>
                                    <button
                                        type="button"
                                        className={pillButton}
                                        style={{ ...pillStyle, background: theme.node.activeStroke, color: theme.node.panel, borderColor: theme.node.activeStroke }}
                                        onMouseDown={stop}
                                        disabled={generating}
                                        onClick={() => void regenerate()}
                                    >
                                        <Sparkles className="size-3.5" />
                                        {L("regenConfirmYes")}
                                    </button>
                                    <button type="button" className={pillButton} style={pillStyle} onMouseDown={stop} onClick={() => setConfirmRegen(false)}>
                                        {L("cancel")}
                                    </button>
                                </>
                            ) : (
                                <button type="button" className={pillButton} style={pillStyle} onMouseDown={stop} disabled={generating} onClick={() => setConfirmRegen(true)}>
                                    <Sparkles className="size-3.5" />
                                    {image ? L("regenerate") : L("generateImage")}
                                </button>
                            )}
                        </div>
                    </>
                ) : (
                    <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words px-3.5 py-3 text-[13px] leading-6" style={{ color: prompt ? theme.node.text : theme.node.placeholder }}>
                        {prompt || L("promptPlaceholder")}
                    </div>
                )}
            </div>

            {/* 生成中 / 失败显形（原文） */}
            {generating ? (
                <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-xs" style={{ background: theme.node.fill, color: theme.node.muted }} role="status">
                    <Loader2 className="size-3.5 animate-spin" />
                    <span>{localGenerating ? L("generating") : L("staleGenerating")}</span>
                    {localGenerating ? (
                        <button type="button" className="underline" onMouseDown={stop} onClick={() => abortRef.current?.abort()}>
                            {L("cancelWait")}
                        </button>
                    ) : (
                        <button type="button" className="underline" onMouseDown={stop} onClick={() => patch({ characterImageStatus: undefined })}>
                            {L("clearState")}
                        </button>
                    )}
                </div>
            ) : imageStatus === "error" && imageError ? (
                <div className="flex shrink-0 items-start gap-2 rounded-xl px-3 py-2 text-xs leading-5" style={{ background: theme.node.fill, color: theme.error.strong }} role="alert">
                    <span className="min-w-0 flex-1 select-text whitespace-pre-wrap break-words">{imageError}</span>
                    <button type="button" className="shrink-0 underline" onMouseDown={stop} onClick={() => patch({ characterImageStatus: undefined, characterImageError: undefined })}>
                        {L("dismiss")}
                    </button>
                </div>
            ) : null}
            {downloadError ? (
                <div className="shrink-0 text-xs leading-5" style={{ color: theme.error.strong }} role="alert">
                    {downloadError}
                </div>
            ) : null}

            {/* 图片预览区：点击放大 / 下载 / 更换 */}
            <div className="group relative h-[32%] min-h-[104px] shrink-0 overflow-hidden rounded-2xl" style={{ background: theme.node.fill }}>
                {image && imageFailed ? (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-6 text-center" style={{ color: theme.node.text }}>
                        <ImageOff className="size-6 opacity-35" />
                        <span className="text-xs leading-5">{t(imageFailed === "missing" ? "canvas.node.mediaSourceMissing" : "canvas.node.characterLoadFailed")}</span>
                        <button type="button" className={pillButton} style={{ ...pillStyle, background: theme.toolbar.panel }} onMouseDown={stop} onClick={() => imageFileRef.current?.click()}>
                            <RefreshCw className="size-3.5" />
                            {L("replaceImage")}
                        </button>
                    </div>
                ) : image ? (
                    <>
                        <img
                            src={image}
                            alt={node.title}
                            draggable={false}
                            onError={handleImageError}
                            onMouseDown={stop}
                            onClick={() => setViewerOpen(true)}
                            className={`h-full w-full cursor-zoom-in object-cover ${generating ? "opacity-60" : ""}`}
                            title={L("viewLarge")}
                        />
                        <div className="absolute right-2 top-2 flex gap-1.5 opacity-0 transition group-hover:opacity-100">
                            {[
                                { icon: <Maximize2 className="size-3.5" />, label: L("viewLarge"), action: () => setViewerOpen(true) },
                                { icon: <Download className="size-3.5" />, label: L("download"), action: () => void downloadImage() },
                                { icon: <RefreshCw className="size-3.5" />, label: L("replaceImage"), action: () => imageFileRef.current?.click() },
                            ].map((item) => (
                                <button
                                    key={item.label}
                                    type="button"
                                    title={item.label}
                                    aria-label={item.label}
                                    className="grid size-7 place-items-center rounded-lg text-white transition hover:opacity-85"
                                    style={{ background: "rgba(0,0,0,0.55)" }}
                                    onMouseDown={stop}
                                    onClick={item.action}
                                >
                                    {item.icon}
                                </button>
                            ))}
                        </div>
                        {generating ? (
                            <div className="pointer-events-none absolute inset-0 grid place-items-center">
                                <Loader2 className="size-7 animate-spin text-white drop-shadow" />
                            </div>
                        ) : null}
                    </>
                ) : (
                    <button
                        type="button"
                        className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs transition hover:opacity-80"
                        style={{ color: theme.node.muted }}
                        onMouseDown={stop}
                        onClick={() => imageFileRef.current?.click()}
                    >
                        <ImagePlus className="size-6" />
                        {L("uploadImage")}
                    </button>
                )}
            </div>

            {/* 音色区 */}
            <div className="shrink-0 border-t pt-2.5" style={{ borderColor: theme.node.stroke }}>
                <div className="mb-2 flex items-center gap-1.5 text-xs" style={{ color: theme.node.muted }}>
                    <Music2 className="size-3.5" />
                    <span>{L("voice")}</span>
                    {voice ? (
                        <span className="min-w-0 truncate" style={{ color: theme.node.text }}>
                            {L("voiceSet")}
                            {voice.voiceId ? ` · ${L("voiceIdLabel")} ${voice.voiceId}` : voice.name ? ` · ${voice.name}` : ""}
                            {voice.durationMs ? ` · ${characterVoiceDurationLabel(voice.durationMs)}` : ""}
                        </span>
                    ) : null}
                </div>

                {!voice && !voiceExpanded ? (
                    <button
                        type="button"
                        className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl text-[13px] transition hover:opacity-85"
                        style={{ background: theme.node.fill, color: theme.node.muted }}
                        onMouseDown={stop}
                        onClick={() => setVoiceExpanded(true)}
                    >
                        <Music2 className="size-4" />
                        {L("setVoice")}
                    </button>
                ) : (
                    <div className="space-y-2">
                        {voice && !voiceExpanded ? (
                            <div className="space-y-2 rounded-2xl px-3 py-2.5" style={inset}>
                                {voiceUrl ? (
                                    <audio src={voiceUrl} controls preload="metadata" className="h-9 w-full" onMouseDown={stop} />
                                ) : voiceMissing ? (
                                    <div className="text-xs leading-5" style={{ color: theme.error.strong }} role="alert">
                                        {L("voiceSourceMissing")}
                                    </div>
                                ) : null}
                                {voice.voiceId && !voiceUrl ? (
                                    <div className="space-y-1.5">
                                        <input
                                            value={ttsText}
                                            onChange={(event) => setTtsText(event.target.value)}
                                            onMouseDown={stop}
                                            placeholder={`${L("ttsTextPlaceholder")}：${i18n.language.startsWith("en") ? `Hello, I am ${node.title}.` : `你好，我是${node.title}。`}`}
                                            className="w-full rounded-lg bg-transparent px-2 py-1.5 text-xs outline-none"
                                            style={{ color: theme.node.text, boxShadow: `inset 0 0 0 1px ${theme.node.stroke}` }}
                                        />
                                        <label className="flex items-start gap-1.5 text-[11px] leading-4" style={{ color: theme.node.muted }} onMouseDown={stop}>
                                            <input type="checkbox" checked={ttsBilling} onChange={(event) => setTtsBilling(event.target.checked)} className="mt-0.5" />
                                            <span>
                                                {L("ttsBilling")} · {L("ttsConfirm")}
                                            </span>
                                        </label>
                                        <button type="button" className={pillButton} style={pillStyle} onMouseDown={stop} disabled={!ttsBilling || ttsBusy} onClick={() => void synthesizePreview()}>
                                            {ttsBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                                            {L("ttsPreview")}
                                        </button>
                                        {ttsError ? (
                                            <div className="select-text whitespace-pre-wrap break-words text-xs leading-5" style={{ color: theme.error.strong }} role="alert">
                                                {ttsError}
                                            </div>
                                        ) : null}
                                    </div>
                                ) : null}
                                <div className="flex flex-wrap gap-2">
                                    <button type="button" className={pillButton} style={pillStyle} onMouseDown={stop} onClick={() => setVoiceExpanded(true)}>
                                        <RefreshCw className="size-3.5" />
                                        {L("changeVoice")}
                                    </button>
                                    {voice.storageKey && !voice.voiceId ? (
                                        <button type="button" className={pillButton} style={pillStyle} onMouseDown={stop} onClick={() => void openUnlock("clone", true)}>
                                            <Sparkles className="size-3.5" />
                                            {L("cloneFromSample")}
                                        </button>
                                    ) : null}
                                    <button
                                        type="button"
                                        className={pillButton}
                                        style={{ ...pillStyle, color: theme.error.strong }}
                                        onMouseDown={stop}
                                        onClick={() => {
                                            patch({ characterVoice: undefined });
                                            setVoiceError("");
                                            setVoiceWarning("");
                                        }}
                                    >
                                        <Trash2 className="size-3.5" />
                                        {L("removeVoice")}
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div
                                className="rounded-2xl px-3 py-3 text-center transition"
                                style={{ background: theme.node.fill, color: theme.node.text, boxShadow: dragOver ? `inset 0 0 0 2px ${theme.selection.stroke}` : undefined }}
                                onMouseDown={stop}
                                onDragOver={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    setDragOver(true);
                                }}
                                onDragLeave={() => setDragOver(false)}
                                onDrop={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    setDragOver(false);
                                    const file = event.dataTransfer.files?.[0];
                                    if (file) {
                                        void acceptVoiceBlob(file, file.name, "upload");
                                        return;
                                    }
                                    // 参考条拖拽带的是节点 id：拖入的是画布音频节点时直接认领。
                                    const nodeId = event.dataTransfer.getData("text/plain");
                                    const dropped = nodeId ? pluginContext?.getNode(nodeId) : null;
                                    if (dropped?.type === "audio" && dropped.metadata?.content) void acceptCanvasAudioNode(dropped);
                                }}
                            >
                                <button type="button" className="w-full" onClick={() => setPickerOpen((value) => !value)}>
                                    <span className="block text-[13px]">{L("dropHint")}</span>
                                    <span className="mt-0.5 block text-[11px]" style={{ color: theme.node.muted }}>
                                        {L("dropSubHint")}
                                    </span>
                                </button>
                                {pickerOpen ? (
                                    <div className="mt-2 space-y-1 text-left">
                                        <div className="text-[11px]" style={{ color: theme.node.muted }}>
                                            {L("pickFromCanvas")}
                                        </div>
                                        {canvasAudioNodes.length ? (
                                            canvasAudioNodes.map((item) => (
                                                <button
                                                    key={item.id}
                                                    type="button"
                                                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition hover:opacity-85"
                                                    style={{ background: theme.node.panel, color: theme.node.text }}
                                                    onClick={() => void acceptCanvasAudioNode(item)}
                                                >
                                                    <Music2 className="size-3.5 shrink-0" />
                                                    <span className="min-w-0 flex-1 truncate">{item.title}</span>
                                                    {item.metadata?.durationMs ? <span style={{ color: theme.node.muted }}>{characterVoiceDurationLabel(item.metadata.durationMs)}</span> : null}
                                                </button>
                                            ))
                                        ) : (
                                            <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                                                {L("noCanvasAudio")}
                                            </div>
                                        )}
                                    </div>
                                ) : null}
                                <div className="mt-2.5 flex items-center justify-center gap-2">
                                    <button type="button" className={pillButton} style={{ ...pillStyle, background: theme.node.panel }} onClick={() => voiceFileRef.current?.click()}>
                                        <Upload className="size-3.5" />
                                        {L("upload")}
                                    </button>
                                    <button type="button" className={pillButton} style={{ ...pillStyle, background: theme.node.panel }} onClick={() => void openUnlock(voice?.storageKey ? "clone" : "design", Boolean(voice?.storageKey))}>
                                        <Pencil className="size-3.5" />
                                        {L("generateAudio")}
                                    </button>
                                    {voice ? (
                                        <button type="button" className={pillButton} style={{ ...pillStyle, background: theme.node.panel }} onClick={() => setVoiceExpanded(false)}>
                                            {L("cancel")}
                                        </button>
                                    ) : null}
                                </div>
                                <div className="mt-2 text-[11px]" style={{ color: theme.node.muted }}>
                                    {L("durationHint")}
                                </div>
                            </div>
                        )}
                        {voiceWarning ? (
                            <div className="text-xs leading-5" style={{ color: theme.node.muted }} role="status">
                                {voiceWarning}
                            </div>
                        ) : null}
                        {voiceError ? (
                            <div className="select-text whitespace-pre-wrap break-words text-xs leading-5" style={{ color: theme.error.strong }} role="alert">
                                {voiceError}
                            </div>
                        ) : null}
                    </div>
                )}
            </div>

            <input
                ref={imageFileRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(event) => {
                    void pickImage(event.target.files?.[0]);
                    event.target.value = "";
                }}
            />
            <input
                ref={voiceFileRef}
                type="file"
                accept={CHARACTER_VOICE_ACCEPT}
                className="hidden"
                onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void acceptVoiceBlob(file, file.name, "upload");
                    event.target.value = "";
                }}
            />

            {/* 图片放大查看器 */}
            <Modal
                open={viewerOpen}
                onCancel={() => setViewerOpen(false)}
                centered
                width="min(92vw, 1100px)"
                title={node.title}
                footer={
                    <div className="flex items-center justify-end gap-2">
                        <button type="button" className={pillButton} style={pillStyle} onClick={() => void downloadImage()}>
                            <Download className="size-3.5" />
                            {L("download")}
                        </button>
                        <button type="button" className={pillButton} style={pillStyle} onClick={() => setViewerOpen(false)}>
                            {L("dismiss")}
                        </button>
                    </div>
                }
            >
                <div data-canvas-no-zoom onMouseDown={stop}>
                    {image ? <img src={image} alt={node.title} className="max-h-[78vh] w-full rounded-xl object-contain" draggable={false} /> : null}
                    {downloadError ? (
                        <div className="mt-2 text-xs" style={{ color: theme.error.strong }} role="alert">
                            {downloadError}
                        </div>
                    ) : null}
                </div>
            </Modal>

            {/* 生成音频：现有克隆/设计弹窗（自带计费勾选），结果回写本卡音色 */}
            <CanvasAudioUnlockDialog
                open={unlockTab !== null}
                initialTab={unlockTab ?? "design"}
                initialFile={unlockFile}
                initialFileName={voice?.name}
                onClose={() => {
                    setUnlockTab(null);
                    setUnlockFile(null);
                }}
                onVoiceCreated={(result, source) => {
                    if (result.status !== "done") return;
                    void (async () => {
                        const base: CharacterVoice = { ...(voice ?? { source }), source, voiceId: result.voiceId, name: voice?.name || node.title };
                        if (result.trialAudio) {
                            try {
                                const uploaded = await uploadMediaFile(result.trialAudio, "character-voice");
                                patch({ characterVoice: { ...base, url: uploaded.url, storageKey: uploaded.storageKey, mimeType: uploaded.mimeType, durationMs: uploaded.durationMs } });
                                return;
                            } catch {
                                // 试听落存失败不丢 voiceId：先记音色，试听可再合成。
                            }
                        }
                        patch({ characterVoice: base });
                    })();
                    setVoiceExpanded(false);
                }}
            />
        </div>
    );
}
