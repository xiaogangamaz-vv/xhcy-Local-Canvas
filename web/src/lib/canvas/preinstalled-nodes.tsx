import { useCallback, useEffect, useRef, useState } from "react";
import { Globe, Pin } from "lucide-react";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { registerNodeDefinitions } from "@/lib/canvas/node-registry";
import type { CanvasNodeContext, CanvasNodeDefinition } from "@/types/canvas-plugin";

/**
 * memo（便利贴）与 3D 全景的预装等价节点（ComfyReel 第二批泳道B）。
 * 仓库示例插件 plugins/canvas/sticky-note、panorama 此前未预装，用户用不到；
 * 这里以与插件完全相同的 type（sticky-note:note / panorama:viewer）注册内置等价实现，
 * 开箱可用且老画布里已有的同 type 节点直接命中。用户若另行安装同名插件，插件注册
 * 覆盖本实现；插件停用/卸载时 plugin-loader 回落重注册本实现（见 deactivatePlugin），
 * 不破坏既有插件启停与缺失占位机制。three 走 web 已有依赖动态 import，不打首包、不走 CDN。
 */

export const MEMO_NODE_TYPE = "sticky-note:note";
export const PANORAMA_NODE_TYPE = "panorama:viewer";
export const PREINSTALLED_PLUGIN_IDS: readonly string[] = ["sticky-note", "panorama"];

const MEMO_PRESET_COLORS = ["#fde68a", "#fca5a5", "#fdba74", "#a7f3d0", "#bfdbfe", "#ddd6fe", "#f9a8d4", "#e7e5e4"];
const MEMO_DEFAULT_COLOR = MEMO_PRESET_COLORS[0];

const PANORAMA_SYSTEM_PROMPT =
    "A seamless 360-degree equirectangular panorama, 2:1 aspect ratio, full spherical VR photo, " +
    "horizontally wrapping seamlessly at the left and right edges, no visible seam, no distortion artifacts, " +
    "even horizon, no text, no watermark. Scene: ";

/**
 * memo 参考节点：双击输入备注、背景色可选、空状态占位。
 * 明确不产出生成资源（定义不声明 resource）：连线仅作视觉组织，不进任何生成输入。
 */
function MemoContent({ ctx }: { ctx: CanvasNodeContext }) {
    const { t } = useTranslation();
    const [editing, setEditing] = useState(false);
    const [paletteOpen, setPaletteOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const color = ((ctx.node.metadata as Record<string, unknown> | undefined)?.pluginColor as string | undefined) || MEMO_DEFAULT_COLOR;
    const content = ctx.node.metadata?.content || "";

    useEffect(() => {
        if (!editing && !paletteOpen) return;
        const onDocDown = (event: PointerEvent) => {
            if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
                setEditing(false);
                setPaletteOpen(false);
            }
        };
        document.addEventListener("pointerdown", onDocDown, true);
        return () => document.removeEventListener("pointerdown", onDocDown, true);
    }, [editing, paletteOpen]);

    const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
    return (
        <div
            ref={rootRef}
            data-canvas-no-zoom
            className="relative flex h-full w-full flex-col rounded-2xl p-3.5"
            style={{ background: color, cursor: editing ? "text" : "move", boxShadow: "inset 0 1px 0 rgba(255,255,255,.45)" }}
            onDoubleClick={(event) => {
                event.stopPropagation();
                setEditing(true);
            }}
        >
            <div className="absolute right-2 top-2 z-10" onMouseDown={stop} onDoubleClick={stop}>
                <button
                    type="button"
                    title={t("canvas.memo.pickColor")}
                    aria-label={t("canvas.memo.pickColor")}
                    className="block size-[22px] rounded-full p-0"
                    style={{ border: "2px solid rgba(0,0,0,.25)", background: color, boxShadow: "0 1px 3px rgba(0,0,0,.2)" }}
                    onClick={() => setPaletteOpen((value) => !value)}
                />
                {paletteOpen ? (
                    <div className="absolute right-0 top-7 grid grid-cols-4 gap-1.5 rounded-xl bg-white p-2 shadow-[0_8px_24px_rgba(0,0,0,.18)]">
                        {MEMO_PRESET_COLORS.map((preset) => (
                            <button
                                key={preset}
                                type="button"
                                title={preset}
                                aria-label={preset}
                                className="size-5 rounded-full p-0"
                                style={{ background: preset, border: preset === color ? "2px solid #1c1917" : "2px solid rgba(0,0,0,.12)" }}
                                onClick={() => {
                                    ctx.updateMetadata({ pluginColor: preset } as never);
                                    setPaletteOpen(false);
                                }}
                            />
                        ))}
                    </div>
                ) : null}
            </div>
            {editing ? (
                <textarea
                    autoFocus
                    value={content}
                    placeholder={t("canvas.memo.placeholder")}
                    className="w-full flex-1 resize-none border-none bg-transparent text-[15px] leading-normal text-[#1c1917] outline-none"
                    onChange={(event) => ctx.updateMetadata({ content: event.target.value })}
                    onBlur={() => setEditing(false)}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") {
                            event.stopPropagation();
                            setEditing(false);
                        }
                    }}
                    onMouseDown={stop}
                    onPointerDown={stop}
                    onWheel={stop}
                />
            ) : (
                <div className="flex-1 select-none overflow-hidden whitespace-pre-wrap pr-6 text-[15px] leading-normal" style={{ color: content ? "#1c1917" : "rgba(28,25,23,.45)" }}>
                    {content || t("canvas.memo.empty")}
                </div>
            )}
            <div className="pt-1 text-[11px]" style={{ color: "rgba(28,25,23,.5)" }}>
                {t("canvas.memo.notGenerated")}
            </div>
        </div>
    );
}

function PanoramaViewer({ src, ctx }: { src: string; ctx: CanvasNodeContext }) {
    const { t } = useTranslation();
    const mountRef = useRef<HTMLDivElement>(null);
    const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
    const [errorText, setErrorText] = useState("");

    useEffect(() => {
        const mount = mountRef.current;
        if (!mount || !src) return;
        let disposed = false;
        let frame = 0;
        let renderer: import("three").WebGLRenderer | null = null;
        let cleanupEvents = () => {};
        let resizeObserver: ResizeObserver | null = null;
        setStatus("loading");

        import("three")
            .then((THREE) => {
                if (disposed || !mountRef.current) return;
                const scene = new THREE.Scene();
                const camera = new THREE.PerspectiveCamera(70, 1, 1, 1100);
                const target = new THREE.Vector3();
                renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
                renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
                renderer.setClearColor(0x000000, 1);
                const canvas = renderer.domElement;
                canvas.style.cssText = "width:100%;height:100%;display:block;cursor:grab";
                mount.appendChild(canvas);
                const maxTextureSide = Math.min(renderer.capabilities.maxTextureSize || 4096, 4096);
                const geometry = new THREE.SphereGeometry(500, 96, 64);
                geometry.scale(-1, 1, 1);
                const material = new THREE.MeshBasicMaterial({ color: 0xffffff });
                scene.add(new THREE.Mesh(geometry, material));

                let lon = 0;
                let lat = 0;
                let fov = 70;
                let dragging = false;
                let startX = 0;
                let startY = 0;
                let startLon = 0;
                let startLat = 0;
                const onDown = (event: PointerEvent) => {
                    dragging = true;
                    startX = event.clientX;
                    startY = event.clientY;
                    startLon = lon;
                    startLat = lat;
                    canvas.style.cursor = "grabbing";
                    canvas.setPointerCapture?.(event.pointerId);
                };
                const onMove = (event: PointerEvent) => {
                    if (!dragging) return;
                    lon = startLon - (event.clientX - startX) * 0.12;
                    lat = Math.max(-84, Math.min(84, startLat + (event.clientY - startY) * 0.12));
                };
                const onUp = () => {
                    dragging = false;
                    canvas.style.cursor = "grab";
                };
                const onWheel = (event: WheelEvent) => {
                    event.preventDefault();
                    fov = Math.max(38, Math.min(86, fov + event.deltaY * 0.035));
                };
                canvas.addEventListener("pointerdown", onDown);
                canvas.addEventListener("pointermove", onMove);
                canvas.addEventListener("pointerup", onUp);
                canvas.addEventListener("pointercancel", onUp);
                canvas.addEventListener("wheel", onWheel, { passive: false });
                cleanupEvents = () => {
                    canvas.removeEventListener("pointerdown", onDown);
                    canvas.removeEventListener("pointermove", onMove);
                    canvas.removeEventListener("pointerup", onUp);
                    canvas.removeEventListener("pointercancel", onUp);
                    canvas.removeEventListener("wheel", onWheel);
                    geometry.dispose();
                    material.dispose();
                };
                const resize = () => {
                    if (!renderer || !mountRef.current) return;
                    const width = Math.max(1, mountRef.current.clientWidth);
                    const height = Math.max(1, mountRef.current.clientHeight);
                    renderer.setSize(width, height, false);
                    camera.aspect = width / height;
                    camera.updateProjectionMatrix();
                };
                resizeObserver = new ResizeObserver(resize);
                resizeObserver.observe(mount);
                resize();
                const render = () => {
                    if (disposed || !renderer) return;
                    if (!dragging) lon += 0.02;
                    camera.fov = fov;
                    camera.updateProjectionMatrix();
                    const phi = THREE.MathUtils.degToRad(90 - lat);
                    const theta = THREE.MathUtils.degToRad(lon);
                    target.set(500 * Math.sin(phi) * Math.cos(theta), 500 * Math.cos(phi), 500 * Math.sin(phi) * Math.sin(theta));
                    camera.lookAt(target);
                    renderer.render(scene, camera);
                    frame = requestAnimationFrame(render);
                };
                render();

                const image = new Image();
                image.crossOrigin = "anonymous";
                image.onload = () => {
                    if (disposed) return;
                    try {
                        const w = image.naturalWidth || image.width;
                        const h = image.naturalHeight || image.height;
                        const scale = Math.min(1, maxTextureSide / w, maxTextureSide / h);
                        let source: HTMLImageElement | HTMLCanvasElement = image;
                        if (scale < 1) {
                            const c = document.createElement("canvas");
                            c.width = Math.max(1, Math.round(w * scale));
                            c.height = Math.max(1, Math.round(h * scale));
                            c.getContext("2d")?.drawImage(image, 0, 0, c.width, c.height);
                            source = c;
                        }
                        const texture = source instanceof HTMLCanvasElement ? new THREE.CanvasTexture(source) : new THREE.Texture(source);
                        texture.colorSpace = THREE.SRGBColorSpace;
                        texture.minFilter = THREE.LinearFilter;
                        texture.needsUpdate = true;
                        material.map = texture;
                        material.needsUpdate = true;
                        setStatus("ready");
                    } catch (error) {
                        setErrorText(error instanceof Error ? error.message : String(error));
                        setStatus("error");
                    }
                };
                image.onerror = () => {
                    if (!disposed) {
                        setErrorText(src.slice(0, 120));
                        setStatus("error");
                    }
                };
                image.src = src;
            })
            .catch((error: unknown) => {
                if (!disposed) {
                    setErrorText(error instanceof Error ? error.message : String(error));
                    setStatus("error");
                }
            });

        return () => {
            disposed = true;
            cleanupEvents();
            resizeObserver?.disconnect();
            if (frame) cancelAnimationFrame(frame);
            renderer?.domElement?.remove?.();
            renderer?.dispose?.();
            renderer?.forceContextLoss?.();
        };
    }, [src]);

    return (
        <div className="relative h-full w-full overflow-hidden rounded-2xl bg-black">
            <div ref={mountRef} data-canvas-no-zoom className="absolute inset-0" onMouseDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()} />
            {status !== "ready" ? (
                <div
                    className="pointer-events-none absolute inset-0 grid place-items-center px-4 text-center text-[13px]"
                    style={{ color: ctx.theme.node.placeholder, background: status === "error" ? "rgba(0,0,0,.6)" : `linear-gradient(135deg, ${ctx.theme.node.fill}, #000)` }}
                >
                    {status === "error" ? `${t("canvas.panorama.loadFailed")}${errorText ? `：${errorText}` : ""}` : t("canvas.panorama.loading")}
                </div>
            ) : null}
        </div>
    );
}

function PanoramaEmpty({ ctx }: { ctx: CanvasNodeContext }) {
    const { t } = useTranslation();
    const fileRef = useRef<HTMLInputElement>(null);
    const onPick = useCallback(
        (file: File | undefined) => {
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => ctx.updateMetadata({ content: String(reader.result || "") });
            reader.readAsDataURL(file);
        },
        [ctx],
    );
    const theme = ctx.theme;
    const baseBtn = "inline-flex cursor-pointer items-center gap-1.5 rounded-full px-[18px] py-[9px] text-[13px] font-semibold";
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3.5 rounded-2xl p-5" style={{ background: theme.node.fill }}>
            <Globe className="size-9" style={{ color: theme.node.muted }} />
            <div data-canvas-no-zoom className="flex gap-2.5" onMouseDown={(event) => event.stopPropagation()}>
                <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(event) => onPick(event.target.files?.[0])} />
                <button type="button" className={baseBtn} style={{ border: `1px solid ${theme.node.stroke}`, background: theme.node.panel, color: theme.node.text }} onClick={() => fileRef.current?.click()}>
                    {t("canvas.panorama.upload")}
                </button>
                <button type="button" className={baseBtn} style={{ background: theme.toolbar.activeBg, color: theme.toolbar.activeText }} onClick={() => ctx.openPanel()}>
                    {t("canvas.panorama.generate")}
                </button>
            </div>
            <span className="text-center text-xs" style={{ color: theme.node.placeholder }}>
                {t("canvas.panorama.hint")}
            </span>
        </div>
    );
}

function PanoramaContent({ ctx }: { ctx: CanvasNodeContext }) {
    const upstreamImage = ctx
        .getUpstream()
        .map((node) => node.metadata?.content)
        .find((content): content is string => typeof content === "string" && Boolean(content));
    const source = ctx.node.metadata?.content || upstreamImage || "";
    if (!source) return <PanoramaEmpty ctx={ctx} />;
    return <PanoramaViewer src={source} ctx={ctx} />;
}

export function preinstalledNodeDefinitions(): CanvasNodeDefinition[] {
    return [
        {
            type: MEMO_NODE_TYPE,
            title: i18n.t("canvas.memo.title"),
            icon: <Pin className="size-4" />,
            description: i18n.t("canvas.memo.description"),
            defaultSize: { width: 240, height: 200 },
            defaultMetadata: { content: "", pluginColor: MEMO_DEFAULT_COLOR } as never,
            minimapColor: "#f59e0b",
            hidePanel: true,
            // 不声明 resource：memo 不产出生成资源，连线仅视觉组织。
            Content: MemoContent,
        },
        {
            type: PANORAMA_NODE_TYPE,
            title: i18n.t("canvas.panorama.title"),
            icon: <Globe className="size-4" />,
            description: i18n.t("canvas.panorama.description"),
            defaultSize: { width: 480, height: 300 },
            defaultMetadata: {},
            minimapColor: "#0ea5e9",
            interactionToggle: true,
            // AI 生成走现有图片渠道的宿主生成面板，前缀约束 2:1 等距柱状全景。
            useBuiltinPanel: { mode: "image", promptPrefix: PANORAMA_SYSTEM_PROMPT, writeBackToSelf: true },
            resource: (node) => (node.metadata?.content ? { kind: "image" as const, url: node.metadata.content } : null),
            Content: PanoramaContent,
            toolbar: (ctx) => [
                { id: "panorama-generate", title: i18n.t("canvas.panorama.generateTitle"), label: i18n.t("canvas.panorama.generate"), icon: "✨", onClick: () => ctx.openPanel() },
                ...(ctx.node.metadata?.content ? [{ id: "panorama-reset", title: i18n.t("canvas.panorama.resetTitle"), label: i18n.t("canvas.panorama.reset"), icon: "🔄", onClick: () => ctx.updateMetadata({ content: "" }) }] : []),
            ],
        },
    ];
}

let registered = false;

/** 预装注册（幂等）：owner 记为 preinstalled，同名插件激活时覆盖、停用时回落。 */
export function registerPreinstalledNodes() {
    if (registered) return;
    registered = true;
    registerNodeDefinitions(preinstalledNodeDefinitions(), "preinstalled");
}

/** 同名插件停用/卸载后回落预装实现（只重注册该插件对应的定义）。 */
export function restorePreinstalledNodes(pluginId: string) {
    if (!PREINSTALLED_PLUGIN_IDS.includes(pluginId)) return;
    const type = pluginId === "sticky-note" ? MEMO_NODE_TYPE : PANORAMA_NODE_TYPE;
    registerNodeDefinitions(
        preinstalledNodeDefinitions().filter((def) => def.type === type),
        "preinstalled",
    );
    registered = true;
}
