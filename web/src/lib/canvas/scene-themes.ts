/**
 * 场景主题包（M1）：把「一类场景」拆成可逐个生成的部件（分区）+ 风格锁定词 + 提示词模板，
 * 是随仓的知识数据，不是素材本身——素材由生成侧按 buildScenePlan 的步骤现场生成。
 * 一致性靠参考链：先生成主全景，分区图一律以主全景为参考图派生（plan 里 referenceStepId 钉死）。
 * 首个主题为江南古镇；日后加新主题只需往 SCENE_THEMES 追加一份同形状数据，方法不变。
 */

import { buildAtmospherePrompt, type AtmosphereSelection } from "./atmosphere";

export type SceneThemeZone = {
    id: string;
    name: string;
    nameEn: string;
    /** 形制与材质词条（建筑形制 + 材质 + 标志物）。 */
    form: string;
    /** 建议视角 / 景别。 */
    viewHint: string;
    /** 分区提示词模板，可含 {atmosphere} 占位符。 */
    promptZh: string;
    promptEn: string;
};

export type SceneTheme = {
    id: string;
    name: string;
    nameEn: string;
    description: string;
    styleLockZh: string;
    styleLockEn: string;
    /** 主全景提示词模板，可含 {atmosphere} 占位符。 */
    masterPromptZh: string;
    masterPromptEn: string;
    zones: SceneThemeZone[];
};

export const JIANGNAN_TOWN_THEME: SceneTheme = {
    id: "jiangnan-town",
    name: "江南古镇",
    nameEn: "Jiangnan Ancient Town",
    description:
        "临水而建的江南水乡古镇：河道穿镇而过，粉墙黛瓦的民居与店铺沿河展开，石桥、码头、茶馆、染坊错落其间，整体呈温润的水墨色调。",
    styleLockZh: "粉墙黛瓦，青石板路，临水而建，木构门窗，水墨色调，温润柔和的光线，电影感构图",
    styleLockEn:
        "white-washed walls and black tile roofs, bluestone slab streets, waterside buildings, wooden doors and lattice windows, ink-wash color palette, soft gentle light, cinematic composition",
    masterPromptZh:
        "江南古镇全景，河道穿镇而过，两岸粉墙黛瓦的民居与店铺沿河展开，石拱桥横跨水面，乌篷船泊在岸边，高处俯瞰整座水乡古镇，{atmosphere}",
    masterPromptEn:
        "panorama of a Jiangnan ancient water town, a canal winding through the town, white-walled black-tiled houses and shops along both banks, a stone arch bridge spanning the water, black-awning boats moored at the shore, elevated overview of the whole town, {atmosphere}",
    zones: [
        {
            id: "main-street",
            name: "临水主街",
            nameEn: "Waterfront Main Street",
            form: "青石板路沿河展开，两侧是粉墙黛瓦的二层木构店铺，临水一面设河埠与廊棚，招牌与灯笼沿街悬挂。",
            viewHint: "沿街平视中景，带前景河面",
            promptZh: "江南古镇临水主街，青石板路沿河延伸，两侧粉墙黛瓦的二层店铺，木格窗与幌子招牌，临水廊棚下行人往来，{atmosphere}，沿街平视视角",
            promptEn:
                "waterfront main street of a Jiangnan ancient town, bluestone slab road along the canal, two-story white-walled black-tiled shops with wooden lattice windows and hanging signboards, covered walkway by the water, {atmosphere}, eye-level view along the street",
        },
        {
            id: "stone-bridge",
            name: "石拱桥",
            nameEn: "Stone Arch Bridge",
            form: "单孔青石拱桥横跨河道，桥身布满苔痕，桥栏为整石雕凿，两端石阶缓落至街面。",
            viewHint: "河面低角度全景，桥拱与倒影成环",
            promptZh: "江南古镇石拱桥，单孔青石拱桥横跨碧绿河道，苔痕斑驳的桥身与水中倒影合成满月，桥头垂柳轻拂，{atmosphere}，河面低角度全景",
            promptEn:
                "stone arch bridge in a Jiangnan ancient town, single-arch bluestone bridge over a green canal, mossy stonework forming a full circle with its reflection, willows at the bridge ends, {atmosphere}, low-angle wide shot from the water",
        },
        {
            id: "dock",
            name: "码头",
            nameEn: "Ferry Dock",
            form: "河埠头由条石砌成宽阶伸入水中，系船桩与缆绳齐备，岸边茶摊、货担与待渡的乌篷船相邻而设。",
            viewHint: "码头侧面中景，前景石阶引向河面",
            promptZh: "江南古镇河埠码头，条石宽阶层层伸入河中，系着缆绳的乌篷船轻晃，岸边货担与茶摊，石阶上行人上下渡船，{atmosphere}，码头侧面中景",
            promptEn:
                "ferry dock of a Jiangnan ancient town, wide stone steps descending into the canal, a moored black-awning boat rocking gently, porters' loads and a tea stall on the bank, {atmosphere}, medium shot from the side of the dock",
        },
        {
            id: "teahouse",
            name: "茶馆",
            nameEn: "Teahouse",
            form: "临河二层木楼茶馆，一层敞轩设八仙桌与长凳，二层木栏围合可凭栏观河，屋檐下悬茶字幌与鸟笼。",
            viewHint: "临河一侧中景，兼顾室内茶客与河面",
            promptZh: "江南古镇临河茶馆，二层木楼一层敞轩，八仙桌长凳上茶客闲坐，二层木栏边凭栏看河，檐下茶字幌轻扬，{atmosphere}，临河中景",
            promptEn:
                "riverside teahouse in a Jiangnan ancient town, two-story wooden building with an open ground floor, tea guests at square tables, wooden railing upstairs overlooking the canal, a tea banner under the eaves, {atmosphere}, medium shot from the river side",
        },
        {
            id: "dyehouse",
            name: "染坊",
            nameEn: "Dye Workshop",
            form: "临水作坊前架起高大竹木晾布架，蓝印花布与靛蓝布匹成排垂挂，院内排列染缸与石碾，墙面留有靛蓝渍痕。",
            viewHint: "布架正面全景，布匹为画面主体",
            promptZh: "江南古镇染坊，高大的竹木晾架上蓝印花布成排垂挂随风轻摆，院内靛蓝染缸排列，粉墙沾着蓝渍，{atmosphere}，晾布架正面全景",
            promptEn:
                "dye workshop in a Jiangnan ancient town, tall bamboo racks hung with rows of blue-and-white printed cloth swaying in the breeze, indigo dye vats in the courtyard, blue stains on the white wall, {atmosphere}, frontal wide shot of the drying racks",
        },
        {
            id: "ancestral-hall",
            name: "祠堂",
            nameEn: "Ancestral Hall",
            form: "砖石门楼高耸，马头墙层层收分，正厅梁柱粗壮、匾额庄重，门前一对石狮与宽阔的石板庭院。",
            viewHint: "庭院正面全景，门楼居中对称",
            promptZh: "江南古镇祠堂，高耸的砖石门楼与层层马头墙，门前石狮与宽阔石板庭院，正厅匾额庄重，{atmosphere}，庭院正面全景，对称构图",
            promptEn:
                "ancestral hall in a Jiangnan ancient town, towering brick gate tower with stepped horse-head gables, stone lions and a broad flagstone courtyard, a solemn plaque over the main hall, {atmosphere}, frontal wide shot, symmetrical composition",
        },
        {
            id: "alley",
            name: "巷弄",
            nameEn: "Narrow Alley",
            form: "两侧高墙夹峙的青石板窄巷，墙头黛瓦与天光成一线，墙根生青苔，偶有木门与小窗探出花枝。",
            viewHint: "巷内平视深景，一线天构图",
            promptZh: "江南古镇幽深巷弄，两侧粉墙高耸夹着青石板窄巷，头顶一线天光，墙根青苔斑驳，木门半掩探出花枝，{atmosphere}，巷内平视深景",
            promptEn:
                "narrow alley in a Jiangnan ancient town, tall white walls flanking a bluestone lane, a sliver of sky overhead, moss at the wall bases, a half-open wooden door with flowering branches, {atmosphere}, eye-level deep view down the alley",
        },
        {
            id: "boat-channel",
            name: "乌篷船水道",
            nameEn: "Black-Awning Boat Channel",
            form: "狭长河道穿镇而过，两岸粉墙临水而立，乌篷船首尾相接，船娘摇橹，岸边间有水埠与垂柳。",
            viewHint: "河道纵深全景，带船头前景",
            promptZh: "江南古镇乌篷船水道，狭长河道穿镇而过，两岸粉墙临水，乌篷船首尾相接缓缓摇橹前行，水面涟漪碎光，{atmosphere}，河道纵深全景",
            promptEn:
                "black-awning boat channel in a Jiangnan ancient town, a narrow canal running through the town, white walls rising from the water on both banks, awning boats in a line rowed slowly along, ripples catching the light, {atmosphere}, deep wide shot along the canal",
        },
    ],
};

export const SCENE_THEMES: SceneTheme[] = [JIANGNAN_TOWN_THEME];

export function getSceneTheme(id: string): SceneTheme | undefined {
    return SCENE_THEMES.find((theme) => theme.id === id);
}

export function listSceneThemes(): SceneTheme[] {
    return SCENE_THEMES;
}

export type ScenePlanStep = {
    stepId: string;
    kind: "master" | "zone";
    zoneId?: string;
    title: string;
    prompt: string;
    /** 派生来源步骤：分区步一律指向主全景，生成时以其产物作参考图。 */
    referenceStepId?: string;
};

/** 替换 {atmosphere} 占位符；氛围为空时去掉占位符并清理因此产生的重复/首尾标点。 */
function fillAtmosphere(template: string, atmosphereText: string): string {
    const replaced = template.replaceAll("{atmosphere}", atmosphereText);
    if (atmosphereText) return replaced;
    return replaced
        .replace(/\s*，\s*，\s*/g, "，")
        .replace(/\s*,\s*,\s*/g, ", ")
        .replace(/^[，,]\s*/, "")
        .replace(/[，,]\s*$/, "")
        .trim();
}

function composePrompt(template: string, atmosphereText: string, styleLock: string, lang: "zh" | "en"): string {
    const body = fillAtmosphere(template, atmosphereText);
    if (!body) return styleLock;
    return lang === "zh" ? `${body}，${styleLock}` : `${body}, ${styleLock}`;
}

/**
 * 生成计划：第一步主全景，其后每分区一步且 referenceStepId 钉死为 "master"（参考链）。
 * 纯函数：同输入同输出，步骤顺序与主题分区顺序一致。
 */
export function buildScenePlan(theme: SceneTheme, atmosphere: AtmosphereSelection, lang: "zh" | "en" = "zh"): ScenePlanStep[] {
    const atmosphereText = buildAtmospherePrompt(atmosphere, lang);
    const styleLock = lang === "zh" ? theme.styleLockZh : theme.styleLockEn;
    const steps: ScenePlanStep[] = [
        {
            stepId: "master",
            kind: "master",
            title: lang === "zh" ? `${theme.name}主全景` : `${theme.nameEn} — Master Panorama`,
            prompt: composePrompt(lang === "zh" ? theme.masterPromptZh : theme.masterPromptEn, atmosphereText, styleLock, lang),
        },
    ];
    for (const zone of theme.zones) {
        steps.push({
            stepId: `zone-${zone.id}`,
            kind: "zone",
            zoneId: zone.id,
            title: lang === "zh" ? zone.name : zone.nameEn,
            prompt: composePrompt(lang === "zh" ? zone.promptZh : zone.promptEn, atmosphereText, styleLock, lang),
            referenceStepId: "master",
        });
    }
    return steps;
}

export type SceneSubjectDraft = {
    name: string;
    kind: "scene";
    profile: { appearance: string; outfit: ""; personality: "" };
    tags: string[];
};

/** 主题 → 主体库 scene 条目的草稿形状（与 subject-library 的 Subject profile 口径对齐，可直接喂 createSubject）。 */
export function buildSceneSubjectDraft(theme: SceneTheme): SceneSubjectDraft {
    return {
        name: theme.name,
        kind: "scene",
        profile: {
            appearance: `${theme.description}分区：${theme.zones.map((zone) => zone.name).join("、")}`,
            outfit: "",
            personality: "",
        },
        tags: [theme.id, "场景"],
    };
}
