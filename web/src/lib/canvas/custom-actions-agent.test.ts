// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { applyCustomActionParams, findCustomAction, summarizeCustomAction } from "./custom-actions-agent";
import type { CustomAction } from "./custom-actions";

const action = (id: string, name: string, extra: Record<string, unknown> = {}): CustomAction =>
    ({
        id,
        name,
        steps: [
            { type: "add_node", ref: "t", nodeType: "text", title: "{{标题}}", prompt: "画一只{{主体}}，风格{{风格}}", offsetX: 0, offsetY: 0 },
            { type: "select_nodes", targets: [{ kind: "ref", ref: "t" }] },
        ],
        createdAt: "2026-12-15T00:00:00.000Z",
        updatedAt: "2026-12-15T00:00:00.000Z",
        ...extra,
    }) as CustomAction;

describe("custom-actions-agent", () => {
    test("摘要透出参数/槽位定义（宽容字段名），缺省空数组", () => {
        const plain = summarizeCustomAction(action("a1", "普通动作"));
        expect(plain).toMatchObject({ id: "a1", name: "普通动作", stepCount: 2, params: [], slots: [] });
        const withParams = summarizeCustomAction(action("a2", "带参", { params: [{ name: "主体", type: "text" }], slots: [{ name: "标题" }] }));
        expect(withParams.params).toEqual([{ name: "主体", type: "text" }]);
        expect(withParams.slots).toEqual([{ name: "标题" }]);
        const recordParams = summarizeCustomAction(action("a3", "记录形", { parameters: { 主体: { type: "text" } } }));
        expect(recordParams.params).toEqual([{ name: "主体", type: "text" }]);
    });

    test("params 占位填充 title/prompt，未给参数保留占位，原动作不改", () => {
        const original = action("a1", "生图");
        const { action: filled, paramsApplied } = applyCustomActionParams(original, { 标题: "猫图", 主体: "橘猫" });
        const step = filled.steps[0];
        expect(step.type === "add_node" && step.title).toBe("猫图");
        expect(step.type === "add_node" && step.prompt).toBe("画一只橘猫，风格{{风格}}");
        expect(paramsApplied.sort()).toEqual(["主体", "标题"]);
        const originalStep = original.steps[0];
        expect(originalStep.type === "add_node" && originalStep.title).toBe("{{标题}}");
    });

    test("按 id/名称定位：查无与同名歧义原文报错", () => {
        const actions = [action("a1", "同名"), action("a2", "同名"), action("a3", "唯一")];
        expect(findCustomAction(actions, { actionId: "a2" })).toMatchObject({ action: { id: "a2" } });
        expect(findCustomAction(actions, { name: "唯一" })).toMatchObject({ action: { id: "a3" } });
        const missing = findCustomAction(actions, { name: "不存在" });
        expect("error" in missing && missing.error).toContain("不存在");
        const ambiguous = findCustomAction(actions, { name: "同名" });
        expect("error" in ambiguous && ambiguous.error).toContain("actionId");
        const empty = findCustomAction(actions, {});
        expect("error" in empty && empty.error).toContain("actionId 或 name");
    });
});
