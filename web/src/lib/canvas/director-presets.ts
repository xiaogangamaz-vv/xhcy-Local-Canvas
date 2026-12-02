/**
 * 电影导演选择器（D3）：把导演风格拆成结构化维度（色板/构图/机位/光影/节奏），
 * 用户按维度勾选、跨预设混搭，拼装成提示词后缀，并附带生成参数建议（只建议、不硬改）。
 * 组织借 ComfyReel direction（Direction 按维度拼段落、catalog 存色板/构图/节奏条目）；
 * 预设以「风格特征」描述为主，名称用导演名 + 风格标签，便于识别而非逐帧模仿。
 */

export type DirectorDimension = "palette" | "composition" | "camera" | "lighting" | "rhythm";

/** 拼装时的固定维度顺序，保证同一组勾选永远拼出同一串。 */
export const DIRECTOR_DIMENSIONS: readonly DirectorDimension[] = ["palette", "composition", "camera", "lighting", "rhythm"];

export type DirectorLocalizedText = { zh: string; en: string };

export type DirectorPreset = {
    id: string;
    /** 显示名：导演名 + 风格标签。 */
    name: DirectorLocalizedText;
    /** 一句话风格特征。 */
    tagline: DirectorLocalizedText;
    /** 代表色板（hex 数组，大面积色在前）。 */
    palette: string[];
    /** 每个维度的结构化倾向文本（同时用作该维度的提示词片段）。 */
    dimensions: Record<DirectorDimension, DirectorLocalizedText>;
    /** 生成参数建议：画幅倾向。只给建议，调用方决定是否采用。 */
    suggestions: { aspectRatio: string };
};

export const DIRECTOR_PRESETS: readonly DirectorPreset[] = [
    {
        id: "wes-anderson",
        name: { zh: "韦斯·安德森 · 对称粉彩童话", en: "Wes Anderson · Symmetrical Pastel Fable" },
        tagline: { zh: "正面居中、粉彩色面、玩偶屋式的精密布景", en: "Dead-centre framing, pastel colour fields, dollhouse-precise sets" },
        palette: ["#f2e6c9", "#e8a2b4", "#a8c3a0", "#7fb3b0", "#f7f3e8"],
        dimensions: {
            palette: { zh: "粉彩色板：奶油黄、粉、薄荷绿与水蓝平涂，饱和度克制", en: "pastel palette of cream yellow, pink, mint green and powder blue in flat fields, saturation kept low" },
            composition: { zh: "绝对居中对称构图，主体正对镜头，背景平面化如舞台布景", en: "perfectly centred symmetrical composition, subject facing the lens, background flattened like a stage set" },
            camera: { zh: "固定机位正面平视，偶尔横向平移与快速摇镜切换景别", en: "locked-off frontal eye-level camera, occasional lateral tracks and whip pans between setups" },
            lighting: { zh: "均匀平光，无明显阴影方向，像绘本插画的光", en: "even, flat lighting with no strong shadow direction, like a picture-book illustration" },
            rhythm: { zh: "章节式停顿，镜头静止端正，靠切换而非运动推进", en: "chapter-like stillness; scenes advance by cuts, not camera movement" },
        },
        suggestions: { aspectRatio: "1.37:1" },
    },
    {
        id: "wong-kar-wai",
        name: { zh: "王家卫 · 霓虹抽帧独白", en: "Wong Kar-wai · Neon Step-Printed Reverie" },
        tagline: { zh: "霓虹混光、抽帧拖影、人物总在错过彼此", en: "Mixed neon light, step-printed smears, people forever missing each other" },
        palette: ["#0b3d2e", "#d92323", "#f2a03d", "#123a5c", "#e8dcc3"],
        dimensions: {
            palette: { zh: "高饱和霓虹色板：墨绿、红、琥珀与深蓝对撞，暗部压沉", en: "saturated neon palette of deep green, red, amber and midnight blue, shadows crushed dark" },
            composition: { zh: "偏心构图，前景遮挡与镜面反射叠层，人物被框在门框与玻璃之间", en: "off-centre composition layered with foreground obstructions and mirror reflections, figures framed in doorways and glass" },
            camera: { zh: "手持微晃，抽帧慢门拖影，广角贴近人物", en: "handheld with a slight sway, step-printed slow-shutter smearing, wide lens close to the faces" },
            lighting: { zh: "霓虹与钨丝混光，多色温并存，曝光略欠", en: "mixed neon and tungsten light, several colour temperatures at once, slightly underexposed" },
            rhythm: { zh: "绵长停留与省略跳切交替，时间感黏稠", en: "long lingering takes alternating with elliptical jump cuts, time feeling viscous" },
        },
        suggestions: { aspectRatio: "1.66:1" },
    },
    {
        id: "christopher-nolan",
        name: { zh: "克里斯托弗·诺兰 · 实拍史诗", en: "Christopher Nolan · Practical Epic" },
        tagline: { zh: "大画幅实景、人在环境面前渺小、平行时间线收束", en: "Large-format real locations, humans small against the world, parallel timelines converging" },
        palette: ["#1c2733", "#3d5a73", "#8fa3b0", "#d8d3c3", "#0d0d0f"],
        dimensions: {
            palette: { zh: "钢蓝灰色板：冷蓝、铁灰与骨白，低饱和写实", en: "steel blue-grey palette of cold blue, iron grey and bone white, desaturated and realistic" },
            composition: { zh: "宏大环境占满画面，人物只占一小部分，尺度对比强烈", en: "vast environments fill the frame with the human figure small inside them, scale contrast pronounced" },
            camera: { zh: "大画幅质感，实景拍摄，缓慢而坚定的推近与环绕", en: "large-format look, practical locations, slow and deliberate push-ins and orbits" },
            lighting: { zh: "自然光为主，高反差日光与真实光源，不修饰", en: "natural light first, high-contrast daylight and real practical sources, unpolished" },
            rhythm: { zh: "多线平行剪辑，节奏层层收紧，在同一时刻收束", en: "parallel cross-cutting that tightens line by line and converges on a single moment" },
        },
        suggestions: { aspectRatio: "2.39:1" },
    },
    {
        id: "david-fincher",
        name: { zh: "大卫·芬奇 · 冷峻精密控制", en: "David Fincher · Cold Precision" },
        tagline: { zh: "低饱和绿灰、机位如手术刀、信息密度拉满", en: "Desaturated green-grey, scalpel-precise camera, information density at maximum" },
        palette: ["#0e1a1a", "#1f3a3a", "#5c6b5e", "#9aa48f", "#d9d6cf"],
        dimensions: {
            palette: { zh: "去饱和绿灰色板：墨绿、灰绿与冷白，肤色也压冷", en: "desaturated green-grey palette of deep green, grey-green and cold white, skin tones cooled too" },
            composition: { zh: "构图精确到像素，几何线条锁定人物，留白带压迫感", en: "pixel-precise composition, geometric lines locking the figures in, negative space that presses in" },
            camera: { zh: "机械般平滑的移动，跟随人物头部微动，绝不手持", en: "robotic, perfectly smooth moves that follow the actors' smallest head turns, never handheld" },
            lighting: { zh: "低调光，动机光源（屏幕、台灯）主导，暗部细节保留", en: "low-key lighting driven by motivated sources (screens, desk lamps), shadow detail retained" },
            rhythm: { zh: "冷静匀速，靠信息揭示而非剪辑速度制造紧张", en: "calm, even pace; tension comes from information revealed, not cutting speed" },
        },
        suggestions: { aspectRatio: "2.39:1" },
    },
    {
        id: "studio-ghibli",
        name: { zh: "吉卜力 · 手绘田园日常", en: "Studio Ghibli · Hand-Drawn Pastoral" },
        tagline: { zh: "手绘质感、云与草地、日子过得很慢很暖", en: "Hand-painted texture, clouds and meadows, days passing slowly and warmly" },
        palette: ["#7fb069", "#a7c957", "#f2e8cf", "#6a8eae", "#e9c46a"],
        dimensions: {
            palette: { zh: "明亮自然色板：草绿、奶油、晴空蓝与暖阳黄", en: "bright natural palette of grass green, cream, sky blue and warm sun yellow" },
            composition: { zh: "远景建立镜头层层叠景，人物融入风景，画面有呼吸感", en: "layered wide establishing shots, figures nestled into the landscape, room to breathe" },
            camera: { zh: "缓慢横移与静止凝视，云和草先动、镜头后动", en: "slow pans and still holds; clouds and grass move first, the camera second" },
            lighting: { zh: "午后暖阳，积云投影缓缓飘过，光斑柔和", en: "warm afternoon sun, cumulus shadows drifting slowly across, soft dappling" },
            rhythm: { zh: "慢节奏，留白与日常动作的间歇（间）是叙事本身", en: "slow rhythm where pauses and everyday actions (ma) are the storytelling itself" },
        },
        suggestions: { aspectRatio: "1.85:1" },
    },
    {
        id: "quentin-tarantino",
        name: { zh: "昆汀·塔伦蒂诺 · 复古类型片", en: "Quentin Tarantino · Retro Genre Play" },
        tagline: { zh: "饱和原色、长对话张力、章节回闪与突然爆发", en: "Saturated primaries, long-dialogue tension, chapters, flashbacks and sudden eruptions" },
        palette: ["#d62828", "#f6c90e", "#1b1b1b", "#f4efe6", "#7a1f1f"],
        dimensions: {
            palette: { zh: "饱和原色色板：血红、明黄与黑白硬碰，复古印刷感", en: "saturated primary palette of blood red, bright yellow and hard black-and-white, vintage print feel" },
            composition: { zh: "低角度与后备箱视角，对话双人镜头久持不切", en: "low angles and trunk-shot viewpoints, dialogue two-shots held long without cutting" },
            camera: { zh: "长镜头调度为主，偶尔突然推镜（crash zoom）打破平稳", en: "long-take staging, broken now and then by a sudden crash zoom" },
            lighting: { zh: "高饱和实用光：餐馆霓虹、酒吧暖光，类型片式硬光", en: "saturated practicals (diner neon, bar warmth) with genre-picture hard light" },
            rhythm: { zh: "章节结构，张力长时间拉伸后瞬间爆发", en: "chapter structure; tension stretched over long stretches, then released in an instant" },
        },
        suggestions: { aspectRatio: "2.39:1" },
    },
    {
        id: "denis-villeneuve",
        name: { zh: "丹尼斯·维伦纽瓦 · 极简巨物", en: "Denis Villeneuve · Minimalist Monumental" },
        tagline: { zh: "单色雾霭、巨物压境、人小如尘", en: "Monochrome haze, monumental masses looming, humans small as dust" },
        palette: ["#d9c3a0", "#8c7a5f", "#3a3631", "#b8b0a4", "#e8e2d5"],
        dimensions: {
            palette: { zh: "近单色沙土色板：沙、灰褐与骨白，色彩被雾霭吃掉一半", en: "near-monochrome sand palette of dune, taupe and bone, colour half-eaten by haze" },
            composition: { zh: "极端负空间，巨物或地貌占据画面，人物小如尘点", en: "extreme negative space, monumental masses or landforms owning the frame, people as specks" },
            camera: { zh: "缓慢航拍与锁定远景，移动克制到近乎静止", en: "slow aerials and locked wide shots, movement restrained to near-stillness" },
            lighting: { zh: "雾霭漫射光，无明确光源方向，轮廓被大气吞没", en: "hazy diffused light with no clear source direction, contours swallowed by atmosphere" },
            rhythm: { zh: "极慢积累，靠体量与声压而非事件推进", en: "very slow accumulation; scale and sound pressure carry the scene, not events" },
        },
        suggestions: { aspectRatio: "2.39:1" },
    },
    {
        id: "zhang-yimou",
        name: { zh: "张艺谋 · 色彩仪式感", en: "Zhang Yimou · Colour Ritual" },
        tagline: { zh: "纯色场、队列阵形、色彩本身就是叙事", en: "Pure colour fields, massed formations, colour itself as narrative" },
        palette: ["#c8102e", "#f2b705", "#1b1b1b", "#f4efe6", "#2e5e1e"],
        dimensions: {
            palette: { zh: "高纯度纯色场：一场戏一个主色（红/金/黑/白）铺满画面", en: "fields of pure colour, one dominant hue per sequence (red, gold, black, white) flooding the frame" },
            composition: { zh: "群体阵形构图，人物排成几何队列，对称与重复成阵", en: "mass-formation composition, bodies arranged in geometric ranks, symmetry and repetition as pattern" },
            camera: { zh: "大摇臂横扫群体场面，俯瞰阵形变化", en: "sweeping crane moves across crowd scenes, overhead views of formations shifting" },
            lighting: { zh: "强色光与自然光结合，色彩浓度优先于真实感", en: "strong coloured light mixed with daylight, colour intensity valued over realism" },
            rhythm: { zh: "仪式化节奏，动作整齐划一，停顿带威压", en: "ritual pacing, movements in unison, pauses that carry ceremony and weight" },
        },
        suggestions: { aspectRatio: "2.39:1" },
    },
];

export function getDirectorPreset(id: string): DirectorPreset | undefined {
    return DIRECTOR_PRESETS.find((preset) => preset.id === id);
}

/**
 * 消毒任意来源的导演勾选（节点 metadata 读出时调用）：非数组返回空数组；
 * 未知 presetId、维度全非法的条目直接丢弃；维度去重并按固定顺序排列；同一预设只保留首条。
 */
export function sanitizeDirectorSelections(value: unknown): DirectorSelection[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const result: DirectorSelection[] = [];
    for (const item of value) {
        if (!item || typeof item !== "object") continue;
        const { presetId, dimensions } = item as { presetId?: unknown; dimensions?: unknown };
        if (typeof presetId !== "string" || !getDirectorPreset(presetId) || seen.has(presetId)) continue;
        if (!Array.isArray(dimensions)) continue;
        const valid = DIRECTOR_DIMENSIONS.filter((dimension) => dimensions.includes(dimension));
        if (!valid.length) continue;
        seen.add(presetId);
        result.push({ presetId, dimensions: valid });
    }
    return result;
}

/** 导演风格短标签：实际贡献了维度的预设名（按勾选顺序去重），用于结果节点的来源标记。 */
export function buildDirectorStyleLabel(selections: DirectorSelection[], locale: "zh" | "en"): string {
    const names: string[] = [];
    for (const selection of selections) {
        const preset = getDirectorPreset(selection.presetId);
        if (!preset || !selection.dimensions.length) continue;
        const name = locale === "en" ? preset.name.en : preset.name.zh;
        if (!names.includes(name)) names.push(name);
    }
    return names.join(" / ");
}

/** 一次勾选：某个预设 + 启用它的哪些维度。 */
export type DirectorSelection = {
    presetId: string;
    dimensions: DirectorDimension[];
};

/** 同维度冲突记录：dimension 原本来自 fromPresetId，被 toPresetId 覆盖。 */
export type DirectorOverride = {
    dimension: DirectorDimension;
    fromPresetId: string;
    toPresetId: string;
};

export type DirectorBuildResult = {
    /** 拼装好的提示词后缀（中文/英文各一串，按固定维度顺序排列）。 */
    promptZh: string;
    promptEn: string;
    /** 生效色板：最后一个启用了 palette 维度的预设的色板；无人启用时为空数组。 */
    palette: string[];
    /** 发生过同维度覆盖的记录（按发生顺序）。 */
    overridden: DirectorOverride[];
    /** 画幅建议：实际贡献了维度的预设给出的建议，按勾选顺序去重；只建议不硬改。 */
    aspectHints: { presetId: string; aspectRatio: string }[];
};

/**
 * 按勾选拼装提示词后缀。规则：勾选按数组顺序生效，同一维度后选覆盖先选（覆盖记入 overridden）；
 * 输出片段按 DIRECTOR_DIMENSIONS 的固定顺序排列，与勾选顺序无关，保证结果稳定。
 * 未知 presetId、空维度列表直接跳过。
 */
export function buildDirectorPrompt(selections: DirectorSelection[]): DirectorBuildResult {
    const winners = new Map<DirectorDimension, DirectorPreset>();
    const overridden: DirectorOverride[] = [];
    const contributed: DirectorPreset[] = [];
    for (const selection of selections) {
        const preset = getDirectorPreset(selection.presetId);
        if (!preset) continue;
        const dimensions = DIRECTOR_DIMENSIONS.filter((dimension) => selection.dimensions.includes(dimension));
        if (!dimensions.length) continue;
        contributed.push(preset);
        for (const dimension of dimensions) {
            const previous = winners.get(dimension);
            if (previous && previous.id !== preset.id) overridden.push({ dimension, fromPresetId: previous.id, toPresetId: preset.id });
            winners.set(dimension, preset);
        }
    }
    const fragmentsZh: string[] = [];
    const fragmentsEn: string[] = [];
    for (const dimension of DIRECTOR_DIMENSIONS) {
        const preset = winners.get(dimension);
        if (!preset) continue;
        fragmentsZh.push(preset.dimensions[dimension].zh);
        fragmentsEn.push(preset.dimensions[dimension].en);
    }
    const winningPresets = new Set(winners.values());
    const aspectHints: DirectorBuildResult["aspectHints"] = [];
    for (const preset of contributed) {
        if (!winningPresets.has(preset)) continue;
        if (!aspectHints.some((hint) => hint.aspectRatio === preset.suggestions.aspectRatio)) aspectHints.push({ presetId: preset.id, aspectRatio: preset.suggestions.aspectRatio });
    }
    return {
        promptZh: fragmentsZh.join("；"),
        promptEn: fragmentsEn.join("; "),
        palette: winners.get("palette")?.palette ?? [],
        overridden,
        aspectHints,
    };
}
