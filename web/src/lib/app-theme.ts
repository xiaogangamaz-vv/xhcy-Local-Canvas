import type { ThemeConfig } from "antd";
import { theme as antdTheme } from "antd";

// antd 控件与画布 Hercules 定版同一口径：近黑底/灰阶卡/细边框/大圆角、
// 白色（浅色下黑色）主按钮，颜色只给状态与选中。数值与 canvas-theme.ts、
// globals.css 的语义变量对齐，业务组件不再各自写 stone/white 硬编码。
// 全局 antd 中性灰阶（Hercules 定版：近黑底、灰阶卡、细边框、大圆角、白色主按钮，
// 颜色只给状态/选中）。色值与 canvas-theme.ts 的 canvasThemes、globals.css 的
// shadcn 变量同一口径；页面/组件不要再硬编码 stone/slate/彩色，统一走这里的 token。
const neutral = {
    light: {
        primary: "#171717",
        primaryHover: "#000000",
        primaryText: "#ffffff",
        layoutBg: "#f5f5f5",
        containerBg: "#ffffff",
        elevatedBg: "#ffffff",
        spotlightBg: "#171717",
        border: "#e0e0e0",
        borderSecondary: "#ebebeb",
        text: "#262626",
        textSecondary: "#737373",
        textTertiary: "#a3a3a3",
        fill: "#e5e5e5",
        tagText: "#525252",
        fillSecondary: "rgba(23, 23, 23, 0.06)",
        fillTertiary: "rgba(23, 23, 23, 0.04)",
        fillQuaternary: "rgba(23, 23, 23, 0.02)",
        itemHoverBg: "rgba(23, 23, 23, 0.06)",
        itemSelectedBg: "rgba(23, 23, 23, 0.1)",
        itemSelectedHoverBg: "rgba(23, 23, 23, 0.14)",
        itemText: "#171717",
        tableSelectedBg: "rgba(17, 17, 17, 0.05)",
        tableSelectedHoverBg: "rgba(17, 17, 17, 0.08)",
        shadow: "0 8px 28px rgba(15, 15, 15, 0.12)",
        shadowSecondary: "0 6px 20px rgba(15, 15, 15, 0.1)",
    },
    dark: {
        primary: "#fafafa",
        primaryHover: "#ffffff",
        primaryText: "#171717",
        layoutBg: "#0a0a0a",
        containerBg: "#171717",
        elevatedBg: "#1a1a1a",
        spotlightBg: "#262626",
        border: "#2e2e2e",
        borderSecondary: "#262626",
        text: "#fafafa",
        textSecondary: "#a3a3a3",
        textTertiary: "#737373",
        fill: "#333333",
        tagText: "#d4d4d4",
        fillSecondary: "rgba(250, 250, 250, 0.08)",
        fillTertiary: "rgba(250, 250, 250, 0.06)",
        fillQuaternary: "rgba(250, 250, 250, 0.04)",
        itemHoverBg: "rgba(250, 250, 250, 0.08)",
        itemSelectedBg: "rgba(250, 250, 250, 0.12)",
        itemSelectedHoverBg: "rgba(250, 250, 250, 0.16)",
        itemText: "#fafafa",
        tableSelectedBg: "rgba(255, 255, 255, 0.08)",
        tableSelectedHoverBg: "rgba(255, 255, 255, 0.12)",
        shadow: "0 8px 28px rgba(0, 0, 0, 0.5)",
        shadowSecondary: "0 6px 20px rgba(0, 0, 0, 0.45)",
    },
};

// 状态色全站一口径（与 canvasThemes.error.strong 一致），只用于成功/警告/失败状态。
const status = {
    success: "#22c55e",
    warning: "#f59e0b",
    error: "#ef4444",
};

export function getAntThemeConfig(dark: boolean): ThemeConfig {
    const color = dark ? neutral.dark : neutral.light;

    return {
        algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        cssVar: { key: dark ? "xhcy-canvas-dark" : "xhcy-canvas-light" },
        token: {
            // 与 globals.css 的全局字体栈同一口径：思源黑体 SC（本机 local）→ 随包分发的 Noto Sans SC（同一字型设计），均为 SIL OFL 1.1。
            fontFamily: '"Source Han Sans SC", "Noto Sans SC", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif',
            colorPrimary: color.primary,
            colorInfo: color.primary,
            colorLink: color.primary,
            colorLinkHover: color.primaryHover,
            colorLinkActive: color.primary,
            colorTextLightSolid: color.primaryText,
            colorSuccess: status.success,
            colorWarning: status.warning,
            colorError: status.error,
            colorBgLayout: color.layoutBg,
            colorBgContainer: color.containerBg,
            colorBgElevated: color.elevatedBg,
            colorBgSpotlight: color.spotlightBg,
            colorBorder: color.border,
            colorBorderSecondary: color.borderSecondary,
            colorText: color.text,
            colorTextSecondary: color.textSecondary,
            colorTextTertiary: color.textTertiary,
            colorFill: color.fill,
            colorTextQuaternary: color.textTertiary,
            colorFillSecondary: color.fillSecondary,
            colorFillTertiary: color.fillTertiary,
            colorFillQuaternary: color.fillQuaternary,
            controlItemBgHover: color.itemHoverBg,
            controlItemBgActive: color.itemSelectedBg,
            controlItemBgActiveHover: color.itemSelectedHoverBg,
            borderRadius: 10,
            borderRadiusLG: 16,
            borderRadiusSM: 8,
            // 大圆角语言：控件 10、卡片/弹层 16、小件 8（globals.css 另给
            // Message/Tooltip/Drawer 浮层形态，token 覆盖不到的边框/半径在那里）。
            borderRadiusXS: 6,
            boxShadow: color.shadow,
            boxShadowSecondary: color.shadowSecondary,
            boxShadowTertiary: color.shadowSecondary,
        },
        components: {
            Button: {
                primaryShadow: "none",
                defaultShadow: "none",
                borderRadius: 999,
                borderRadiusSM: 999,
                borderRadiusLG: 999,
                dangerShadow: "none",
            },
            Drawer: {
                colorBgElevated: color.elevatedBg,
            },
            Tabs: {
                itemColor: color.textSecondary,
                itemHoverColor: color.text,
                itemSelectedColor: color.text,
                itemActiveColor: color.text,
                inkBarColor: color.primary,
                cardBg: color.fillTertiary,
            },
            Segmented: {
                trackBg: color.fillSecondary,
                itemColor: color.textSecondary,
                itemHoverColor: color.text,
                itemHoverBg: color.itemHoverBg,
                itemSelectedBg: color.primary,
                itemSelectedColor: color.primaryText,
            },
            Switch: {
                colorPrimary: color.primary,
                colorPrimaryHover: color.primaryHover,
                handleBg: color.primaryText,
            },
            Radio: {
                colorPrimary: color.primary,
                dotColorDisabled: color.textTertiary,
            },
            Checkbox: {
                colorPrimary: color.primary,
                colorPrimaryHover: color.primaryHover,
            },
            Input: {
                colorBgContainer: color.containerBg,
                activeBorderColor: color.primary,
                hoverBorderColor: color.textTertiary,
                activeShadow: "none",
            },
            Progress: {
                defaultColor: color.primary,
                remainingColor: color.fillSecondary,
            },
            Alert: {
                borderRadiusLG: 16,
            },
            Card: {
                headerBg: "transparent",
                actionsBg: color.fillQuaternary,
                extraColor: color.textSecondary,
            },
            Dropdown: {
                colorBgElevated: color.elevatedBg,
                colorText: color.itemText,
                controlItemBgHover: color.itemHoverBg,
                controlItemBgActive: color.itemSelectedBg,
                controlItemBgActiveHover: color.itemSelectedHoverBg,
            },
            Menu: {
                popupBg: color.elevatedBg,
                itemActiveBg: color.itemSelectedBg,
                itemHoverBg: color.itemHoverBg,
                itemSelectedBg: color.itemSelectedBg,
                itemSelectedColor: color.itemText,
                darkPopupBg: neutral.dark.elevatedBg,
                darkItemHoverBg: neutral.dark.itemHoverBg,
                darkItemSelectedBg: neutral.dark.itemSelectedBg,
                darkItemSelectedColor: neutral.dark.itemText,
            },
            // Drawer 无背景色组件 token，底色走 colorBgElevated；贴边圆角在 globals.css。
            Modal: {
                contentBg: color.elevatedBg,
                headerBg: color.elevatedBg,
                footerBg: color.elevatedBg,
                titleColor: color.text,
            },
            Message: {
                contentBg: color.elevatedBg,
                contentPadding: "10px 16px",
            },
            Pagination: {
                itemBg: "transparent",
                itemLinkBg: "transparent",
                itemActiveBg: color.primary,
                itemActiveColor: color.primaryText,
                itemActiveColorHover: color.primaryText,
                itemInputBg: color.containerBg,
            },
            Select: {
                optionActiveBg: color.itemHoverBg,
                optionSelectedBg: color.itemSelectedBg,
                optionSelectedColor: color.itemText,
            },
            Table: {
                headerBg: color.fillTertiary,
                headerColor: color.textSecondary,
                rowHoverBg: color.itemHoverBg,
                rowSelectedBg: color.tableSelectedBg,
                rowSelectedHoverBg: color.tableSelectedHoverBg,
                borderColor: color.borderSecondary,
            },
            Tag: {
                defaultBg: color.fillTertiary,
                defaultColor: color.tagText,
            },
            Tooltip: {
                maxWidth: 320,
            },
        },
    };
}
