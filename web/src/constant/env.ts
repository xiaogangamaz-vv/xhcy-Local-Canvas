export const APP_VERSION = __APP_VERSION__ || "dev";

// 白标：产品名与一句话描述。构建时用 VITE_APP_NAME / VITE_APP_DESCRIPTION 覆盖；
// 不传时用本项目自己的品牌，绝不留上游品牌。
export const APP_NAME = import.meta.env.VITE_APP_NAME || "星火画布";
export const APP_DESCRIPTION = import.meta.env.VITE_APP_DESCRIPTION || "星火 AI 创作画布";

// 白标：默认不指向任何外部文档站。需要时用 VITE_DOC_URL 指定自己的文档地址，留空则隐藏入口。
export const DOCS_URL = import.meta.env.VITE_DOC_URL || "";

// 官方插件注册表：默认关闭（不请求任何第三方仓库）。
// 需要插件市场时，用 VITE_PLUGIN_REGISTRY_URL 指向自建的 official-plugins.json。
export const PLUGIN_REGISTRY_URL = import.meta.env.VITE_PLUGIN_REGISTRY_URL || "";

// 顶栏 GitHub 入口：默认隐藏。需要时用 VITE_GITHUB_URL 指向自己的仓库。
export const GITHUB_URL = import.meta.env.VITE_GITHUB_URL || "";
