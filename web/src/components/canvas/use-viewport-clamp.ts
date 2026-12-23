import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** 纯函数：rect 超出视口时需要的平移量（屏幕 px），margin 内完整落入。 */
export function clampRectOffset(rect: { left: number; top: number; right: number; bottom: number }, viewportWidth: number, viewportHeight: number, margin = 12): { x: number; y: number } {
    let x = 0;
    let y = 0;
    if (rect.right > viewportWidth - margin) x = viewportWidth - margin - rect.right;
    if (rect.left + x < margin) x = margin - rect.left;
    if (rect.bottom > viewportHeight - margin) y = viewportHeight - margin - rect.bottom;
    if (rect.top + y < margin) y = margin - rect.top;
    return { x, y };
}

/**
 * 浮层视口钳制（flip/shift 的 shift 半边）：挂载与尺寸/位置变化后实测 rect，
 * 把浮层平移回视口内（边距 12px）；窗口 resize 同步重测。返回累计偏移（屏幕 px），
 * 调用方按自身坐标系换算（画布坐标除以 scale、fixed 直接用、margin 平移直接用）。
 * deps 变化（锚点移动）时清零重测，避免旧偏移残留。
 */
export function useViewportClamp<T extends HTMLElement>(deps: unknown[] = []) {
    const ref = useRef<T | null>(null);
    const [offset, setOffset] = useState({ x: 0, y: 0 });
    const offsetRef = useRef(offset);
    offsetRef.current = offset;

    useLayoutEffect(() => {
        setOffset({ x: 0, y: 0 });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, deps);

    useEffect(() => {
        const measure = () => {
            const el = ref.current;
            if (!el) return;
            const rect = el.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const add = clampRectOffset(rect, window.innerWidth, window.innerHeight);
            if (Math.abs(add.x) < 0.5 && Math.abs(add.y) < 0.5) return;
            setOffset({ x: offsetRef.current.x + add.x, y: offsetRef.current.y + add.y });
        };
        measure();
        const raf = requestAnimationFrame(measure);
        window.addEventListener("resize", measure);
        const observer = typeof ResizeObserver !== "undefined" && ref.current ? new ResizeObserver(measure) : null;
        if (observer && ref.current) observer.observe(ref.current);
        return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener("resize", measure);
            observer?.disconnect();
        };
    });

    return [ref, offset] as const;
}
