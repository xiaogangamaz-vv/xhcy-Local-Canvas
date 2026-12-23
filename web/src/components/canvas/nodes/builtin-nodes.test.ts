// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { CanvasNodeType } from "@/types/canvas";
import { registerBuiltinNodes } from "./builtin-nodes";

registerBuiltinNodes();

describe("builtin node registry", () => {
    test("all ten built-in types resolve a renderer through the registry", () => {
        const types = Object.values(CanvasNodeType);
        expect(types.length).toBe(10);
        for (const type of types) {
            const definition = getNodeDefinition(type);
            expect(definition, type).toBeDefined();
            expect(typeof definition?.InternalContent, type).toBe("function");
        }
    });

    test("style node is registered without a resource or prompt panel (old projects without it are unaffected)", () => {
        const definition = getNodeDefinition(CanvasNodeType.Style);
        expect(definition?.hidePanel).toBe(true);
        expect(definition?.resource).toBeUndefined();
    });

    test("character node re-edit opens the built-in image panel writing back to itself, without auto-opening on click/create", () => {
        const definition = getNodeDefinition(CanvasNodeType.Character);
        expect(definition?.hidePanel).toBe(true);
        expect(definition?.useBuiltinPanel).toEqual({ mode: "image", writeBackToSelf: true });
        expect(definition?.resource).toBeDefined();
    });

    test("sequence node is registered without a resource or prompt panel, and shows in the create menu", () => {
        const definition = getNodeDefinition(CanvasNodeType.Sequence);
        expect(definition?.hidePanel).toBe(true);
        expect(definition?.resource).toBeUndefined();
        expect(definition?.showInCreateMenu).not.toBe(false);
        expect(definition?.defaultSize).toEqual({ width: 360, height: 300 });
    });


    test("director3d node does not fall into the image prompt panel on click/create (batch2 D07)", () => {
        const definition = getNodeDefinition(CanvasNodeType.Director3d);
        expect(definition?.hidePanel).toBe(true);
        expect(definition?.useBuiltinPanel).toBeUndefined();
    });

    test("unregistered types resolve no renderer, so the skeleton fallback applies", () => {
        const definition = getNodeDefinition("test-plugin:missing");
        expect(definition).toBeUndefined();
        expect(definition?.InternalContent).toBeUndefined();
        expect(definition?.Content).toBeUndefined();
    });
});
