import { nanoid } from "nanoid";

export type PromptSource = {
    id: string;
    name: string;
    url: string;
    homepage: string;
    enabled: boolean;
    builtIn: boolean;
};

export function createPromptSource(source?: Partial<PromptSource>): PromptSource {
    return {
        id: source?.id?.trim() || nanoid(),
        name: source?.name?.trim() || "",
        url: source?.url?.trim() || "",
        homepage: source?.homepage?.trim() || "",
        enabled: source?.enabled ?? true,
        builtIn: source?.builtIn ?? false,
    };
}

// 白标改造：默认不内置任何远程提示词源，避免首屏向第三方仓库发起请求。
// 需要提示词库时，在「配置 → 提示词源」里添加自己的 JSON 源（格式见 runPromptSource）。
export const DEFAULT_PROMPT_SOURCES: PromptSource[] = [];
