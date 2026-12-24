import { saveAs } from "file-saver";

import i18n from "@/i18n";
import { normalizeSoleXhcyChannelConfig, useConfigStore, type AiConfig } from "@/stores/use-config-store";
import { usePromptSourceStore, type PromptSourceSchedule } from "@/stores/use-prompt-source-store";
import type { PromptSource } from "@/services/api/prompt-source-presets";

type AppConfigFile = {
    app: "xhcy-canvas";
    version: 1;
    exportedAt: string;
    config: AiConfig;
    promptSources: {
        sources: PromptSource[];
        schedule: PromptSourceSchedule;
    };
};

export function exportAppConfig() {
    const { config } = useConfigStore.getState();
    const { sources, schedule } = usePromptSourceStore.getState();
    const data: AppConfigFile = { app: "xhcy-canvas", version: 1, exportedAt: new Date().toISOString(), config, promptSources: { sources, schedule } };
    saveAs(new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" }), "xhcy-canvas-config.json");
}

export type ImportAppConfigResult = { archivedChannelCount: number; archivedChannelNames: string[] };

export async function importAppConfig(file: File): Promise<ImportAppConfigResult> {
    let data: AppConfigFile;
    try {
        data = JSON.parse(await file.text()) as AppConfigFile;
    } catch {
        throw new Error(i18n.t("config.invalidFile"));
    }
    if (data.app !== "xhcy-canvas" || data.version !== 1 || !data.config || !data.promptSources) throw new Error(i18n.t("config.invalidFile"));
    const config = normalizeSoleXhcyChannelConfig({ ...data.config, agentModel: data.config.agentModel || "" });
    useConfigStore.setState({ config });
    usePromptSourceStore.setState(data.promptSources);
    const archived = config.archivedChannels || [];
    return { archivedChannelCount: archived.length, archivedChannelNames: archived.map((channel) => channel.name) };
}
