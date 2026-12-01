/**
 * 氛围词表（M1）：时间 × 天气 × 光照预设的共享常量与提示词拼接。
 * 同一份词表两处消费：场景主题包的提示词模板（scene-themes）与分镜镜头的氛围标注，
 * 避免双份词表漂移。片段都写成可直接拼进图像提示词的短语，本模块只做查表与拼接，不落盘。
 */

export type AtmosphereTimeId = "dawn" | "morning" | "noon" | "dusk" | "night";
export type AtmosphereWeatherId = "clear" | "overcast" | "drizzle" | "fog" | "snow";
export type LightingPresetId = "day" | "dusk" | "night" | "overcast" | "rainyNight";

export type AtmosphereEntry<Id extends string> = {
    id: Id;
    label: string;
    labelEn: string;
    promptZh: string;
    promptEn: string;
};

export const ATMOSPHERE_TIMES: AtmosphereEntry<AtmosphereTimeId>[] = [
    { id: "dawn", label: "清晨", labelEn: "Dawn", promptZh: "清晨，晨光微熹，薄雾未散", promptEn: "early dawn, soft first light, lingering mist" },
    { id: "morning", label: "上午", labelEn: "Morning", promptZh: "上午，阳光明朗，天色清透", promptEn: "morning, bright clear sunlight" },
    { id: "noon", label: "正午", labelEn: "Noon", promptZh: "正午，阳光直射，光影分明", promptEn: "midday, direct overhead sunlight, crisp shadows" },
    { id: "dusk", label: "黄昏", labelEn: "Dusk", promptZh: "黄昏，夕阳西下，暖金色余晖", promptEn: "dusk, golden sunset glow" },
    { id: "night", label: "夜晚", labelEn: "Night", promptZh: "夜晚，华灯初上，夜色深沉", promptEn: "night, deep blue darkness, warm lights glowing" },
];

export const ATMOSPHERE_WEATHERS: AtmosphereEntry<AtmosphereWeatherId>[] = [
    { id: "clear", label: "晴", labelEn: "Clear", promptZh: "晴空万里，空气通透", promptEn: "clear sky, crisp clean air" },
    { id: "overcast", label: "阴", labelEn: "Overcast", promptZh: "阴天，云层低垂，光线柔和均匀", promptEn: "overcast sky, soft diffused light" },
    { id: "drizzle", label: "细雨", labelEn: "Drizzle", promptZh: "细雨绵绵，地面湿润反光", promptEn: "fine drizzle, wet glistening ground" },
    { id: "fog", label: "雾", labelEn: "Fog", promptZh: "浓雾弥漫，远景朦胧", promptEn: "thick fog, distant views veiled" },
    { id: "snow", label: "雪", labelEn: "Snow", promptZh: "落雪纷飞，屋顶地面覆着薄雪", promptEn: "falling snow, thin snow covering roofs and ground" },
];

/** 光照预设借 Toonflow 的戏剧光照口径：日戏 / 黄昏 / 夜戏 / 阴天 / 雨夜。 */
export const LIGHTING_PRESETS: AtmosphereEntry<LightingPresetId>[] = [
    { id: "day", label: "日戏", labelEn: "Day scene", promptZh: "日间自然光，明亮通透，色彩真实", promptEn: "bright natural daylight, clear and true colors" },
    { id: "dusk", label: "黄昏", labelEn: "Dusk scene", promptZh: "黄昏暖光，长影斜照，天空橙紫渐变", promptEn: "warm dusk light, long slanting shadows, orange-purple sky" },
    { id: "night", label: "夜戏", labelEn: "Night scene", promptZh: "夜景照明，灯笼与灯火暖光，暗部深蓝", promptEn: "night lighting, warm lantern glow against deep blue shadows" },
    { id: "overcast", label: "阴天", labelEn: "Overcast scene", promptZh: "阴天漫射光，无明显阴影，色调清冷", promptEn: "overcast diffused light, no harsh shadows, cool tones" },
    { id: "rainyNight", label: "雨夜", labelEn: "Rainy night scene", promptZh: "雨夜氛围，湿街反光，灯火在水面晕开", promptEn: "rainy night mood, wet streets reflecting lights, halos on puddles" },
];

export type AtmosphereSelection = {
    timeId?: AtmosphereTimeId;
    weatherId?: AtmosphereWeatherId;
    lightingId?: LightingPresetId;
};

export function isAtmosphereTimeId(value: unknown): value is AtmosphereTimeId {
    return typeof value === "string" && ATMOSPHERE_TIMES.some((entry) => entry.id === value);
}

export function isAtmosphereWeatherId(value: unknown): value is AtmosphereWeatherId {
    return typeof value === "string" && ATMOSPHERE_WEATHERS.some((entry) => entry.id === value);
}

export function isLightingPresetId(value: unknown): value is LightingPresetId {
    return typeof value === "string" && LIGHTING_PRESETS.some((entry) => entry.id === value);
}

/** 按 时间→天气→光照 的固定顺序拼接非空片段（与 selection 字段书写顺序无关）；全空返回 ""。 */
export function buildAtmospherePrompt(selection: AtmosphereSelection, lang: "zh" | "en" = "zh"): string {
    const entries = [
        ATMOSPHERE_TIMES.find((entry) => entry.id === selection.timeId),
        ATMOSPHERE_WEATHERS.find((entry) => entry.id === selection.weatherId),
        LIGHTING_PRESETS.find((entry) => entry.id === selection.lightingId),
    ];
    const fragments = entries.filter((entry) => entry !== undefined).map((entry) => (lang === "zh" ? entry.promptZh : entry.promptEn));
    return fragments.join(lang === "zh" ? "，" : ", ");
}
