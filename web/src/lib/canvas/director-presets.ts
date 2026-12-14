/**
 * 电影导演选择器（D3）：把导演风格拆成结构化维度（风格/色板/构图/机位/光影/节奏/造型/相机器材），
 * 用户按维度勾选、跨预设混搭，拼装成提示词后缀，并附带生成参数建议（只建议、不硬改）。
 * 组织借 ComfyReel direction（Direction 按维度拼段落、catalog 存色板/构图/节奏条目）；
 * 预设以「风格特征」描述为主，名称用导演名/风格名 + 标签，便于识别而非逐帧模仿；
 * 全部提示词文案为本项目自写，不抄第三方原文。
 * 同一份数据结构两个承载方：配置节点内的导演选择器，与独立风格节点（连到生成节点生效），不造第二套。
 */

export type DirectorDimension = "style" | "palette" | "composition" | "camera" | "lighting" | "rhythm" | "styling" | "gear";

/** 拼装时的固定维度顺序，保证同一组勾选永远拼出同一串。原 5 维相对顺序不变，新 3 维插入。 */
export const DIRECTOR_DIMENSIONS: readonly DirectorDimension[] = ["style", "palette", "composition", "camera", "lighting", "rhythm", "styling", "gear"];

export type DirectorLocalizedText = { zh: string; en: string };

/**
 * 程序化视觉预览的示意口径（无现成图资产，不引入外部图片、不编造效果图）：
 * frame 决定构图示意图的版式，rhythm 决定节奏分镜图的格数/疏密，gearBadge 是相机徽标文案。
 * 预览只示意结构，实际生效口径以 dimensions 拼出的后缀为准，两者同源于同一预设条目。
 */
export type DirectorPreviewFrame = "center" | "symmetry" | "offcenter" | "wide" | "closeup" | "diagonal" | "layered" | "minimal" | "grid" | "vignette";
export type DirectorPreviewRhythm = "still" | "lingering" | "parallel" | "steady" | "slow" | "chapter" | "ritual" | "pulse" | "montage" | "observational";

export type DirectorPreset = {
    id: string;
    /** 显示名：导演名/风格名 + 风格标签。 */
    name: DirectorLocalizedText;
    /** 一句话风格特征。 */
    tagline: DirectorLocalizedText;
    /** 代表色板（hex 数组，大面积色在前）。 */
    palette: string[];
    /** 每个维度的结构化倾向文本（同时用作该维度的提示词片段）。 */
    dimensions: Record<DirectorDimension, DirectorLocalizedText>;
    /** 生成参数建议：画幅倾向。只给建议，调用方决定是否采用。 */
    suggestions: { aspectRatio: string };
    /** 程序化预览示意（构图版式/节奏格/相机徽标），见 DirectorPreviewFrame 注释。 */
    preview: { frame: DirectorPreviewFrame; rhythm: DirectorPreviewRhythm; gearBadge: string };
};

/** 内置风格库：8 个具名导演 + 14 个具名风格，共 22 个完整提示词预设。 */
export const DIRECTOR_PRESETS: readonly DirectorPreset[] = [
    {
        id: "wes-anderson",
        name: { zh: "韦斯·安德森 · 对称粉彩童话", en: "Wes Anderson · Symmetrical Pastel Fable" },
        tagline: { zh: "正面居中、粉彩色面、玩偶屋式的精密布景", en: "Dead-centre framing, pastel colour fields, dollhouse-precise sets" },
        palette: ["#f2e6c9", "#e8a2b4", "#a8c3a0", "#7fb3b0", "#f7f3e8"],
        dimensions: {
            style: { zh: "童话绘本式的平面化造型，世界被整理得过分整齐", en: "storybook flatness, a world tidied beyond realism" },
            palette: { zh: "粉彩色板：奶油黄、粉、薄荷绿与水蓝平涂，饱和度克制", en: "pastel palette of cream yellow, pink, mint green and powder blue in flat fields, saturation kept low" },
            composition: { zh: "绝对居中对称构图，主体正对镜头，背景平面化如舞台布景", en: "perfectly centred symmetrical composition, subject facing the lens, background flattened like a stage set" },
            camera: { zh: "固定机位正面平视，偶尔横向平移与快速摇镜切换景别", en: "locked-off frontal eye-level camera, occasional lateral tracks and whip pans between setups" },
            lighting: { zh: "均匀平光，无明显阴影方向，像绘本插画的光", en: "even, flat lighting with no strong shadow direction, like a picture-book illustration" },
            rhythm: { zh: "章节式停顿，镜头静止端正，靠切换而非运动推进", en: "chapter-like stillness; scenes advance by cuts, not camera movement" },
            styling: { zh: "服装与道具成套配色，制服感、复古剪裁，物件摆位一丝不苟", en: "costumes and props colour-matched in sets, uniform-like vintage tailoring, objects placed with obsessive precision" },
            gear: { zh: "35mm 定焦镜头，轻微暗角与胶片颗粒，画面边缘略带柔焦", en: "35mm prime lens look, gentle vignette and film grain, edges falling slightly soft" },
        },
        suggestions: { aspectRatio: "1.37:1" },
        preview: { frame: "symmetry", rhythm: "chapter", gearBadge: "35mm 定焦" },
    },
    {
        id: "wong-kar-wai",
        name: { zh: "王家卫 · 霓虹抽帧独白", en: "Wong Kar-wai · Neon Step-Printed Reverie" },
        tagline: { zh: "霓虹混光、抽帧拖影、人物总在错过彼此", en: "Mixed neon light, step-printed smears, people forever missing each other" },
        palette: ["#0b3d2e", "#d92323", "#f2a03d", "#123a5c", "#e8dcc3"],
        dimensions: {
            style: { zh: "都市夜色里的抒情写实，情绪先于情节", en: "lyrical realism in city night, mood ahead of plot" },
            palette: { zh: "高饱和霓虹色板：墨绿、红、琥珀与深蓝对撞，暗部压沉", en: "saturated neon palette of deep green, red, amber and midnight blue, shadows crushed dark" },
            composition: { zh: "偏心构图，前景遮挡与镜面反射叠层，人物被框在门框与玻璃之间", en: "off-centre composition layered with foreground obstructions and mirror reflections, figures framed in doorways and glass" },
            camera: { zh: "手持微晃，抽帧慢门拖影，广角贴近人物", en: "handheld with a slight sway, step-printed slow-shutter smearing, wide lens close to the faces" },
            lighting: { zh: "霓虹与钨丝混光，多色温并存，曝光略欠", en: "mixed neon and tungsten light, several colour temperatures at once, slightly underexposed" },
            rhythm: { zh: "绵长停留与省略跳切交替，时间感黏稠", en: "long lingering takes alternating with elliptical jump cuts, time feeling viscous" },
            styling: { zh: "旗袍与西装的复古都市造型，发型妆容带年代感，烟雾与雨水做质感", en: "vintage urban styling of qipao and suits, period hair and makeup, smoke and rain for texture" },
            gear: { zh: "广角镜头贴身拍摄，慢门拖影，胶片颗粒粗重", en: "wide lens held close, slow-shutter smearing, heavy film grain" },
        },
        suggestions: { aspectRatio: "1.66:1" },
        preview: { frame: "layered", rhythm: "lingering", gearBadge: "广角手持" },
    },
    {
        id: "christopher-nolan",
        name: { zh: "克里斯托弗·诺兰 · 实拍史诗", en: "Christopher Nolan · Practical Epic" },
        tagline: { zh: "大画幅实景、人在环境面前渺小、平行时间线收束", en: "Large-format real locations, humans small against the world, parallel timelines converging" },
        palette: ["#1c2733", "#3d5a73", "#8fa3b0", "#d8d3c3", "#0d0d0f"],
        dimensions: {
            style: { zh: "冷峻的实拍史诗，物理真实感压倒一切", en: "cold practical epic, physical believability above all" },
            palette: { zh: "钢蓝灰色板：冷蓝、铁灰与骨白，低饱和写实", en: "steel blue-grey palette of cold blue, iron grey and bone white, desaturated and realistic" },
            composition: { zh: "宏大环境占满画面，人物只占一小部分，尺度对比强烈", en: "vast environments fill the frame with the human figure small inside them, scale contrast pronounced" },
            camera: { zh: "大画幅质感，实景拍摄，缓慢而坚定的推近与环绕", en: "large-format look, practical locations, slow and deliberate push-ins and orbits" },
            lighting: { zh: "自然光为主，高反差日光与真实光源，不修饰", en: "natural light first, high-contrast daylight and real practical sources, unpolished" },
            rhythm: { zh: "多线平行剪辑，节奏层层收紧，在同一时刻收束", en: "parallel cross-cutting that tightens line by line and converges on a single moment" },
            styling: { zh: "功能性服装与真实材质，风尘与磨损都保留，不做造型美化", en: "functional costumes in real materials, dust and wear kept, no styling gloss" },
            gear: { zh: "IMAX 大画幅胶片质感，细节锐利，景深真实", en: "IMAX large-format film look, razor detail, honest depth of field" },
        },
        suggestions: { aspectRatio: "2.39:1" },
        preview: { frame: "wide", rhythm: "parallel", gearBadge: "IMAX 大画幅" },
    },
    {
        id: "david-fincher",
        name: { zh: "大卫·芬奇 · 冷峻精密控制", en: "David Fincher · Cold Precision" },
        tagline: { zh: "低饱和绿灰、机位如手术刀、信息密度拉满", en: "Desaturated green-grey, scalpel-precise camera, information density at maximum" },
        palette: ["#0e1a1a", "#1f3a3a", "#5c6b5e", "#9aa48f", "#d9d6cf"],
        dimensions: {
            style: { zh: "阴郁的都市悬疑，秩序之下全是裂缝", en: "brooding urban suspense, cracks under the order" },
            palette: { zh: "去饱和绿灰色板：墨绿、灰绿与冷白，肤色也压冷", en: "desaturated green-grey palette of deep green, grey-green and cold white, skin tones cooled too" },
            composition: { zh: "构图精确到像素，几何线条锁定人物，留白带压迫感", en: "pixel-precise composition, geometric lines locking the figures in, negative space that presses in" },
            camera: { zh: "机械般平滑的移动，跟随人物头部微动，绝不手持", en: "robotic, perfectly smooth moves that follow the actors' smallest head turns, never handheld" },
            lighting: { zh: "低调光，动机光源（屏幕、台灯）主导，暗部细节保留", en: "low-key lighting driven by motivated sources (screens, desk lamps), shadow detail retained" },
            rhythm: { zh: "冷静匀速，靠信息揭示而非剪辑速度制造紧张", en: "calm, even pace; tension comes from information revealed, not cutting speed" },
            styling: { zh: "都市精英的冷色正装与极简室内，物件摆放带强迫症式秩序", en: "cold-toned tailoring and minimalist interiors, objects arranged with compulsive order" },
            gear: { zh: "高分辨率数字摄影机，画面干净锐利，暗部层次分明", en: "high-resolution digital cinema camera, clean sharp image, layered shadows" },
        },
        suggestions: { aspectRatio: "2.39:1" },
        preview: { frame: "offcenter", rhythm: "steady", gearBadge: "数字摄影机" },
    },
    {
        id: "studio-ghibli",
        name: { zh: "吉卜力 · 手绘田园日常", en: "Studio Ghibli · Hand-Drawn Pastoral" },
        tagline: { zh: "手绘质感、云与草地、日子过得很慢很暖", en: "Hand-painted texture, clouds and meadows, days passing slowly and warmly" },
        palette: ["#7fb069", "#a7c957", "#f2e8cf", "#6a8eae", "#e9c46a"],
        dimensions: {
            style: { zh: "手绘动画的田园日常，万物有灵", en: "hand-drawn pastoral everyday, everything quietly alive" },
            palette: { zh: "明亮自然色板：草绿、奶油、晴空蓝与暖阳黄", en: "bright natural palette of grass green, cream, sky blue and warm sun yellow" },
            composition: { zh: "远景建立镜头层层叠景，人物融入风景，画面有呼吸感", en: "layered wide establishing shots, figures nestled into the landscape, room to breathe" },
            camera: { zh: "缓慢横移与静止凝视，云和草先动、镜头后动", en: "slow pans and still holds; clouds and grass move first, the camera second" },
            lighting: { zh: "午后暖阳，积云投影缓缓飘过，光斑柔和", en: "warm afternoon sun, cumulus shadows drifting slowly across, soft dappling" },
            rhythm: { zh: "慢节奏，留白与日常动作的间歇（间）是叙事本身", en: "slow rhythm where pauses and everyday actions (ma) are the storytelling itself" },
            styling: { zh: "朴素日常服装，围裙、草帽与布包，食物与器物画得格外用心", en: "plain everyday clothes, aprons, straw hats and cloth bags, food and objects drawn with extra care" },
            gear: { zh: "手绘水彩背景与赛璐璐人物，线条带手感，色彩平涂", en: "hand-painted watercolour backgrounds with cel characters, hand-drawn lines, flat colour" },
        },
        suggestions: { aspectRatio: "1.85:1" },
        preview: { frame: "wide", rhythm: "slow", gearBadge: "手绘赛璐璐" },
    },
    {
        id: "quentin-tarantino",
        name: { zh: "昆汀·塔伦蒂诺 · 复古类型片", en: "Quentin Tarantino · Retro Genre Play" },
        tagline: { zh: "饱和原色、长对话张力、章节回闪与突然爆发", en: "Saturated primaries, long-dialogue tension, chapters, flashbacks and sudden eruptions" },
        palette: ["#d62828", "#f6c90e", "#1b1b1b", "#f4efe6", "#7a1f1f"],
        dimensions: {
            style: { zh: "复古类型片拼贴，暴力与幽默同框", en: "retro genre collage, violence and humour in the same frame" },
            palette: { zh: "饱和原色色板：血红、明黄与黑白硬碰，复古印刷感", en: "saturated primary palette of blood red, bright yellow and hard black-and-white, vintage print feel" },
            composition: { zh: "低角度与后备箱视角，对话双人镜头久持不切", en: "low angles and trunk-shot viewpoints, dialogue two-shots held long without cutting" },
            camera: { zh: "长镜头调度为主，偶尔突然推镜（crash zoom）打破平稳", en: "long-take staging, broken now and then by a sudden crash zoom" },
            lighting: { zh: "高饱和实用光：餐馆霓虹、酒吧暖光，类型片式硬光", en: "saturated practicals (diner neon, bar warmth) with genre-picture hard light" },
            rhythm: { zh: "章节结构，张力长时间拉伸后瞬间爆发", en: "chapter structure; tension stretched over long stretches, then released in an instant" },
            styling: { zh: "黑西装白衬衫、复古连衣裙与老式汽车，造型符号化", en: "black suits and white shirts, vintage dresses and old cars, styling as iconography" },
            gear: { zh: "70mm 胶片与复古放映质感，色彩浓烈，颗粒明显", en: "70mm film and vintage projection feel, punchy colour, visible grain" },
        },
        suggestions: { aspectRatio: "2.39:1" },
        preview: { frame: "closeup", rhythm: "chapter", gearBadge: "70mm 胶片" },
    },
    {
        id: "denis-villeneuve",
        name: { zh: "丹尼斯·维伦纽瓦 · 极简巨物", en: "Denis Villeneuve · Minimalist Monumental" },
        tagline: { zh: "单色雾霭、巨物压境、人小如尘", en: "Monochrome haze, monumental masses looming, humans small as dust" },
        palette: ["#d9c3a0", "#8c7a5f", "#3a3631", "#b8b0a4", "#e8e2d5"],
        dimensions: {
            style: { zh: "极简的巨物美学，沉默比对白多", en: "minimalist monumental aesthetic, more silence than dialogue" },
            palette: { zh: "近单色沙土色板：沙、灰褐与骨白，色彩被雾霭吃掉一半", en: "near-monochrome sand palette of dune, taupe and bone, colour half-eaten by haze" },
            composition: { zh: "极端负空间，巨物或地貌占据画面，人物小如尘点", en: "extreme negative space, monumental masses or landforms owning the frame, people as specks" },
            camera: { zh: "缓慢航拍与锁定远景，移动克制到近乎静止", en: "slow aerials and locked wide shots, movement restrained to near-stillness" },
            lighting: { zh: "雾霭漫射光，无明确光源方向，轮廓被大气吞没", en: "hazy diffused light with no clear source direction, contours swallowed by atmosphere" },
            rhythm: { zh: "极慢积累，靠体量与声压而非事件推进", en: "very slow accumulation; scale and sound pressure carry the scene, not events" },
            styling: { zh: "粗粝的功能性服装与巨型建筑，材质以石、沙、金属为主", en: "rough functional costumes against monumental architecture, materials of stone, sand and metal" },
            gear: { zh: "大画幅数字摄影，雾霭中保留细腻层次", en: "large-format digital capture, delicate gradation inside the haze" },
        },
        suggestions: { aspectRatio: "2.39:1" },
        preview: { frame: "minimal", rhythm: "slow", gearBadge: "大画幅数字" },
    },
    {
        id: "zhang-yimou",
        name: { zh: "张艺谋 · 色彩仪式感", en: "Zhang Yimou · Colour Ritual" },
        tagline: { zh: "纯色场、队列阵形、色彩本身就是叙事", en: "Pure colour fields, massed formations, colour itself as narrative" },
        palette: ["#c8102e", "#f2b705", "#1b1b1b", "#f4efe6", "#2e5e1e"],
        dimensions: {
            style: { zh: "东方仪式感的色彩史诗", en: "an eastern ritual epic told in colour" },
            palette: { zh: "高纯度纯色场：一场戏一个主色（红/金/黑/白）铺满画面", en: "fields of pure colour, one dominant hue per sequence (red, gold, black, white) flooding the frame" },
            composition: { zh: "群体阵形构图，人物排成几何队列，对称与重复成阵", en: "mass-formation composition, bodies arranged in geometric ranks, symmetry and repetition as pattern" },
            camera: { zh: "大摇臂横扫群体场面，俯瞰阵形变化", en: "sweeping crane moves across crowd scenes, overhead views of formations shifting" },
            lighting: { zh: "强色光与自然光结合，色彩浓度优先于真实感", en: "strong coloured light mixed with daylight, colour intensity valued over realism" },
            rhythm: { zh: "仪式化节奏，动作整齐划一，停顿带威压", en: "ritual pacing, movements in unison, pauses that carry ceremony and weight" },
            styling: { zh: "同色系成套服装与旗帜阵列，服饰按场次整场换色", en: "matching costume sets and banner arrays, whole scenes re-coloured at once" },
            gear: { zh: "广角全景镜头，色彩饱和度拉满，画面如织锦", en: "wide panoramic lens, saturation pushed to the limit, frames like woven tapestry" },
        },
        suggestions: { aspectRatio: "2.39:1" },
        preview: { frame: "symmetry", rhythm: "ritual", gearBadge: "广角全景" },
    },
    {
        id: "natural-realism",
        name: { zh: "自然写实 · 生活流", en: "Natural Realism · Slice of Life" },
        tagline: { zh: "不打光的生活现场，真实皮肤与真实房间", en: "Unlit everyday reality, real skin and real rooms" },
        palette: ["#b8a88f", "#6b7a5e", "#d9d2c4", "#8a6f55", "#3f3a33"],
        dimensions: {
            style: { zh: "生活流写实，不修饰、不摆拍", en: "slice-of-life realism, unpolished and unstaged" },
            palette: { zh: "大地色色板：米、褐、灰绿，色彩来自环境本身", en: "earthy palette of beige, brown and grey-green, colour coming from the place itself" },
            composition: { zh: "观察式构图，人物常被门框与家具切分，留出生活痕迹", en: "observational framing, figures divided by doorways and furniture, traces of living left in" },
            camera: { zh: "固定机位或极缓跟随，像旁观者站在房间一角", en: "locked-off or barely following camera, like a bystander in the corner of the room" },
            lighting: { zh: "只用现场光：窗光、顶灯、电视光，色温不统一也保留", en: "available light only: window, ceiling lamp, television glow, mixed colour temperatures kept" },
            rhythm: { zh: "真实时间流速，长镜头等事情自己发生", en: "real-time pacing, long takes waiting for things to happen" },
            styling: { zh: "日常便装与真实家居，杂物、褶皱与磨损都在", en: "everyday clothes and real interiors, clutter, creases and wear all present" },
            gear: { zh: "小机身数字摄影，轻微噪点，肤色真实不磨皮", en: "small-body digital camera, slight noise, honest skin without smoothing" },
        },
        suggestions: { aspectRatio: "1.85:1" },
        preview: { frame: "offcenter", rhythm: "observational", gearBadge: "available light" },
    },
    {
        id: "film-noir",
        name: { zh: "黑色电影 · 雨夜阴影", en: "Film Noir · Rain and Shadow" },
        tagline: { zh: "百叶窗光影、雨夜街道、宿命感拉满", en: "Venetian-blind shadows, rainy streets, fate closing in" },
        palette: ["#101014", "#2b2b33", "#8c8c94", "#d8d8dc", "#4a3f35"],
        dimensions: {
            style: { zh: "黑白犯罪片的宿命氛围", en: "the fatalistic mood of black-and-white crime pictures" },
            palette: { zh: "黑白高反差色板：纯黑、银灰与刺眼高光，中间调被压扁", en: "high-contrast black-and-white palette of pure black, silver grey and glaring highlights, midtones crushed" },
            composition: { zh: "斜线与框中框构图，人物被阴影切成两半", en: "diagonal lines and frames within frames, faces split by shadow" },
            camera: { zh: "低角度仰拍与缓慢推近，镜头带威胁感", en: "low angles and slow push-ins, the camera itself threatening" },
            lighting: { zh: "百叶窗条纹光、路灯光晕、烟雾中的光束", en: "venetian-blind stripes, streetlamp halos, light shafts through smoke" },
            rhythm: { zh: "匀速推进的宿命节奏，旁白式停顿", en: "steady fatalistic pacing with voiceover-like pauses" },
            styling: { zh: "风衣、礼帽与波浪卷发，雨伞与霓虹招牌做背景", en: "trench coats, fedoras and waved hair, umbrellas and neon signs behind" },
            gear: { zh: "黑白胶片颗粒，硬光阴影边缘锐利", en: "black-and-white film grain, hard shadows with razor edges" },
        },
        suggestions: { aspectRatio: "1.37:1" },
        preview: { frame: "diagonal", rhythm: "steady", gearBadge: "黑白胶片" },
    },
    {
        id: "cyberpunk",
        name: { zh: "赛博朋克 · 霓虹雨城", en: "Cyberpunk · Neon Rain City" },
        tagline: { zh: "义体与全息广告，雨水里全是霓虹", en: "Augments and holograms, neon in every puddle" },
        palette: ["#0a0a1a", "#ff2a6d", "#05d9e8", "#7b2ff7", "#d1f7ff"],
        dimensions: {
            style: { zh: "高科技低生活的霓虹都市", en: "high-tech low-life neon city" },
            palette: { zh: "霓虹色板：品红、青蓝与紫对撞，深黑底色托住高光", en: "neon palette of magenta, cyan and violet colliding over deep black" },
            composition: { zh: "层层叠叠的招牌与全息界面填满画面，人物在信息洪流里", en: "signs and holographic interfaces layered to fill the frame, people inside the information flood" },
            camera: { zh: "贴身跟拍与快速横移，偶尔无人机俯冲穿楼", en: "close tracking and fast lateral moves, occasional drone dives between towers" },
            lighting: { zh: "霓虹与全息光源混杂，雨水与雾气把光晕放大", en: "mixed neon and hologram light, rain and fog blooming every glow" },
            rhythm: { zh: "脉冲式节奏，快切与电子节拍同步", en: "pulsing rhythm, quick cuts locked to an electronic beat" },
            styling: { zh: "机能风服装、发光配饰与义体改造，透明材质与反光面料", en: "techwear, glowing accessories and augmentations, transparent and reflective fabrics" },
            gear: { zh: "变形宽银幕镜头，水平光晕与椭圆光斑", en: "anamorphic lens look, horizontal flares and oval bokeh" },
        },
        suggestions: { aspectRatio: "2.39:1" },
        preview: { frame: "layered", rhythm: "pulse", gearBadge: "变形宽银幕" },
    },
    {
        id: "ink-wash",
        name: { zh: "水墨动画 · 留白山水", en: "Ink Wash Animation · Empty Mountains" },
        tagline: { zh: "墨分五色，山水在留白里呼吸", en: "Five shades of ink, mountains breathing in empty space" },
        palette: ["#f4f1e8", "#2b2b2b", "#6e6e6e", "#a8b5a0", "#b03a2e"],
        dimensions: {
            style: { zh: "中国水墨动画，写意不写实", en: "Chinese ink-wash animation, impression over depiction" },
            palette: { zh: "宣纸白与墨黑为主，淡赭石与花青点缀，朱红只作印章一笔", en: "rice-paper white and ink black, touches of ochre and indigo, vermilion only as a seal stamp" },
            composition: { zh: "大面积留白，山水偏居一角，人物小如芥子", en: "vast empty space, landscape tucked into a corner, figures small as mustard seeds" },
            camera: { zh: "镜头如卷轴缓缓展开，横移代替推拉", en: "the camera unrolls like a scroll, lateral drift instead of push-ins" },
            lighting: { zh: "无明确光源，靠墨色浓淡分阴阳", en: "no explicit light source; ink density itself makes light and shade" },
            rhythm: { zh: "极慢，停顿与空白是节奏本身", en: "extremely slow; pauses and emptiness are the rhythm" },
            styling: { zh: "宽袍大袖与蓑衣斗笠，衣纹用线条概括", en: "wide robes, straw capes and hats, garments summarised in line work" },
            gear: { zh: "宣纸纹理与水墨晕染边缘，笔触可见", en: "rice-paper texture and bleeding ink edges, brushwork visible" },
        },
        suggestions: { aspectRatio: "1.85:1" },
        preview: { frame: "minimal", rhythm: "slow", gearBadge: "宣纸水墨" },
    },
    {
        id: "anime-cel",
        name: { zh: "日系赛璐璐 · 青春动画", en: "Anime Cel · Youth Animation" },
        tagline: { zh: "干净线条与高饱和天空，青春感扑面", en: "Clean lines and saturated skies, youth in the air" },
        palette: ["#4aa3df", "#f7d154", "#ffffff", "#3b4a6b", "#f28ba8"],
        dimensions: {
            style: { zh: "电视动画的明亮青春感", en: "the bright youthfulness of TV animation" },
            palette: { zh: "高饱和蓝天白云色板，肤色与制服色块分明", en: "saturated blue-sky palette, skin and uniform colour blocks kept distinct" },
            composition: { zh: "仰拍天空与电线杆的标志性构图，人物在画面下三分之一", en: "signature low angles of sky and power lines, figures in the lower third" },
            camera: { zh: "静止背景上人物小动作，偶尔快速推镜给表情特写", en: "small character movements over still backgrounds, sudden push-ins for expression close-ups" },
            lighting: { zh: "正午阳光与夕阳逆光，影子是整块的色面", en: "midday sun and backlit sunsets, shadows as flat colour shapes" },
            rhythm: { zh: "日常段落舒缓，情绪点突然加速", en: "relaxed daily stretches with sudden emotional accelerations" },
            styling: { zh: "校服、运动鞋与书包，发型轮廓夸张好认", en: "school uniforms, sneakers and bags, hair silhouettes exaggerated and readable" },
            gear: { zh: "赛璐璐平涂与干净描线，高光是白色块面", en: "cel flat colour with clean line art, highlights as white shapes" },
        },
        suggestions: { aspectRatio: "16:9" },
        preview: { frame: "wide", rhythm: "pulse", gearBadge: "赛璐璐平涂" },
    },
    {
        id: "pixel-art",
        name: { zh: "像素游戏 · 8-bit 世界", en: "Pixel Art · 8-bit World" },
        tagline: { zh: "方块像素与有限色板，复古游戏画面", en: "Chunky pixels and a limited palette, retro game frames" },
        palette: ["#1a1c2c", "#5d275d", "#b13e53", "#ef7d57", "#ffcd75"],
        dimensions: {
            style: { zh: "复古游戏像素画风", en: "retro game pixel art" },
            palette: { zh: "有限色板：每种颜色都是精心挑的色块，无渐变", en: "limited palette of hand-picked colour blocks, no gradients" },
            composition: { zh: "横版卷轴式构图，地面与背景分层清晰", en: "side-scroller composition, ground and background in clear layers" },
            camera: { zh: "镜头横向滚动跟随，逐格跳动不平滑", en: "side-scrolling camera moving in discrete steps, never smooth" },
            lighting: { zh: "光影用色块明暗表示，阴影是深色像素面", en: "light and shade as darker pixel blocks" },
            rhythm: { zh: "帧动画节奏，动作分格跳跃", en: "frame-animation rhythm, movement in discrete poses" },
            styling: { zh: "角色造型方块化，轮廓靠像素点阵识别", en: "blocky characters recognised by pixel silhouette" },
            gear: { zh: "像素点阵渲染，边缘锯齿是风格本身", en: "pixel-grid rendering, jagged edges as the style itself" },
        },
        suggestions: { aspectRatio: "4:3" },
        preview: { frame: "grid", rhythm: "pulse", gearBadge: "像素渲染" },
    },
    {
        id: "claymation",
        name: { zh: "黏土定格 · 手作温度", en: "Claymation · Handmade Warmth" },
        tagline: { zh: "指纹留在黏土上，世界一格一格动", en: "Fingerprints in the clay, a world moving frame by frame" },
        palette: ["#d96f4e", "#7a9e7e", "#f2d492", "#5b7fa6", "#8c5a44"],
        dimensions: {
            style: { zh: "手工定格动画的笨拙温度", en: "the clumsy warmth of handmade stop-motion" },
            palette: { zh: "陶土与毛毡的哑光色板，颜色带手工不均匀", en: "matte clay and felt palette, colour slightly uneven by hand" },
            composition: { zh: "微缩布景式构图，景深浅，边缘露出手工痕迹", en: "miniature-set composition, shallow depth, handmade traces at the edges" },
            camera: { zh: "固定机位逐帧拍摄，运动带定格特有的顿挫", en: "locked camera shot frame by frame, movement with stop-motion stutter" },
            lighting: { zh: "小台灯式的暖光，阴影柔软，布景光感明显", en: "warm desk-lamp light, soft shadows, obvious miniature-set lighting" },
            rhythm: { zh: "一格一格的呼吸感，停顿比动作多", en: "frame-by-frame breathing, more pauses than movement" },
            styling: { zh: "毛线、纽扣与黏土捏成的服装道具，指纹可见", en: "yarn, buttons and clay costumes and props, fingerprints visible" },
            gear: { zh: "微距镜头拍微缩布景，浅景深与手工质感", en: "macro lens on miniature sets, shallow depth and handmade texture" },
        },
        suggestions: { aspectRatio: "1.85:1" },
        preview: { frame: "center", rhythm: "still", gearBadge: "定格逐帧" },
    },
    {
        id: "documentary",
        name: { zh: "纪录片 · 观察者", en: "Documentary · The Observer" },
        tagline: { zh: "长焦偷拍感，真实事件自己展开", en: "Telephoto fly-on-the-wall, real events unfolding" },
        palette: ["#9aa5a1", "#5e6a66", "#d6d3c8", "#7a5c48", "#2e3436"],
        dimensions: {
            style: { zh: "观察式纪录片，不干预现场", en: "observational documentary, never intervening" },
            palette: { zh: "低饱和纪实色板，色彩服从现场", en: "desaturated reportage palette, colour obeying the location" },
            composition: { zh: "长焦压缩空间，前景常有虚化遮挡，构图带偶然性", en: "telephoto compression, blurred foreground obstructions, accidental composition" },
            camera: { zh: "手持长焦跟随，偶尔重新对焦与找主体", en: "handheld telephoto following, occasional refocus hunting for the subject" },
            lighting: { zh: "现场光不补光，曝光随环境变化", en: "available light with no fill, exposure shifting with the environment" },
            rhythm: { zh: "事件驱动的长段落，剪辑保留等待时间", en: "event-driven long stretches, waiting time kept in the edit" },
            styling: { zh: "真实人物与真实场所，服装是生活本身", en: "real people in real places, clothes are life itself" },
            gear: { zh: "长焦镜头与轻微手持抖动，纪实噪点", en: "telephoto lens with slight handheld shake, documentary noise" },
        },
        suggestions: { aspectRatio: "16:9" },
        preview: { frame: "offcenter", rhythm: "observational", gearBadge: "长焦手持" },
    },
    {
        id: "spaghetti-western",
        name: { zh: "意式西部片 · 荒原对峙", en: "Spaghetti Western · Desert Standoff" },
        tagline: { zh: "极端特写与荒原远景来回切，汗与尘土", en: "Extreme close-ups against desert wides, sweat and dust" },
        palette: ["#c98f4e", "#8a5a33", "#e8d9b0", "#5e4630", "#2b2118"],
        dimensions: {
            style: { zh: "荒原对峙的西部片仪式", en: "the western standoff ritual on empty land" },
            palette: { zh: "尘土色板：赭黄、土褐与褪色蓝天", en: "dust palette of ochre, earth brown and faded blue sky" },
            composition: { zh: "极端面部特写与荒原大远景交替，眼睛占满画面", en: "extreme facial close-ups alternating with desert wides, eyes filling the frame" },
            camera: { zh: "缓慢推近到眼睛，突然甩镜到对手", en: "slow push-ins to the eyes, sudden whip pans to the opponent" },
            lighting: { zh: "烈日硬光，帽檐阴影压住眼睛", en: "hard desert sun, hat-brim shadow cutting across the eyes" },
            rhythm: { zh: "对峙的长时间静止，爆发只在一瞬", en: "long stillness of the standoff, eruption in a single instant" },
            styling: { zh: "破旧斗篷、宽檐帽与沾尘的靴子，胡茬与汗珠特写", en: "worn ponchos, wide-brim hats and dusty boots, stubble and sweat in close-up" },
            gear: { zh: "宽银幕长焦压缩，热浪让远景抖动", en: "widescreen telephoto compression, heat haze shimmering in the distance" },
        },
        suggestions: { aspectRatio: "2.39:1" },
        preview: { frame: "closeup", rhythm: "lingering", gearBadge: "宽银幕长焦" },
    },
    {
        id: "musical-stage",
        name: { zh: "歌舞片 · 舞台光华", en: "Musical · Stage Spectacle" },
        tagline: { zh: "顶光与群舞队形，快乐要溢出画面", en: "Top light and chorus formations, joy overflowing the frame" },
        palette: ["#e94f7a", "#f7c948", "#2ec4b6", "#fff3e0", "#6a4c93"],
        dimensions: {
            style: { zh: "黄金年代歌舞片的舞台华彩", en: "golden-age musical stage spectacle" },
            palette: { zh: "糖果色板：玫红、金黄与湖蓝，饱和度拉满", en: "candy palette of rose, gold and teal at full saturation" },
            composition: { zh: "群舞几何队形，领舞居中，舞台纵深层层展开", en: "geometric chorus formations, lead dancer centred, stage depth unfolding in layers" },
            camera: { zh: "摇臂升降与横移跟随舞步，镜头也跳舞", en: "crane rises and lateral moves following the steps, the camera dancing too" },
            lighting: { zh: "舞台顶光与追光，亮片与地板反光闪烁", en: "stage top light and spotlights, sequins and floor reflections sparkling" },
            rhythm: { zh: "音乐节拍驱动剪辑，段落以造型亮相收尾", en: "cuts driven by the beat, numbers ending on a tableau pose" },
            styling: { zh: "亮片礼服、燕尾服与夸张头饰，服装为舞蹈服务", en: "sequinned gowns, tailcoats and extravagant headdresses, costumes built for dance" },
            gear: { zh: "大摇臂全景与柔光镜，高光带星芒", en: "big crane wides with diffusion filters, highlights blooming into stars" },
        },
        suggestions: { aspectRatio: "2.39:1" },
        preview: { frame: "symmetry", rhythm: "montage", gearBadge: "摇臂全景" },
    },
    {
        id: "gothic-horror",
        name: { zh: "哥特恐怖 · 古堡夜雾", en: "Gothic Horror · Castle Fog" },
        tagline: { zh: "烛光与长影，建筑本身在吓人", en: "Candlelight and long shadows, the building itself frightening" },
        palette: ["#14161c", "#3a3f4a", "#8a8f98", "#c9b48a", "#5e1f24"],
        dimensions: {
            style: { zh: "哥特式阴森与华丽并存", en: "gothic gloom and grandeur together" },
            palette: { zh: "冷灰与烛光金对撞，暗红只点缀一处", en: "cold grey against candlelight gold, dark red as a single accent" },
            composition: { zh: "高耸建筑压顶构图，人物在拱门与楼梯间渺小", en: "towering architecture pressing down, figures small in arches and stairwells" },
            camera: { zh: "极缓推近走廊尽头，镜头像在屏息", en: "extremely slow push-ins down corridors, the camera holding its breath" },
            lighting: { zh: "烛光与月光，阴影比光多，长影爬墙", en: "candlelight and moonlight, more shadow than light, long shadows climbing walls" },
            rhythm: { zh: "缓慢积累的 dread，惊吓靠留白而非跳吓", en: "slowly accumulating dread, fear from emptiness rather than jump scares" },
            styling: { zh: "维多利亚长裙与高领礼服，蕾丝、银器与旧油画", en: "Victorian gowns and high-collared suits, lace, silverware and old oil paintings" },
            gear: { zh: "低照度拍摄，暗部带颗粒，烛光光晕柔和", en: "low-light capture, grain in the shadows, soft candle halos" },
        },
        suggestions: { aspectRatio: "1.85:1" },
        preview: { frame: "vignette", rhythm: "slow", gearBadge: "烛光低照度" },
    },
    {
        id: "retro-scifi",
        name: { zh: "复古科幻 · 五十年代未来", en: "Retro Sci-Fi · Fifties Future" },
        tagline: { zh: "铆钉飞船与玻璃罩头盔，未来是手绘的", en: "Riveted rockets and bubble helmets, a hand-painted future" },
        palette: ["#d94f30", "#f2c14e", "#3e7cb1", "#e8e3d3", "#243b53"],
        dimensions: {
            style: { zh: "五十年代科幻画报的未来想象", en: "the future as fifties sci-fi pulp covers imagined it" },
            palette: { zh: "特艺彩色板：信号红、铬黄与天空蓝", en: "Technicolor palette of signal red, chrome yellow and sky blue" },
            composition: { zh: "斜线动势构图，飞船与星球成对角，人物仰望", en: "diagonal dynamic composition, rocket and planet on the diagonal, figures looking up" },
            camera: { zh: "模型特摄式移动，镜头带舞台感的平移", en: "model-effects camera moves, stage-like lateral pans" },
            lighting: { zh: "影棚硬光模拟外星阳光，阴影边缘分明", en: "studio hard light standing in for alien sunlight, crisp shadow edges" },
            rhythm: { zh: "冒险连载式节奏，每段以悬念收尾", en: "serial-adventure pacing, each stretch ending on a cliffhanger" },
            styling: { zh: "玻璃罩头盔、银色连体服与射线枪，道具带手工模型感", en: "bubble helmets, silver jumpsuits and ray guns, props with handmade model feel" },
            gear: { zh: "特艺彩色胶片与手绘背景幕布质感", en: "Technicolor film with painted backdrop texture" },
        },
        suggestions: { aspectRatio: "1.85:1" },
        preview: { frame: "diagonal", rhythm: "steady", gearBadge: "特艺彩色" },
    },
    {
        id: "wuxia",
        name: { zh: "武侠江湖 · 竹林剑影", en: "Wuxia · Bamboo and Blades" },
        tagline: { zh: "衣袂与竹叶一起飞，江湖在云雾里", en: "Robes and bamboo leaves flying together, jianghu in the mist" },
        palette: ["#2e4a3a", "#7a9e7e", "#e8e2d0", "#3a3a3a", "#a63d2f"],
        dimensions: {
            style: { zh: "写意武侠，招式即抒情", en: "expressive wuxia where moves are lyricism" },
            palette: { zh: "竹青与宣纸白为主，朱红只给一处衣角或剑穗", en: "bamboo green and paper white, vermilion reserved for one sleeve or sword tassel" },
            composition: { zh: "斜线与留白构图，人物在竹林纵深里成剪影", en: "diagonal lines and empty space, figures as silhouettes in bamboo depth" },
            camera: { zh: "长焦压缩竹林，轻功段落镜头随人飘移", en: "telephoto-compressed bamboo, camera drifting with the lightness kung fu" },
            lighting: { zh: "云雾漫射光，逆光勾出衣袂轮廓", en: "mist-diffused light, backlight tracing robe outlines" },
            rhythm: { zh: "静与动极端对比：对峙久静，出手如电", en: "extreme stillness against motion: long standoffs, lightning strikes" },
            styling: { zh: "宽袖长衫、斗笠与长剑，布料随风成造型主体", en: "wide-sleeved robes, bamboo hats and long swords, cloth in wind as the styling subject" },
            gear: { zh: "长焦镜头与慢动作升格，竹叶轨迹清晰", en: "telephoto lens with slow-motion overcranking, bamboo-leaf trajectories crisp" },
        },
        suggestions: { aspectRatio: "2.39:1" },
        preview: { frame: "diagonal", rhythm: "montage", gearBadge: "长焦压缩" },
    },
    {
        id: "ecommerce-clean",
        name: { zh: "电商清爽 · 棚拍主图", en: "E-commerce Clean · Studio Hero" },
        tagline: { zh: "白底柔光与产品特写，卖点一眼看清", en: "White backdrop and soft light, selling points at a glance" },
        palette: ["#ffffff", "#f2f2f0", "#d9d9d6", "#2b2b2b", "#ff6b35"],
        dimensions: {
            style: { zh: "清爽可信的电商棚拍", en: "clean trustworthy e-commerce studio photography" },
            palette: { zh: "白与浅灰打底，产品色成为唯一视觉重心", en: "white and light grey ground, product colour as the only visual weight" },
            composition: { zh: "产品居中占画面六成，留白给文案与角标", en: "product centred filling sixty percent, negative space left for copy and badges" },
            camera: { zh: "固定机位微距特写，缓慢环绕展示细节", en: "locked macro close-ups, slow orbit showing details" },
            lighting: { zh: "柔光箱均匀布光，无死黑阴影，材质纹理清晰", en: "even softbox lighting, no crushed shadows, material texture crisp" },
            rhythm: { zh: "静态主图节奏，靠角度切换展示卖点", en: "static hero-image rhythm, angles changing to show selling points" },
            styling: { zh: "产品本体与极简道具，背景不抢戏", en: "the product itself with minimal props, background never stealing focus" },
            gear: { zh: "高分辨率棚拍，边缘锐利，色彩还原准确", en: "high-resolution studio capture, sharp edges, accurate colour" },
        },
        suggestions: { aspectRatio: "1:1" },
        preview: { frame: "center", rhythm: "still", gearBadge: "棚拍柔光箱" },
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
