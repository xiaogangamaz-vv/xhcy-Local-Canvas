import { create } from "zustand";
import { persist } from "zustand/middleware";

// 画布观看偏好（用户级、跨项目）：与主题同口径走 zustand persist + localStorage，
// 只存极小的简单配置。项目级外观开关（图片信息/标题常显）仍在 CanvasProject 里。
type CanvasPreferencesStore = {
    /** 悬停播放视频：默认关，维持点击播放、不打扰；开启后悬停静音预览、移开暂停。 */
    videoHoverPlay: boolean;
    setVideoHoverPlay: (enabled: boolean) => void;
};

export const useCanvasPreferencesStore = create<CanvasPreferencesStore>()(
    persist(
        (set) => ({
            videoHoverPlay: false,
            setVideoHoverPlay: (videoHoverPlay) => set({ videoHoverPlay }),
        }),
        { name: "xhcy-canvas:preferences_store" },
    ),
);
