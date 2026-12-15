import { nanoid } from "nanoid";

import { createDirectorCamera, createDirectorObject, sanitizeDirectorScene, type DirectorObjectKind, type DirectorSceneObject, type DirectorSceneState, type DirectorVec3 } from "./scene";

// 导演台场景模板：用户模板存 localForage 独立键（version 信封），内置 3 个模板代码构造。
// 边界值（交付说明披露）：用户模板上限 20 个；模板内场景经 sanitizeDirectorScene 消毒后套用
// （物体/机位上限同场景口径）。全景 dataUrl 会随模板一起存，体积受全景上传上限约束。

export const DIRECTOR_TEMPLATE_STORAGE_KEY = "director3d-scene-templates";
export const DIRECTOR_TEMPLATE_LIMIT = 20;

export type DirectorSceneTemplate = {
    id: string;
    name: string;
    createdAt: string;
    builtin: boolean;
    scene: DirectorSceneState;
};

type TemplateEnvelope = { version: 1; templates: Array<{ id: string; name: string; createdAt: string; scene: unknown }> };

export function serializeDirectorTemplates(templates: DirectorSceneTemplate[]): string {
    const envelope: TemplateEnvelope = {
        version: 1,
        templates: templates
            .filter((template) => !template.builtin)
            .slice(0, DIRECTOR_TEMPLATE_LIMIT)
            .map((template) => ({ id: template.id, name: template.name, createdAt: template.createdAt, scene: template.scene })),
    };
    return JSON.stringify(envelope);
}

/** 解析存储信封：非法 JSON/版本/条目逐项丢弃，场景逐个消毒；永不抛错。 */
export function parseDirectorTemplates(raw: string | null | undefined): DirectorSceneTemplate[] {
    if (!raw) return [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return [];
    }
    if (!parsed || typeof parsed !== "object") return [];
    const envelope = parsed as Partial<TemplateEnvelope>;
    if (envelope.version !== 1 || !Array.isArray(envelope.templates)) return [];
    const templates: DirectorSceneTemplate[] = [];
    for (const item of envelope.templates) {
        if (templates.length >= DIRECTOR_TEMPLATE_LIMIT) break;
        if (!item || typeof item !== "object") continue;
        const entry = item as Partial<TemplateEnvelope["templates"][number]>;
        if (typeof entry.id !== "string" || !entry.id || typeof entry.name !== "string" || !entry.name) continue;
        templates.push({
            id: entry.id,
            name: entry.name,
            createdAt: typeof entry.createdAt === "string" ? entry.createdAt : "",
            builtin: false,
            scene: sanitizeDirectorScene(entry.scene),
        });
    }
    return templates;
}

export function createDirectorTemplate(name: string, scene: DirectorSceneState): DirectorSceneTemplate {
    // 深拷贝并清截图记录：模板是布景，不是历史。
    const copy = sanitizeDirectorScene(JSON.parse(JSON.stringify(scene)) as unknown);
    return { id: nanoid(), name, createdAt: new Date().toISOString(), builtin: false, scene: { ...copy, shots: [] } };
}

function obj(kind: DirectorObjectKind, name: string, position: DirectorVec3, extra: Partial<DirectorSceneObject> = {}): DirectorSceneObject {
    return createDirectorObject(kind, name, position, extra);
}

function sceneOf(objects: DirectorSceneObject[], cameraName: string, cameraPosition: DirectorVec3, cameraTarget: DirectorVec3, fov: number): DirectorSceneState {
    const camera = createDirectorCamera(cameraName, cameraPosition, cameraTarget, fov);
    return {
        version: 2,
        objects,
        cameras: [camera],
        activeCameraId: camera.id,
        groups: [],
        panorama: null,
        shots: [],
        animation: { durationSec: 6, loop: false, tracks: [] },
    };
}

/** 内置模板（名字为目录数据中英双语，编辑器按语言取）。 */
export const DIRECTOR_BUILTIN_TEMPLATES: Array<{ id: string; nameZh: string; nameEn: string; build: () => DirectorSceneState }> = [
    {
        id: "builtin-dialogue",
        nameZh: "双人对话",
        nameEn: "Two-person dialogue",
        build: () =>
            sceneOf(
                [
                    obj("character", "角色A", [-0.85, 0, 0], { rotationY: Math.PI / 2.4, color: "#eab308" }),
                    obj("character", "角色B", [0.85, 0, 0], { rotationY: -Math.PI / 2.4, color: "#38bdf8" }),
                    obj("prop", "桌子", [0, 0, 0], { propId: "table" }),
                    obj("prop", "椅子", [-0.85, 0, -0.55], { propId: "chair", rotationY: Math.PI / 2 }),
                    obj("prop", "椅子", [0.85, 0, -0.55], { propId: "chair", rotationY: -Math.PI / 2 }),
                    obj("prop", "落地灯", [-1.9, 0, -1.2], { propId: "floor-lamp" }),
                    obj("light", "主光", [2.2, 2.6, 2.4], { lightType: "spot", lightIntensity: 1.6 }),
                ],
                "机位1",
                [0, 1.7, 4.6],
                [0, 1.1, 0],
                40,
            ),
    },
    {
        id: "builtin-product",
        nameZh: "产品展示",
        nameEn: "Product showcase",
        build: () =>
            sceneOf(
                [
                    obj("cylinder", "展台", [0, 0, 0], { scale: [1.1, 0.85, 1.1], color: "#d8d2c4" }),
                    obj("prop", "礼物盒", [0, 0.85, 0], { propId: "gift-box", rotationY: 0.5 }),
                    obj("prop", "盆栽", [-1.6, 0, -0.6], { propId: "plant" }),
                    obj("prop", "画框", [1.7, 0, -0.8], { propId: "painting", rotationY: -0.4 }),
                    obj("light", "聚光", [0, 3.2, 1.6], { lightType: "spot", lightIntensity: 2.2 }),
                    obj("light", "补光", [-2.4, 1.6, 2.2], { lightType: "point", lightIntensity: 1.0 }),
                ],
                "机位1",
                [1.9, 1.7, 3.4],
                [0, 1.05, 0],
                36,
            ),
    },
    {
        id: "builtin-street",
        nameZh: "街道群众",
        nameEn: "Street crowd",
        build: () =>
            sceneOf(
                [
                    obj("crowd", "群众", [-1.6, 0, -1.2], { crowdRows: 3, crowdCols: 5, crowdSpacing: 0.95, color: "#38bdf8" }),
                    obj("character", "主角", [1.3, 0, 0.6], { rotationY: -0.4, color: "#eab308" }),
                    obj("prop", "路灯", [-3.4, 0, 1.4], { propId: "streetlight", rotationY: Math.PI }),
                    obj("prop", "路灯", [3.6, 0, -2.2], { propId: "streetlight", rotationY: Math.PI }),
                    obj("prop", "长椅", [2.6, 0, -1.4], { propId: "bench", rotationY: -0.3 }),
                    obj("prop", "树", [-3.8, 0, -2.6], { propId: "tree" }),
                    obj("prop", "汽车", [4.6, 0, 1.8], { propId: "car", rotationY: Math.PI / 2 }),
                    obj("prop", "墙", [0, 0, -4.2], { propId: "wall", scale: [2.2, 1.15, 1] }),
                    obj("light", "夕阳", [-6, 5, 3], { lightType: "directional", lightIntensity: 1.8 }),
                ],
                "机位1",
                [0.4, 2.4, 8.6],
                [0, 1.1, -0.6],
                46,
            ),
    },
];
