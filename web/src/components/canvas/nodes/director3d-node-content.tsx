import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { App } from "antd";
import { Clapperboard, Globe, ImageDown } from "lucide-react";
import { nanoid } from "nanoid";

import { imageMetadata, videoMetadata } from "@/lib/canvas/canvas-node-factory";
import { registerDirectorCaptureHandler } from "@/lib/canvas/director3d/capture-registry";
import type { DirectorRenderPass } from "@/lib/canvas/director3d/render-passes";
import { createDefaultDirectorScene, getActiveCamera, sanitizeDirectorScene, type DirectorSceneState } from "@/lib/canvas/director3d/scene";
import { appendDirectorShot } from "@/lib/canvas/director3d/scene-ops";
import { uploadMediaFile } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";
import { resolveModelForCapability, useEffectiveConfig } from "@/stores/use-config-store";
import { CanvasNodeType } from "@/types/canvas";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";
import type { DirectorViewportHandle } from "../director3d/director3d-viewport";
import type { DirectorImageNodeRequest, DirectorVideoChainRequest } from "../director3d/render-chain-panel";

// three.js 只在画布上真有导演台节点时才加载，不进首屏主包。
const DirectorViewport = lazy(async () => ({ default: (await import("../director3d/director3d-viewport")).DirectorViewport }));
const DirectorEditor = lazy(async () => ({ default: (await import("../director3d/director3d-editor")).DirectorEditor }));

// 卡片预览无选中态：模块级空数组常量，避免每次渲染新引用打穿视口同步 effect。
const EMPTY_SELECTED_OBJECT_IDS: readonly string[] = [];
// 卡片预览不可点选，稳定空回调（内联箭头会让视口 props 每帧换新）。
function ignoreSelectObject() {}

/**
 * 3D 导演台节点：面上是当前机位的实时预览（摆位构图的出图口径），点「打开导演台」
 * 进全屏编辑器摆物体/机位；「截图到画布」把当前机位视角落成图片节点供生成参考，
 * 并记入 scene.shots（机位名+时间+图片节点 id）供编辑器截图列表管理/重发。
 * 连入图片节点时可一键设为全景背景（读上游图片 metadata.content，与风格节点同机制）。
 * 场景状态存 metadata.directorScene，读出经 sanitizeDirectorScene 消毒。
 */
export function Director3dNodeContent({ node, theme, pluginContext, onMetadataChange }: CanvasNodeContentProps) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const effectiveConfig = useEffectiveConfig();
    const viewportRef = useRef<DirectorViewportHandle | null>(null);
    const [editorOpen, setEditorOpen] = useState(false);
    const [capturing, setCapturing] = useState(false);
    // 消毒全量新建 scene 对象：metadata 未变时复用，避免页面每帧重渲染连带视口全量同步。
    const rawScene = node.metadata?.directorScene;
    const scene = useMemo(() => sanitizeDirectorScene(rawScene), [rawScene]);
    // 截图落账要读最新场景（编辑器内连续截图时 scene 闭包可能滞后一拍）。
    const sceneRef = useRef(scene);
    sceneRef.current = scene;

    // 首次渲染时把默认场景落盘，稳定物体/机位 id（消毒回退的默认场景每次生成的 id 不同）。
    const hasScene = node.metadata?.directorScene !== undefined;
    useEffect(() => {
        if (!hasScene) onMetadataChange?.(node.id, { directorScene: createDefaultDirectorScene() });
    }, [hasScene, node.id, onMetadataChange]);

    const commitScene = useCallback((next: DirectorSceneState) => onMetadataChange?.(node.id, { directorScene: next }), [node.id, onMetadataChange]);
    const onModelLoadError = useCallback((_objectId: string, errorMessage: string) => message.error(errorMessage), [message]);

    const upstreamImage = pluginContext?.getUpstream().find((item) => item.type === CanvasNodeType.Image && item.metadata?.content);
    const upstreamImageUrl = upstreamImage?.metadata?.content;
    const panoramaIsUpstream = Boolean(upstreamImageUrl) && scene.panorama?.imageUrl === upstreamImageUrl;

    const landScreenshot = async (blob: Blob, cameraId: string | null, pass?: DirectorRenderPass) => {
        const uploaded = await uploadImage(blob);
        const imageId = nanoid();
        const current = sceneRef.current;
        const camera = (cameraId ? current.cameras.find((item) => item.id === cameraId) : null) ?? getActiveCamera(current);
        pluginContext?.applyOps([
            {
                type: "add_node",
                id: imageId,
                nodeType: CanvasNodeType.Image,
                title: pass ? t(`canvas.director3d.render.refTitle.${pass}`) : t("canvas.director3d.shotTitle", { name: camera?.name ?? node.title }),
                position: { x: node.position.x + node.width + 40, y: node.position.y },
                metadata: imageMetadata(uploaded),
            },
            { type: "connect_nodes", fromNodeId: node.id, toNodeId: imageId },
        ]);
        if (!pass) {
            commitScene(
                appendDirectorShot(current, {
                    cameraId: camera?.id ?? null,
                    cameraName: camera?.name ?? node.title,
                    createdAt: new Date().toISOString(),
                    nodeId: imageId,
                }),
            );
        }
        message.success(t("canvas.director3d.captureLanded"));
        return { imageNodeId: imageId, cameraName: camera?.name ?? null };
    };

    // Agent 截图句柄注册（收尾批泳道 F）：节点面预览视口挂载期间，director_capture /
    // director_render_pass 经 capture-registry 真渲染落图片节点；卸载即注销，
    // Agent 侧拿到明示不可用 + 手动替代路径，不冒充已截图。
    const landRef = useRef(landScreenshot);
    landRef.current = landScreenshot;
    useEffect(() => {
        return registerDirectorCaptureHandler(node.id, {
            capture: async (cameraId) => {
                const blob = await viewportRef.current?.capture(1280, 720, cameraId ?? undefined);
                if (!blob) throw new Error(t("canvas.director3d.captureFailed"));
                return landRef.current(blob, cameraId ?? getActiveCamera(sceneRef.current)?.id ?? null);
            },
            capturePass: async (pass) => {
                const blob = await viewportRef.current?.capturePass(pass, 1280, 720);
                if (!blob) throw new Error(t("canvas.director3d.render.captureFailed"));
                return landRef.current(blob, getActiveCamera(sceneRef.current)?.id ?? null, pass);
            },
        });
        // t 随语言变化不重注册：句柄内文案只用于失败显形，语言切换后下次挂载生效。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [node.id]);

    // 渲染链落画布（第五批集成）：参考图上传落图片节点并连入图片生成配置节点，
    // 提示词预填、不自动生成，用户核对模型/渠道后自行点生成。失败抛回面板显形。
    const createImageNodeFromRender = async (request: DirectorImageNodeRequest) => {
        if (!pluginContext) throw new Error(t("canvas.director3d.render.noCanvasHost"));
        const uploaded = await Promise.all(request.references.map(async (reference) => ({ kind: reference.kind, image: await uploadImage(reference.blob) })));
        const configId = nanoid();
        const refX = node.position.x + node.width + 40;
        const ops: Parameters<typeof pluginContext.applyOps>[0] = uploaded.map((entry, index) => ({
            type: "add_node" as const,
            id: `${configId}-ref-${index}`,
            nodeType: CanvasNodeType.Image,
            title: t(`canvas.director3d.render.refTitle.${entry.kind}`),
            position: { x: refX, y: node.position.y + index * 280 },
            metadata: imageMetadata(entry.image),
        }));
        ops.push({
            type: "add_node",
            id: configId,
            nodeType: CanvasNodeType.Config,
            title: t("canvas.director3d.render.imageNodeTitle"),
            position: { x: refX + 380, y: node.position.y },
            metadata: { prompt: request.prompt, composerContent: request.prompt, generationMode: "image", model: resolveModelForCapability(effectiveConfig, undefined, "image"), count: 1 },
        });
        for (let index = 0; index < uploaded.length; index++) ops.push({ type: "connect_nodes", fromNodeId: `${configId}-ref-${index}`, toNodeId: configId });
        pluginContext.applyOps(ops);
        message.success(t("canvas.director3d.render.imageNodeCreated"));
    };

    // 视频节点链：首帧图节点 + 动画视频节点连入视频生成配置节点，提示词预填、不自动生成。
    const createVideoChainFromRender = async (request: DirectorVideoChainRequest) => {
        if (!pluginContext) throw new Error(t("canvas.director3d.render.noCanvasHost"));
        const [firstFrame, animationVideo] = await Promise.all([uploadImage(request.firstFrame), uploadMediaFile(request.animationVideo, "director-animation")]);
        const configId = nanoid();
        const firstFrameId = `${configId}-first-frame`;
        const videoId = `${configId}-animation`;
        const refX = node.position.x + node.width + 40;
        pluginContext.applyOps([
            {
                type: "add_node",
                id: firstFrameId,
                nodeType: CanvasNodeType.Image,
                title: t("canvas.director3d.render.firstFrameTitle"),
                position: { x: refX, y: node.position.y },
                metadata: imageMetadata(firstFrame),
            },
            {
                type: "add_node",
                id: videoId,
                nodeType: CanvasNodeType.Video,
                title: t("canvas.director3d.render.animationVideoTitle"),
                position: { x: refX, y: node.position.y + 280 },
                metadata: videoMetadata(animationVideo),
            },
            {
                type: "add_node",
                id: configId,
                nodeType: CanvasNodeType.Config,
                title: t("canvas.director3d.render.videoNodeTitle"),
                position: { x: refX + 460, y: node.position.y },
                metadata: { prompt: request.prompt, composerContent: request.prompt, generationMode: "video", model: resolveModelForCapability(effectiveConfig, undefined, "video"), count: 1 },
            },
            { type: "connect_nodes", fromNodeId: firstFrameId, toNodeId: configId },
            { type: "connect_nodes", fromNodeId: videoId, toNodeId: configId },
        ]);
        message.success(t("canvas.director3d.render.videoChainCreated"));
    };

    const captureFromPreview = async () => {
        setCapturing(true);
        try {
            const blob = await viewportRef.current?.capture(1280, 720);
            if (blob) await landScreenshot(blob, getActiveCamera(sceneRef.current)?.id ?? null);
            else message.error(t("canvas.director3d.captureFailed"));
        } catch (error) {
            message.error(error instanceof Error ? error.message : String(error));
        } finally {
            setCapturing(false);
        }
    };

    const setUpstreamAsPanorama = () => {
        if (!upstreamImageUrl) return;
        const base = scene.panorama ?? { imageUrl: null, rotationY: 0, radius: 30, skyColor: "#171512" };
        commitScene({ ...scene, panorama: { ...base, imageUrl: upstreamImageUrl } });
        message.success(t("canvas.director3d.panoramaSetFromUpstream"));
    };

    const barButtonClass = "flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50";

    return (
        <div className="relative flex h-full w-full flex-col overflow-hidden">
            <div className="pointer-events-none min-h-0 flex-1">
                <Suspense fallback={null}>
                    {/* 卡片态：像素比上限 1.5 降缓冲；编辑器打开时暂停卡片渲染避免双循环，关闭恢复补画。 */}
                    <DirectorViewport ref={viewportRef} scene={scene} editable={false} followCamera transformMode="translate" selectedObjectIds={EMPTY_SELECTED_OBJECT_IDS} onSelectObject={ignoreSelectObject} onCommitScene={commitScene} onModelLoadError={onModelLoadError} suspended={editorOpen} maxPixelRatio={1.5} />
                </Suspense>
            </div>
            {upstreamImageUrl && !panoramaIsUpstream ? (
                <div className="flex shrink-0 items-center gap-1 px-2 py-1 text-[11px]" style={{ color: theme.node.text, borderTop: `1px solid ${theme.node.stroke}` }} onMouseDown={(event) => event.stopPropagation()}>
                    <Globe className="size-3.5 shrink-0 opacity-60" />
                    <span className="min-w-0 flex-1 truncate" style={{ color: theme.node.muted }}>
                        {t("canvas.director3d.upstreamPanoramaHint", { name: upstreamImage?.title ?? "" })}
                    </span>
                    <button type="button" className={barButtonClass} onClick={setUpstreamAsPanorama}>
                        {t("canvas.director3d.setAsPanorama")}
                    </button>
                </div>
            ) : null}
            <div className="flex shrink-0 items-center gap-1 px-2 py-1.5" style={{ color: theme.node.text, borderTop: `1px solid ${theme.node.stroke}` }} onMouseDown={(event) => event.stopPropagation()}>
                <span className="min-w-0 flex-1 truncate text-[11px]" style={{ color: theme.node.muted }}>
                    {t("canvas.director3d.stats", { objects: scene.objects.length, cameras: scene.cameras.length, active: getActiveCamera(scene)?.name ?? "—" })}
                </span>
                <button type="button" className={barButtonClass} disabled={capturing} onClick={() => void captureFromPreview()}>
                    <ImageDown className="size-3.5" />
                    {t("canvas.director3d.captureToCanvas")}
                </button>
                <button type="button" className={barButtonClass} onClick={() => setEditorOpen(true)}>
                    <Clapperboard className="size-3.5" />
                    {t("canvas.director3d.openEditor")}
                </button>
            </div>
            {editorOpen ? (
                <Suspense fallback={null}>
                    <DirectorEditor
                        open={editorOpen}
                        scene={scene}
                        onSceneChange={commitScene}
                        onClose={() => setEditorOpen(false)}
                        onCaptureBlob={async (blob, cameraId) => {
                            await landScreenshot(blob, cameraId);
                        }}
                        onCreateImageNode={createImageNodeFromRender}
                        onCreateVideoChain={createVideoChainFromRender}
                    />
                </Suspense>
            ) : null}
        </div>
    );
}
