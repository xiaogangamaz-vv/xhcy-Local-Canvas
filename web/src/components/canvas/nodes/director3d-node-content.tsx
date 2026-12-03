import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { App } from "antd";
import { Clapperboard, ImageDown } from "lucide-react";
import { nanoid } from "nanoid";

import { imageMetadata } from "@/lib/canvas/canvas-node-factory";
import { createDefaultDirectorScene, getActiveCamera, sanitizeDirectorScene, type DirectorSceneState } from "@/lib/canvas/director3d/scene";
import { uploadImage } from "@/services/image-storage";
import { CanvasNodeType } from "@/types/canvas";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";
import type { DirectorViewportHandle } from "../director3d/director3d-viewport";

// three.js 只在画布上真有导演台节点时才加载，不进首屏主包。
const DirectorViewport = lazy(async () => ({ default: (await import("../director3d/director3d-viewport")).DirectorViewport }));
const DirectorEditor = lazy(async () => ({ default: (await import("../director3d/director3d-editor")).DirectorEditor }));

/**
 * 3D 导演台节点：面上是当前机位的实时预览（摆位构图的出图口径），点「打开导演台」
 * 进全屏编辑器摆物体/机位；「截图到画布」把当前机位视角落成图片节点供生成参考。
 * 场景状态存 metadata.directorScene，读出经 sanitizeDirectorScene 消毒。
 */
export function Director3dNodeContent({ node, theme, pluginContext, onMetadataChange }: CanvasNodeContentProps) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const viewportRef = useRef<DirectorViewportHandle | null>(null);
    const [editorOpen, setEditorOpen] = useState(false);
    const [capturing, setCapturing] = useState(false);
    const scene = sanitizeDirectorScene(node.metadata?.directorScene);

    // 首次渲染时把默认场景落盘，稳定物体/机位 id（消毒回退的默认场景每次生成的 id 不同）。
    const hasScene = node.metadata?.directorScene !== undefined;
    useEffect(() => {
        if (!hasScene) onMetadataChange?.(node.id, { directorScene: createDefaultDirectorScene() });
    }, [hasScene, node.id, onMetadataChange]);

    const commitScene = (next: DirectorSceneState) => onMetadataChange?.(node.id, { directorScene: next });

    const landScreenshot = async (blob: Blob) => {
        const uploaded = await uploadImage(blob);
        const imageId = nanoid();
        const camera = getActiveCamera(scene);
        pluginContext?.applyOps([
            {
                type: "add_node",
                id: imageId,
                nodeType: CanvasNodeType.Image,
                title: t("canvas.director3d.shotTitle", { name: camera?.name ?? node.title }),
                position: { x: node.position.x + node.width + 40, y: node.position.y },
                metadata: imageMetadata(uploaded),
            },
            { type: "connect_nodes", fromNodeId: node.id, toNodeId: imageId },
        ]);
        message.success(t("canvas.director3d.captureLanded"));
    };

    const captureFromPreview = async () => {
        setCapturing(true);
        try {
            const blob = await viewportRef.current?.capture(1280, 720);
            if (blob) await landScreenshot(blob);
            else message.error(t("canvas.director3d.captureFailed"));
        } catch (error) {
            message.error(error instanceof Error ? error.message : String(error));
        } finally {
            setCapturing(false);
        }
    };

    const barButtonClass = "flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50";

    return (
        <div className="relative flex h-full w-full flex-col overflow-hidden">
            <div className="pointer-events-none min-h-0 flex-1">
                <Suspense fallback={null}>
                    <DirectorViewport
                        ref={viewportRef}
                        scene={scene}
                        editable={false}
                        followCamera
                        transformMode="translate"
                        selectedObjectId={null}
                        onSelectObject={() => undefined}
                        onCommitScene={commitScene}
                    />
                </Suspense>
            </div>
            <div
                className="flex shrink-0 items-center gap-1 px-2 py-1.5"
                style={{ color: theme.node.text, borderTop: `1px solid ${theme.node.stroke}` }}
                onMouseDown={(event) => event.stopPropagation()}
            >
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
                        onCaptureBlob={async (blob) => {
                            try {
                                await landScreenshot(blob);
                            } catch (error) {
                                message.error(error instanceof Error ? error.message : String(error));
                            }
                        }}
                    />
                </Suspense>
            ) : null}
        </div>
    );
}
