// 导演台视口按需渲染调度（性能批泳道 1）：静态场景零帧渲染，只在失效点
// invalidate 后排一帧；暂停（编辑器打开时卡片视口 / 离屏导出期间）与不可见
// （IntersectionObserver / 标签页隐藏）时 dirty 保留不丢，恢复后自动补画一帧。
// 纯状态机 + 注入 rAF/渲染回调，可单测；视口组件负责把失效点收口到这里。

export type DirectorRenderScheduler = {
    /** 标记画面过期并排一帧（多次调用合并为一帧；暂停/不可见时只记 dirty）。 */
    invalidate: () => void;
    /** 暂停渲染（编辑器打开时的卡片视口、离屏截图/导出期间）。恢复时 dirty 自动补画。 */
    setSuspended: (suspended: boolean) => void;
    /** 可见性门控（IntersectionObserver + document.hidden 合并后传入）。恢复可见时 dirty 自动补画。 */
    setVisible: (visible: boolean) => void;
    /** 卸载后调用：取消待排帧，后续 invalidate 不再排帧。 */
    dispose: () => void;
    /** 是否有未画的 dirty（测试/诊断用）。 */
    isDirty: () => boolean;
};

export function createDirectorRenderScheduler(options: {
    requestFrame: (callback: () => void) => number;
    cancelFrame: (id: number) => void;
    render: () => void;
}): DirectorRenderScheduler {
    let dirty = false;
    let suspended = false;
    let visible = true;
    let disposed = false;
    let frameId: number | null = null;

    const cancelPending = () => {
        if (frameId !== null) {
            options.cancelFrame(frameId);
            frameId = null;
        }
    };

    const schedule = () => {
        if (disposed || frameId !== null || !dirty || suspended || !visible) return;
        frameId = options.requestFrame(() => {
            frameId = null;
            if (disposed || suspended || !visible || !dirty) return;
            // 先清 dirty 再渲染：渲染中触发的 invalidate（如 controls change）排下一帧，不被吞。
            dirty = false;
            options.render();
        });
    };

    return {
        invalidate: () => {
            if (disposed) return;
            dirty = true;
            schedule();
        },
        setSuspended: (next) => {
            if (disposed || suspended === next) return;
            suspended = next;
            if (suspended) cancelPending();
            else schedule();
        },
        setVisible: (next) => {
            if (disposed || visible === next) return;
            visible = next;
            if (!visible) cancelPending();
            else schedule();
        },
        dispose: () => {
            disposed = true;
            cancelPending();
        },
        isDirty: () => dirty,
    };
}

/** 视口像素比：编辑器上限 2，节点卡片预览传上限 1.5 降缓冲；dpr 异常（0/NaN）回退 1。 */
export function directorPixelRatio(devicePixelRatio: number, cap: number): number {
    const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
    return Math.min(dpr, cap);
}
