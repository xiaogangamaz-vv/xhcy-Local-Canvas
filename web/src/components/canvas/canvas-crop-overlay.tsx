import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";

import { CROP_HANDLES, moveCrop, resizeCrop, type CropHandle, type CropRect } from "@/lib/canvas/crop-rect";

/**
 * 裁剪框手柄层（ComfyReel 中项 #15）：图片裁剪弹窗、全屏查看器、视频播放器裁剪共用。
 * 父容器须为 relative 且与媒体同尺寸；坐标归一化，拖拽数学走 lib/canvas/crop-rect。
 */
export function CanvasCropOverlay({ crop, onChange, aspectRatio = null }: { crop: CropRect; onChange: (crop: CropRect) => void; aspectRatio?: number | null }) {
    const { t } = useTranslation();
    const abortRef = useRef<AbortController | null>(null);

    const startDrag = (mode: "move" | "resize", event: ReactPointerEvent, handle?: CropHandle) => {
        const box = (event.currentTarget as HTMLElement).closest("[data-crop-stage]")?.getBoundingClientRect();
        if (!box) return;
        event.preventDefault();
        event.stopPropagation();
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        const start = { x: event.clientX, y: event.clientY, crop };
        const move = (moveEvent: PointerEvent) => {
            const dx = (moveEvent.clientX - start.x) / box.width;
            const dy = (moveEvent.clientY - start.y) / box.height;
            onChange(mode === "move" ? moveCrop(start.crop, dx, dy) : resizeCrop(start.crop, dx, dy, handle || "se", aspectRatio, box));
        };
        const stop = () => controller.abort();
        document.addEventListener("pointermove", move, { signal: controller.signal });
        document.addEventListener("pointerup", stop, { signal: controller.signal });
        document.addEventListener("pointercancel", stop, { signal: controller.signal });
    };

    return (
        <>
            <div className="pointer-events-none absolute inset-x-0 top-0 bg-black/55" style={{ height: `${crop.y * 100}%` }} />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/55" style={{ height: `${(1 - crop.y - crop.height) * 100}%` }} />
            <div className="pointer-events-none absolute bg-black/55" style={{ left: 0, top: `${crop.y * 100}%`, width: `${crop.x * 100}%`, height: `${crop.height * 100}%` }} />
            <div className="pointer-events-none absolute bg-black/55" style={{ right: 0, top: `${crop.y * 100}%`, width: `${(1 - crop.x - crop.width) * 100}%`, height: `${crop.height * 100}%` }} />
            <div
                data-crop-box="true"
                className="absolute cursor-move border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,.3),0_0_28px_rgba(0,0,0,.28)]"
                style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.width * 100}%`, height: `${crop.height * 100}%` }}
                onPointerDown={(event) => startDrag("move", event)}
            >
                <div className="pointer-events-none absolute inset-x-0 top-1/3 border-t border-white/50" />
                <div className="pointer-events-none absolute inset-x-0 top-2/3 border-t border-white/50" />
                <div className="pointer-events-none absolute inset-y-0 left-1/3 border-l border-white/50" />
                <div className="pointer-events-none absolute inset-y-0 left-2/3 border-l border-white/50" />
                {CROP_HANDLES.map((handle) => (
                    <button
                        key={handle}
                        type="button"
                        data-crop-handle={handle}
                        className="absolute size-3 rounded-full border border-black bg-white"
                        style={handleStyle(handle)}
                        onPointerDown={(event) => startDrag("resize", event, handle)}
                        aria-label={t("canvas.editors.adjustCrop")}
                    />
                ))}
            </div>
        </>
    );
}

function handleStyle(handle: CropHandle) {
    const top = handle.includes("n") ? "-6px" : handle.includes("s") ? "calc(100% - 6px)" : "calc(50% - 6px)";
    const left = handle.includes("w") ? "-6px" : handle.includes("e") ? "calc(100% - 6px)" : "calc(50% - 6px)";
    return { top, left, cursor: `${handle}-resize` };
}
