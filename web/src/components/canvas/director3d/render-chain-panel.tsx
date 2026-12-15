import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Clapperboard, ImagePlus, Layers, Upload, Video } from "lucide-react";

import { DIRECTOR_EXPORT_FPS, DirectorExportError, exportAnimationVideo, type DirectorExportFps, type DirectorExportResolution } from "@/lib/canvas/director3d/export-video";
import { DIRECTOR_MODEL_ACCEPT, importModelFile, pickModelFile, type ImportedModel } from "@/lib/canvas/director3d/import-model";
import { DIRECTOR_RENDER_PASSES, type DirectorRenderPass } from "@/lib/canvas/director3d/render-passes";
import { getActiveCamera, type DirectorSceneState } from "@/lib/canvas/director3d/scene";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

export type DirectorReferenceKind = "frame" | DirectorRenderPass;
export type DirectorImageNodeRequest = {
    prompt: string;
    mode: "fast" | "precise";
    /** 参考图：fast 只有 frame 小样；precise 附 line（近似线稿）+ depth 深度图。 */
    references: { kind: DirectorReferenceKind; blob: Blob }[];
};
export type DirectorVideoChainRequest = {
    prompt: string;
    /** 首帧小样图（机位截图）。 */
    firstFrame: Blob;
    /** 导出的动画视频 webm（运镜参考）。 */
    animationVideo: Blob;
};

export type DirectorRenderChainPanelProps = {
    scene: DirectorSceneState;
    /** 机位小样截图（视口 handle.capture）。 */
    captureFrame: (width: number, height: number) => Promise<Blob | null>;
    /** 通道图（视口 handle.capturePass）。 */
    capturePass: (pass: DirectorRenderPass, width: number, height: number) => Promise<Blob | null>;
    /** 导出视频逐帧渲染（视口 handle.drawAnimationFrame / finishOffscreen）。 */
    drawAnimationFrame: (timeSec: number, width: number, height: number) => HTMLCanvasElement | null;
    finishOffscreen: () => void;
    /** 建图片生成配置节点（集成方落画布并连参考图）。 */
    onCreateImageNode: (request: DirectorImageNodeRequest) => void | Promise<void>;
    /** 建视频节点链：首帧 + 动画视频参考（集成方落画布）。 */
    onCreateVideoChain: (request: DirectorVideoChainRequest) => void | Promise<void>;
    /** 模型导入完成：集成方把 model 物体加入场景（modelAssetName/modelFormat）。 */
    onModelImported?: (model: ImportedModel) => void;
    /** 模型加载失败原文（集成方持久持有）：面板红字常驻展示，不只靠会消失的 toast。 */
    modelLoadErrors?: string[];
};

const actionClass = "flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-45 dark:hover:bg-white/10";
const inputClass = "h-7 rounded-lg border bg-transparent px-2 text-xs outline-none";
const SAMPLE_WIDTH = 1280;
const SAMPLE_HEIGHT = 720;

/**
 * 渲染成画面/视频链面板（第五批泳道 B）：小样图 + 提示词建图片生成配置节点
 * （精确模式附近似线稿/深度作参考）、首帧 + 动画视频建视频节点链、动画视频
 * 导出（进度/取消/失败分因）、3D 模型导入入口。
 * 深度/法线/线稿是前端 three 通道，不等上游模型；线稿为深度边缘近似——文案明示。
 */
export function DirectorRenderChainPanel({ scene, captureFrame, capturePass, drawAnimationFrame, finishOffscreen, onCreateImageNode, onCreateVideoChain, onModelImported, modelLoadErrors = [] }: DirectorRenderChainPanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [prompt, setPrompt] = useState("");
    const [mode, setMode] = useState<"fast" | "precise">("fast");
    const [previews, setPreviews] = useState<Partial<Record<DirectorReferenceKind, { blob: Blob; url: string }>>>({});
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [resolution, setResolution] = useState<DirectorExportResolution>("720p");
    const [fps, setFps] = useState<DirectorExportFps>(24);
    const [exportProgress, setExportProgress] = useState<number | null>(null);
    const [exportedVideo, setExportedVideo] = useState<{ blob: Blob; url: string } | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    const previewsRef = useRef(previews);
    previewsRef.current = previews;

    useEffect(
        () => () => {
            for (const preview of Object.values(previewsRef.current)) if (preview) URL.revokeObjectURL(preview.url);
        },
        [],
    );

    const setPreview = (kind: DirectorReferenceKind, blob: Blob) =>
        setPreviews((current) => {
            if (current[kind]) URL.revokeObjectURL(current[kind]!.url);
            return { ...current, [kind]: { blob, url: URL.createObjectURL(blob) } };
        });

    const run = async (label: string, action: () => Promise<void>) => {
        setBusy(label);
        setError("");
        // 新动作开始即清上一条成功提示：被拒/失败时不得与旧「已导入模型…」并排误导。
        setNotice("");
        try {
            await action();
        } catch (runError) {
            setError(runError instanceof Error ? runError.message : String(runError));
        } finally {
            setBusy(null);
        }
    };

    const ensureFrame = async (): Promise<Blob> => {
        if (previews.frame) return previews.frame.blob;
        const blob = await captureFrame(SAMPLE_WIDTH, SAMPLE_HEIGHT);
        if (!blob) throw new Error(t("canvas.director3d.render.captureFailed"));
        setPreview("frame", blob);
        return blob;
    };

    const captureSample = () =>
        run("frame", async () => {
            const blob = await captureFrame(SAMPLE_WIDTH, SAMPLE_HEIGHT);
            if (!blob) throw new Error(t("canvas.director3d.render.captureFailed"));
            setPreview("frame", blob);
        });

    const captureChannel = (pass: DirectorRenderPass) =>
        run(pass, async () => {
            const blob = await capturePass(pass, SAMPLE_WIDTH, SAMPLE_HEIGHT);
            if (!blob) throw new Error(t("canvas.director3d.render.captureFailed"));
            setPreview(pass, blob);
        });

    const createImageNode = () =>
        run("image-node", async () => {
            const frame = await ensureFrame();
            const references: DirectorImageNodeRequest["references"] = [{ kind: "frame", blob: frame }];
            if (mode === "precise") {
                for (const pass of ["line", "depth"] as DirectorRenderPass[]) {
                    const blob = previews[pass]?.blob ?? (await capturePass(pass, SAMPLE_WIDTH, SAMPLE_HEIGHT));
                    if (!blob) throw new Error(t("canvas.director3d.render.captureFailed"));
                    setPreview(pass, blob);
                    references.push({ kind: pass, blob });
                }
            }
            await onCreateImageNode({ prompt: prompt.trim(), mode, references });
            setNotice(t("canvas.director3d.render.imageNodeCreated"));
        });

    const exportVideo = () =>
        run("export", async () => {
            const controller = new AbortController();
            abortRef.current = controller;
            setExportProgress(0);
            try {
                const blob = await exportAnimationVideo({
                    scene,
                    resolution,
                    fps,
                    drawFrame: drawAnimationFrame,
                    signal: controller.signal,
                    onProgress: (ratio) => setExportProgress(ratio),
                });
                if (exportedVideo) URL.revokeObjectURL(exportedVideo.url);
                setExportedVideo({ blob, url: URL.createObjectURL(blob) });
                setNotice(t("canvas.director3d.render.exportDone", { size: (blob.size / 1024 / 1024).toFixed(1) }));
            } catch (exportError) {
                if (exportError instanceof DirectorExportError) throw new Error(t(`canvas.director3d.render.exportError.${exportError.code}`));
                throw exportError;
            } finally {
                finishOffscreen();
                setExportProgress(null);
                abortRef.current = null;
            }
        });

    const createVideoChain = () =>
        run("video-chain", async () => {
            if (!exportedVideo) throw new Error(t("canvas.director3d.render.exportFirst"));
            const firstFrame = await ensureFrame();
            await onCreateVideoChain({ prompt: prompt.trim(), firstFrame, animationVideo: exportedVideo.blob });
            setNotice(t("canvas.director3d.render.videoChainCreated"));
        });

    const importModel = () =>
        run("import", async () => {
            const file = await pickModelFile();
            if (!file) return;
            const imported = await importModelFile(file);
            onModelImported?.(imported);
            setNotice([t("canvas.director3d.render.importDone", { name: imported.fileName }), ...imported.warnings].join("；"));
        });

    const hasCamera = Boolean(getActiveCamera(scene));

    return (
        <div className="flex flex-col gap-2 text-xs" style={{ color: theme.node.text }}>
            <p style={{ color: theme.node.muted }}>{t("canvas.director3d.render.channelNote")}</p>
            <div className="flex flex-wrap items-center gap-1.5">
                <input value={prompt} placeholder={t("canvas.director3d.render.promptPlaceholder")} className={`${inputClass} min-w-40 flex-1`} style={{ borderColor: theme.node.stroke }} onChange={(event) => setPrompt(event.target.value)} />
                <select value={mode} className={inputClass} style={{ borderColor: theme.node.stroke }} onChange={(event) => setMode(event.target.value as "fast" | "precise")}>
                    <option value="fast">{t("canvas.director3d.render.modeFast")}</option>
                    <option value="precise">{t("canvas.director3d.render.modePrecise")}</option>
                </select>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" className={actionClass} disabled={busy !== null || !hasCamera} onClick={() => void captureSample()}>
                    <ImagePlus className="size-3.5" />
                    {t("canvas.director3d.render.captureSample")}
                </button>
                {DIRECTOR_RENDER_PASSES.map((pass) => (
                    <button key={pass} type="button" className={actionClass} disabled={busy !== null || !hasCamera} onClick={() => void captureChannel(pass)}>
                        <Layers className="size-3.5" />
                        {t(`canvas.director3d.render.pass.${pass}`)}
                    </button>
                ))}
                <button type="button" className={actionClass} disabled={busy !== null || !hasCamera} onClick={() => void createImageNode()}>
                    {t("canvas.director3d.render.createImageNode")}
                </button>
                {onModelImported ? (
                    <button type="button" className={actionClass} disabled={busy !== null} title={t("canvas.director3d.render.importHint", { accept: DIRECTOR_MODEL_ACCEPT })} onClick={() => void importModel()}>
                        <Upload className="size-3.5" />
                        {t("canvas.director3d.render.importModel")}
                    </button>
                ) : null}
            </div>
            {Object.keys(previews).length > 0 ? (
                <div className="flex flex-wrap gap-2">
                    {(Object.entries(previews) as [DirectorReferenceKind, { blob: Blob; url: string }][])
                        .filter(([, preview]) => preview)
                        .map(([kind, preview]) => (
                            <figure key={kind} className="w-32">
                                <img src={preview.url} alt={t(`canvas.director3d.render.pass.${kind}`)} className="aspect-video w-full rounded object-cover" />
                                <figcaption className="mt-0.5 text-center" style={{ color: theme.node.muted }}>
                                    {t(`canvas.director3d.render.pass.${kind}`)}
                                </figcaption>
                            </figure>
                        ))}
                </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-1.5">
                <select value={resolution} className={inputClass} style={{ borderColor: theme.node.stroke }} onChange={(event) => setResolution(event.target.value as DirectorExportResolution)}>
                    <option value="720p">720p</option>
                    <option value="1080p">1080p</option>
                </select>
                <select value={fps} className={inputClass} style={{ borderColor: theme.node.stroke }} onChange={(event) => setFps(Number(event.target.value) as DirectorExportFps)}>
                    {DIRECTOR_EXPORT_FPS.map((value) => (
                        <option key={value} value={value}>
                            {value}fps
                        </option>
                    ))}
                </select>
                <button type="button" className={actionClass} disabled={busy !== null || !hasCamera} onClick={() => void exportVideo()}>
                    <Video className="size-3.5" />
                    {t("canvas.director3d.render.exportVideo")}
                </button>
                {exportProgress !== null ? (
                    <>
                        <progress value={exportProgress} max={1} className="h-2 w-32" />
                        <span className="tabular-nums">{Math.round(exportProgress * 100)}%</span>
                        <button type="button" className={actionClass} onClick={() => abortRef.current?.abort()}>
                            {t("canvas.director3d.render.cancelExport")}
                        </button>
                    </>
                ) : null}
                <button type="button" className={actionClass} disabled={busy !== null || !exportedVideo} onClick={() => void createVideoChain()}>
                    <Clapperboard className="size-3.5" />
                    {t("canvas.director3d.render.createVideoChain")}
                </button>
            </div>
            <p style={{ color: theme.node.muted }}>{t("canvas.director3d.render.exportNote")}</p>
            {exportedVideo ? <video src={exportedVideo.url} controls className="aspect-video w-64 rounded" /> : null}
            {notice ? <p style={{ color: theme.node.muted }}>{notice}</p> : null}
            {modelLoadErrors.map((loadError) => (
                <p key={loadError} className="whitespace-pre-wrap" style={{ color: theme.error.text }}>
                    {loadError}
                </p>
            ))}
            {error ? (
                <p className="whitespace-pre-wrap" style={{ color: theme.error.text }}>
                    {error}
                </p>
            ) : null}
        </div>
    );
}
