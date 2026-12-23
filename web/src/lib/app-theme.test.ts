// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { getAntThemeConfig } from "./app-theme";

describe("getAntThemeConfig 中性灰阶（批3b 站级页面/浮层）", () => {
    test("深色：近黑底、灰阶卡、白色主按钮", () => {
        const config = getAntThemeConfig(true);
        expect(config.token?.colorBgLayout).toBe("#0a0a0a");
        expect(config.token?.colorBgContainer).toBe("#171717");
        expect(config.token?.colorBgElevated).toBe("#1a1a1a");
        expect(config.token?.colorPrimary).toBe("#fafafa");
        expect(config.token?.colorTextLightSolid).toBe("#171717");
        expect(config.token?.colorBorder).toBe("#2e2e2e");
    });

    test("浅色保留：浅灰底、白卡、黑色主按钮", () => {
        const config = getAntThemeConfig(false);
        expect(config.token?.colorBgLayout).toBe("#f5f5f5");
        expect(config.token?.colorBgContainer).toBe("#ffffff");
        expect(config.token?.colorPrimary).toBe("#171717");
        expect(config.token?.colorTextLightSolid).toBe("#ffffff");
    });

    test("Modal/Message/Pagination/Tag 组件 token 与 elevated 同口径", () => {
        for (const dark of [true, false]) {
            const config = getAntThemeConfig(dark);
            expect(config.components?.Modal?.contentBg).toBe(config.token?.colorBgElevated);
            expect(config.components?.Modal?.headerBg).toBe(config.token?.colorBgElevated);
            expect(config.components?.Message?.contentBg).toBe(config.token?.colorBgElevated);
            expect(config.components?.Pagination?.itemActiveBg).toBe(config.token?.colorPrimary);
            expect(config.components?.Pagination?.itemActiveColor).toBe(config.token?.colorTextLightSolid);
            expect(config.components?.Tag?.defaultBg).toBe(config.token?.colorFillTertiary);
        }
    });

    test("大圆角与状态色一口径", () => {
        const config = getAntThemeConfig(true);
        expect(config.token?.borderRadius).toBe(10);
        expect(config.token?.borderRadiusLG).toBe(16);
        expect(config.token?.colorSuccess).toBe("#22c55e");
        expect(config.token?.colorWarning).toBe("#f59e0b");
        expect(config.token?.colorError).toBe("#ef4444");
    });
});
