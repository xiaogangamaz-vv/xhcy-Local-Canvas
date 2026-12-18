// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    applySceneProposals,
    buildSceneChatPrompt,
    parseSceneProposalResponse,
    requestSceneProposal,
    trimSceneChatHistory,
    SCENE_CHAT_HISTORY_LIMIT,
} from "./scene-proposal";
import { createDefaultDirectorScene } from "./scene";

/** 假端点：记录 prompt，按预置回复返回（零付费验解析全链路）。 */
function fakeEndpoint(reply: string) {
    const prompts: string[] = [];
    return {
        prompts,
        call: async (prompt: string) => {
            prompts.push(prompt);
            return reply;
        },
    };
}

const GOOD_REPLY = JSON.stringify({
    summary: "加路灯与特写机位",
    actions: [
        { action: "add_object", description: "添加路灯", object: { id: "lamp", kind: "light", name: "路灯", position: [2, 3, 0], lightType: "point", lightIntensity: 2 } },
        { action: "add_camera", camera: { id: "closeup", name: "特写", position: [0, 1.6, 2.5], target: [0, 1.4, 0], fov: 35 } },
        { action: "set_active_camera", cameraId: "closeup" },
    ],
});

describe("scene proposal parse/apply", () => {
    test("假端点全链路：prompt 带现状与描述，解析出逐项提案，确认子集才落场景", async () => {
        const scene = createDefaultDirectorScene();
        const endpoint = fakeEndpoint(GOOD_REPLY);
        const result = await requestSceneProposal(endpoint.call, scene, "雨夜街头加一盏路灯", { referenceNote: "参考图是冷色调" });
        expect(endpoint.prompts[0]).toContain("雨夜街头加一盏路灯");
        expect(endpoint.prompts[0]).toContain("参考图是冷色调");
        expect(endpoint.prompts[0]).toContain(scene.objects[0].id);
        expect(result.summary).toBe("加路灯与特写机位");
        expect(result.proposals.length).toBe(3);
        expect(result.proposals[0].description).toBe("添加路灯");
        expect(result.proposals[1].description).toContain("特写");
        // 未确认不落：原场景不变。
        expect(scene.objects.some((o) => o.id === "lamp")).toBe(false);
        // 只确认前两条：路灯与机位落、当前机位不切。
        const applied = applySceneProposals(scene, result.proposals.slice(0, 2));
        if ("errors" in applied) throw new Error(applied.errors.join(";"));
        expect(applied.scene.objects.some((o) => o.id === "lamp")).toBe(true);
        expect(applied.scene.activeCameraId).toBe(scene.activeCameraId);
        // 全确认：当前机位切到特写。
        const all = applySceneProposals(scene, result.proposals);
        if ("errors" in all) throw new Error(all.errors.join(";"));
        expect(all.scene.activeCameraId).toBe("closeup");
    });

    test("子集破坏依赖时整批不落并显形", () => {
        const scene = createDefaultDirectorScene();
        const { proposals } = parseSceneProposalResponse(GOOD_REPLY, scene);
        // 只选 set_active_camera（机位还没建）→ 失败整批不落。
        const result = applySceneProposals(scene, [proposals[2]]);
        expect("errors" in result && result.errors[0]).toContain("整批未落场景");
    });

    test("畸形响应整单抛错显形原文：无 JSON / 坏 action / 锁定物体 / 超上限", async () => {
        const scene = createDefaultDirectorScene();
        scene.objects[0] = { ...scene.objects[0], locked: true };
        const lockedId = scene.objects[0].id;
        const badReplies = [
            "我觉得这样搭不错（没有 JSON）",
            JSON.stringify({ actions: [{ action: "teleport_object", objectId: lockedId }] }),
            JSON.stringify({ actions: [{ action: "remove_object", objectId: lockedId }] }),
            JSON.stringify({ actions: [] }),
            JSON.stringify({ actions: Array.from({ length: 41 }, () => ({ action: "add_group", group: { name: "组" } })) }),
        ];
        for (const reply of badReplies) {
            const endpoint = fakeEndpoint(reply);
            let message = "";
            try {
                await requestSceneProposal(endpoint.call, scene, "随便搭");
            } catch (error) {
                message = error instanceof Error ? error.message : String(error);
            }
            expect(message).toContain("整单拒绝");
        }
        // 空描述不调用模型。
        const endpoint = fakeEndpoint(GOOD_REPLY);
        let message = "";
        try {
            await requestSceneProposal(endpoint.call, scene, "  ");
        } catch (error) {
            message = error instanceof Error ? error.message : String(error);
        }
        expect(message).toContain("描述为空");
        expect(endpoint.prompts.length).toBe(0);
    });

    test("容忍代码块围栏；prompt 点名锁定物体禁止修改", () => {
        const scene = createDefaultDirectorScene();
        scene.objects[0] = { ...scene.objects[0], locked: true };
        expect(buildSceneChatPrompt(scene, "加个盒子")).toContain("已锁定（禁止修改/删除）");
        const { proposals } = parseSceneProposalResponse("```json\n" + GOOD_REPLY + "\n```", createDefaultDirectorScene());
        expect(proposals.length).toBe(3);
    });

    test("历史截断上限披露口径", () => {
        const messages = Array.from({ length: SCENE_CHAT_HISTORY_LIMIT + 5 }, (_, i) => ({ role: "user" as const, text: `m${i}` }));
        const trimmed = trimSceneChatHistory(messages);
        expect(trimmed.messages.length).toBe(SCENE_CHAT_HISTORY_LIMIT);
        expect(trimmed.trimmed).toBe(true);
        expect(trimmed.messages[0].text).toBe("m5");
        expect(trimSceneChatHistory(messages.slice(0, 3)).trimmed).toBe(false);
    });
});

describe("scene chat prompt coverage", () => {
    test("prompt carries prop catalog, keyframe actions and camera follow/lookAt fields", () => {
        const prompt = buildSceneChatPrompt(createDefaultDirectorScene(), "雨夜街头加路灯，机位推近");
        expect(prompt).toContain("streetlight=路灯");
        expect(prompt).toContain("add_keyframe");
        expect(prompt).toContain("followObjectId");
        expect(prompt).toContain("crowdRows");
    });
});
