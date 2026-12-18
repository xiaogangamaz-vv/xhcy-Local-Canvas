// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { classifyShellShortcut } from "./canvas-shell-actions";

describe("classifyShellShortcut tidyCanvas", () => {
    test("Shift+Alt+F 整理画布，mac Option 的 ƒ 靠 code 命中", () => {
        expect(classifyShellShortcut({ key: "F", code: "KeyF", altKey: true, shiftKey: true })).toBe("tidyCanvas");
        expect(classifyShellShortcut({ key: "ƒ", code: "KeyF", altKey: true, shiftKey: true })).toBe("tidyCanvas");
        expect(classifyShellShortcut({ key: "f", altKey: true, shiftKey: true })).toBe("tidyCanvas");
    });

    test("不截走既有键位：Ctrl+F 搜索、Alt+F/Shift+F 无动作、Ctrl+Shift+Alt+F 无动作", () => {
        expect(classifyShellShortcut({ key: "f", code: "KeyF", ctrlKey: true })).toBe("searchNodes");
        expect(classifyShellShortcut({ key: "f", code: "KeyF", altKey: true })).toBeNull();
        expect(classifyShellShortcut({ key: "F", code: "KeyF", shiftKey: true })).toBeNull();
        expect(classifyShellShortcut({ key: "F", code: "KeyF", ctrlKey: true, altKey: true, shiftKey: true })).toBeNull();
    });
});
