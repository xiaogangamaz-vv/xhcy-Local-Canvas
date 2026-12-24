// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    addCustomChannelModel,
    backupPersistedConfig,
    configStoreBackupKey,
    defaultConfig,
    migratePersistedConfigState,
    modelAvailability,
    modelOptionsByCapability,
    modelOptionsFromChannels,
    normalizeChannelModels,
    reconcileChannelModels,
    resolveModelForCapability,
    resolveModelRequestConfig,
    selectableModelsByCapability,
    useConfigStore,
    validatePersistedConfigState,
    type AiConfig,
    type ChannelModel,
    type ConfigBackupStorage,
} from "./use-config-store";

const channel = (models: ChannelModel[]) => ({ id: "c1", name: "渠道", baseUrl: "https://api.example.com/v1", apiKey: "sk-x", apiFormat: "openai" as const, models });
const configWith = (models: ChannelModel[]): AiConfig => ({ ...defaultConfig, channels: [channel(models)] });

describe("渠道未返回模型标注（missing）", () => {
    const models: ChannelModel[] = [
        { name: "gpt-image-2", capability: "image" },
        { name: "gone-image", capability: "image", missing: true },
        { name: "my-custom", capability: "image", custom: true },
    ];

    test("选择器全集含缺失项并标注，可用集排除缺失", () => {
        const config = configWith(models);
        expect(modelOptionsByCapability(config, "image")).toEqual([
            { value: "c1::gpt-image-2", custom: false, missing: false },
            { value: "c1::gone-image", custom: false, missing: true },
            { value: "c1::my-custom", custom: true, missing: false },
        ]);
        expect(selectableModelsByCapability(config, "image")).toEqual(["c1::gpt-image-2", "c1::my-custom"]);
        expect(selectableModelsByCapability(config)).not.toContain("c1::gone-image");
        expect(modelOptionsFromChannels(config.channels)).not.toContain("c1::gone-image");
    });

    test("缺失模型不假装可用：就绪检查拦截，可用状态可查", () => {
        const config = configWith(models);
        const ready = useConfigStore.getState().isAiConfigReady;
        expect(ready(config, "c1::gone-image")).toBe(false);
        expect(ready(config, "c1::my-custom")).toBe(true);
        expect(modelAvailability(config, "c1::gone-image")).toBe("missing");
        expect(modelAvailability(config, "c1::gpt-image-2")).toBe("available");
        expect(modelAvailability(config, "c1::nope")).toBe("unknown");
    });

    test("拉取对账：未返回标 missing 保留、返回清除、自定义不标、没拉取保持原样", () => {
        const existing: ChannelModel[] = [
            { name: "kept", capability: "image" },
            { name: "dropped", capability: "video" },
            { name: "mine", capability: "text", custom: true },
            { name: "back", capability: "image", missing: true },
        ];
        const reconciled = reconcileChannelModels(existing, ["kept", "dropped", "mine", "back", "fresh"], ["kept", "back", "fresh"]);
        expect(reconciled.find((m) => m.name === "dropped")?.missing).toBe(true);
        expect(reconciled.find((m) => m.name === "back")?.missing).toBeUndefined();
        expect(reconciled.find((m) => m.name === "mine")).toMatchObject({ custom: true });
        expect(reconciled.find((m) => m.name === "mine")?.missing).toBeUndefined();
        expect(reconciled.find((m) => m.name === "fresh")?.capability).toBe("text");

        const untouched = reconcileChannelModels(existing, ["dropped", "back"], null);
        expect(untouched.find((m) => m.name === "dropped")?.missing).toBeUndefined();
        expect(untouched.find((m) => m.name === "back")?.missing).toBe(true);
    });

    test("手动输入转自定义并救回缺失；渠道后来返回则转普通模型", () => {
        const existing: ChannelModel[] = [{ name: "gone", capability: "image", missing: true }];
        const manual = reconcileChannelModels(existing, ["gone"], ["other"], ["gone"]);
        expect(manual[0]).toMatchObject({ custom: true });
        expect(manual[0].missing).toBeUndefined();

        const claimed = reconcileChannelModels([{ name: "mine", capability: "image", custom: true }], ["mine"], ["mine"]);
        expect(claimed[0].custom).toBeUndefined();
        expect(claimed[0].missing).toBeUndefined();
    });
});

describe("自定义模型添加", () => {
    test("指定能力加入后可选，生成走渠道请求路径（baseUrl/apiKey/模型名）", () => {
        const added = addCustomChannelModel([], "vendor-x-image-pro", "image");
        expect(added.ok).toBe(true);
        if (!added.ok) return;
        const config = configWith(added.models);
        expect(selectableModelsByCapability(config, "image")).toEqual(["c1::vendor-x-image-pro"]);
        const request = resolveModelRequestConfig(config, "c1::vendor-x-image-pro");
        expect(request.model).toBe("vendor-x-image-pro");
        expect(request.baseUrl).toBe("https://api.example.com/v1");
    });

    test("空/含空白/含 :: 拒绝；同名可用拒绝重复；同名缺失救回", () => {
        expect(addCustomChannelModel([], "  ", "image")).toEqual({ ok: false, error: "empty" });
        expect(addCustomChannelModel([], "a b", "image")).toEqual({ ok: false, error: "invalid" });
        expect(addCustomChannelModel([], "c1::x", "image")).toEqual({ ok: false, error: "invalid" });
        expect(addCustomChannelModel([{ name: "x", capability: "image" }], "x", "video")).toEqual({ ok: false, error: "duplicate" });
        const rescued = addCustomChannelModel([{ name: "x", capability: "image", missing: true }], "x", "video");
        expect(rescued.ok && rescued.rescued).toBe(true);
        if (rescued.ok) expect(rescued.models[0]).toMatchObject({ capability: "video", custom: true });
    });

    test("归一保留 custom/missing，自定义不带 missing，损坏值不冒充", () => {
        const normalized = normalizeChannelModels([
            { name: "a", capability: "image", custom: true, missing: true },
            { name: "b", capability: "image", missing: true },
            { name: "c", capability: "image", custom: "yes" as unknown as boolean },
        ]);
        expect(normalized[0]).toMatchObject({ custom: true });
        expect(normalized[0].missing).toBeUndefined();
        expect(normalized[1].missing).toBe(true);
        expect(normalized[2].custom).toBeUndefined();
    });
});

describe("存储版本化/备份/损坏拒绝", () => {
    const memoryStorage = () => {
        const map = new Map<string, string>();
        const storage: ConfigBackupStorage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
        return { map, storage };
    };

    test("旧版本迁移先备份再放行；备份槽冲突拒绝覆盖", () => {
        const { map, storage } = memoryStorage();
        const persisted = { config: { channels: [] } };
        expect(migratePersistedConfigState(persisted, 0, storage)).toBe(persisted);
        expect(map.get(configStoreBackupKey(0))).toBe(JSON.stringify(persisted));
        expect(backupPersistedConfig("different", 0, storage)).toBe(false);
        expect(map.get(configStoreBackupKey(0))).toBe(JSON.stringify(persisted));
        expect(() => migratePersistedConfigState({ config: { channels: [] } }, 0, storage)).not.toThrow();
        map.set(configStoreBackupKey(0), "other-content");
        expect(() => migratePersistedConfigState(persisted, 0, storage)).toThrow("拒绝覆盖备份");
    });

    test("未来版本与损坏形状备份后拒绝（抛错带原因）", () => {
        const { map, storage } = memoryStorage();
        expect(() => migratePersistedConfigState({ config: {} }, 99, storage)).toThrow("高于当前支持");
        expect(map.has(configStoreBackupKey(99))).toBe(true);
        expect(() => migratePersistedConfigState({ config: { channels: "broken" } }, 1, storage)).toThrow("损坏");
        expect(map.has(configStoreBackupKey(1))).toBe(true);
    });

    test("校验只拒绝明确损坏，历史部分形状放行", () => {
        expect(validatePersistedConfigState(null)).toBeNull();
        expect(validatePersistedConfigState({})).toBeNull();
        expect(validatePersistedConfigState({ config: { channels: [{ id: "c", models: ["gpt-image-2", { name: "x", capability: "image", custom: true }] }] } })).toBeNull();
        expect(validatePersistedConfigState("nope")).not.toBeNull();
        expect(validatePersistedConfigState({ config: 42 })).not.toBeNull();
        expect(validatePersistedConfigState({ config: { channels: [{ models: [{ capability: "image" }] }] } })).not.toBeNull();
        expect(validatePersistedConfigState({ config: { channels: [{ models: [{ name: "x", capability: "hologram" }] }] } })).not.toBeNull();
        // WebDAV 已下线：旧持久化里的 webdav 字段忽略不判损坏（形状再怪也不拦配置载入）。
        expect(validatePersistedConfigState({ config: {}, webdav: { url: "https://nas.example.com/webdav" } })).toBeNull();
        expect(validatePersistedConfigState({ config: {}, webdav: "junk" })).toBeNull();
    });
});

describe("音频选择器排除非生成类模型", () => {
    const audioModels: ChannelModel[] = [
        { name: "Speech-to-Text", capability: "audio" },
        { name: "minimax-voice-design", capability: "audio" },
        { name: "minimax-voice-clone", capability: "audio" },
        { name: "minimax-audio-file", capability: "audio" },
        { name: "speech-2.8-hd", capability: "audio" },
        { name: "speech-2.8-turbo", capability: "audio" },
    ];

    test("生成选择器与可用集只剩生成模型，默认挑选不落非生成类", () => {
        const config = { ...configWith(audioModels), audioModel: "c1::Speech-to-Text" };
        expect(modelOptionsByCapability(config, "audio").map((option) => option.value)).toEqual(["c1::speech-2.8-hd", "c1::speech-2.8-turbo"]);
        expect(selectableModelsByCapability(config, "audio")).toEqual(["c1::speech-2.8-hd", "c1::speech-2.8-turbo"]);
        // 存量默认是转写模型：生效模型落首个可生成模型，不把必 400 的模型带进生成。
        expect(resolveModelForCapability(config, "c1::minimax-voice-clone", "audio")).toBe("c1::speech-2.8-hd");
        expect(resolveModelForCapability(config, "c1::speech-2.8-turbo", "audio")).toBe("c1::speech-2.8-turbo");
    });

    test("只有非生成类时音频可用集为空（选择器明示改选，不假装可用）", () => {
        const config = configWith(audioModels.slice(0, 4));
        expect(selectableModelsByCapability(config, "audio")).toEqual([]);
        expect(resolveModelForCapability(config, "c1::Speech-to-Text", "audio")).toBe("");
    });
});
