// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { CanvasNodeType } from "@/types/canvas";
import { registerBuiltinNodes } from "./builtin-nodes";

registerBuiltinNodes();

describe("builtin node registry", () => {
    test("all seven built-in types resolve a renderer through the registry", () => {
        const types = Object.values(CanvasNodeType);
        expect(types.length).toBe(7);
        for (const type of types) {
            const definition = getNodeDefinition(type);
            expect(definition, type).toBeDefined();
            expect(typeof definition?.InternalContent, type).toBe("function");
        }
    });

    test("unregistered types resolve no renderer, so the skeleton fallback applies", () => {
        const definition = getNodeDefinition("test-plugin:missing");
        expect(definition).toBeUndefined();
        expect(definition?.InternalContent).toBeUndefined();
        expect(definition?.Content).toBeUndefined();
    });
});
