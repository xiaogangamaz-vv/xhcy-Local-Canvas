import { localForageStorage } from "@/lib/localforage-storage";

/**
 * 特效镜头预设库（16 种）+ 运镜预设库（19 种）+ 我的运镜/收藏（ComfyReel 第二批泳道C）。
 *
 * 预设只是提示词片段（真实镜头语言，中英各一份），点选插入/追加到视频提示词，
 * 不自动生成、不带任何模型专有参数——效果以所选视频模型对镜头语言的理解为准。
 * 显示名与提示词片段按 director-presets.ts 的 { zh, en } 数据口径存本模块，
 * UI 外壳文案走 i18n（canvas.videoPresets.*）。
 * 我的运镜/收藏是业务数据，走 localforage（localForageStorage，与主体库同口径），不用 localStorage。
 */

export type VideoPresetKind = "effect" | "camera";
export type VideoPresetText = { zh: string; en: string };

export type VideoCameraPreset = {
    id: string;
    kind: VideoPresetKind;
    name: VideoPresetText;
    /** 一句话说明这个镜头长什么样（弹窗列表副标题）。 */
    tagline: VideoPresetText;
    /** 插入提示词的片段。 */
    prompt: VideoPresetText;
};

export type CustomVideoPreset = {
    id: string;
    name: string;
    prompt: string;
    createdAt: number;
};

export type VideoPresetLibraryState = {
    custom: CustomVideoPreset[];
    /** 收藏的预设 id（内置或自建均可）。 */
    favorites: string[];
};

export const VIDEO_PRESET_LIBRARY_STORAGE_KEY = "canvas-video-camera-presets-v1";

const effect = (id: string, name: VideoPresetText, tagline: VideoPresetText, prompt: VideoPresetText): VideoCameraPreset => ({ id, kind: "effect", name, tagline, prompt });
const camera = (id: string, name: VideoPresetText, tagline: VideoPresetText, prompt: VideoPresetText): VideoCameraPreset => ({ id, kind: "camera", name, tagline, prompt });

export const VIDEO_EFFECT_PRESETS: readonly VideoCameraPreset[] = [
    effect("orbit-360", { zh: "360 环绕", en: "360° Orbit" }, { zh: "镜头绕主体整整一圈", en: "Camera circles the subject a full turn" }, { zh: "镜头以主体为圆心匀速环绕 360 度，主体始终居中，背景随环绕流动，环绕一周后回到起始角度", en: "the camera orbits a full 360 degrees around the subject at a steady speed, subject locked in the centre while the background flows past, ending back at the starting angle" }),
    effect("bullet-time", { zh: "子弹时间", en: "Bullet Time" }, { zh: "动作近乎冻结，镜头快速绕行", en: "Action nearly frozen while the camera sweeps around" }, { zh: "子弹时间：主体动作近乎冻结在半空，细节凝固，镜头却快速绕主体横移扫过，背景视差强烈，随后时间恢复正常流速", en: "bullet time: the subject's motion is frozen mid-air with every detail suspended while the camera sweeps quickly around it with strong background parallax, then time snaps back to normal speed" }),
    effect("whip-transition", { zh: "甩镜转场", en: "Whip-Pan Transition" }, { zh: "快速甩镜模糊切到下一场景", en: "A fast whip pan blurs into the next scene" }, { zh: "镜头猛地横向甩动，画面拉成横向运动模糊，在模糊峰值无缝切入下一个场景，甩动方向与入场方向一致", en: "the camera whips sideways so the frame streaks into horizontal motion blur, cutting seamlessly into the next scene at the peak of the blur, exit and entry directions matched" }),
    effect("speed-ramp", { zh: "变速升格", en: "Speed Ramp" }, { zh: "常速与慢动作之间平滑变速", en: "Smooth ramps between real time and slow motion" }, { zh: "变速升格：动作先以常速推进，在关键瞬间平滑降入慢动作放大细节，随后加速回到常速，变速曲线流畅无跳帧", en: "speed ramping: the action plays at normal speed, eases smoothly into slow motion at the key moment to magnify the detail, then accelerates back to real time with no jump cuts" }),
    effect("extreme-slow-motion", { zh: "极慢动作", en: "Extreme Slow Motion" }, { zh: "高速摄影般的凝固细节", en: "High-speed-camera frozen detail" }, { zh: "极慢动作高速摄影：水花、发丝与衣料的运动被大幅放慢，每一帧都清晰锐利，时间像被拉长凝固", en: "extreme slow motion as if shot on a high-speed camera: splashes, hair and fabric drift in greatly stretched time, every frame tack sharp" }),
    effect("time-lapse", { zh: "延时摄影", en: "Time-Lapse" }, { zh: "云卷云舒、光影快速流转", en: "Clouds and light racing past" }, { zh: "延时摄影：固定机位下云层快速流动、日影迅速移动、人流拉成光轨，数小时的时间被压缩进几秒", en: "time-lapse from a locked-off camera: clouds race overhead, shadows sweep across the ground and crowds streak into light trails, hours compressed into seconds" }),
    effect("match-cut", { zh: "匹配转场", en: "Match Cut" }, { zh: "形状/动作对位切到另一场景", en: "Shape or motion matches into another scene" }, { zh: "匹配转场：前一镜头主体的形状与位置与下一镜头主体精确对位，硬切瞬间轮廓重合，场景悄然更换而构图不变", en: "match cut: the subject's shape and screen position line up exactly with the subject in the next shot, so the hard cut swaps the scene while the composition stays identical" }),
    effect("crash-zoom", { zh: "急推特写", en: "Crash Zoom" }, { zh: "瞬间推到面部/细节特写", en: "Instant punch-in to a close-up" }, { zh: "急推特写：镜头在瞬间从中景猛推到主体面部特写，带轻微过冲与呼吸感，强调情绪转折点", en: "crash zoom: the lens punches in instantly from a medium shot to a facial close-up with a slight overshoot, landing on the emotional turning point" }),
    effect("spin-transition", { zh: "旋转转场", en: "Spin Transition" }, { zh: "画面旋转模糊后落入新场景", en: "The frame spins into the next scene" }, { zh: "镜头绕光轴快速旋转，画面旋成放射状模糊，在旋转中过渡到下一个场景并稳稳停住，水平线重新找平", en: "the camera rolls rapidly around its optical axis, the frame spinning into radial blur and resolving into the next scene before settling level again" }),
    effect("through-object", { zh: "穿越转场", en: "Through-Object Transition" }, { zh: "镜头穿过物体进入另一空间", en: "Camera passes through an object into a new space" }, { zh: "镜头持续向前推进并穿过前景物体（门洞/镜面/遮挡物），穿过瞬间进入另一个空间，运动方向与速度保持连贯", en: "the camera pushes forward continuously and passes through a foreground object such as a doorway or mirror, emerging into a different space with direction and speed unbroken" }),
    effect("morph-transition", { zh: "形变转场", en: "Morph Transition" }, { zh: "主体平滑形变成另一形态", en: "The subject morphs into another form" }, { zh: "形变转场：主体在原地平滑地融化重组为另一种形态或另一个主体，轮廓与材质连续过渡，背景保持稳定", en: "morph transition: the subject melts and reshapes in place into another form or subject, contours and materials flowing continuously while the background holds steady" }),
    effect("light-leak", { zh: "漏光胶片", en: "Light-Leak Film" }, { zh: "胶片漏光与颗粒的复古感", en: "Vintage film leaks and grain" }, { zh: "胶片漏光质感：画面边缘泛起暖橙色漏光，带细腻胶片颗粒与轻微闪烁，像老式胶片机拍下的家庭影像", en: "light-leak film look: warm orange leaks bloom from the frame edges with fine film grain and a gentle flicker, like home movies shot on an old film camera" }),
    effect("glitch", { zh: "故障风", en: "Glitch" }, { zh: "数字信号错位与色散", en: "Digital signal breakup and RGB split" }, { zh: "数字故障风：画面短暂出现像素错位、RGB 色散分离与扫描线撕裂，随后恢复正常，像信号被干扰了一瞬", en: "digital glitch: the image briefly breaks into pixel displacement, RGB channel splitting and scanline tearing before recovering, as if the signal was disturbed for an instant" }),
    effect("double-exposure", { zh: "双重曝光", en: "Double Exposure" }, { zh: "两层画面叠印融合", en: "Two images layered into one" }, { zh: "双重曝光：主体轮廓内叠印着另一层画面（风景/城市/星空），两层影像半透明融合，轮廓边缘柔和过渡", en: "double exposure: a second image such as a landscape, city or starfield is layered inside the subject's silhouette, the two exposures blending translucently with soft edges" }),
    effect("tilt-shift", { zh: "移轴微缩", en: "Tilt-Shift Miniature" }, { zh: "真实场景像微缩模型", en: "The real world looks like a miniature model" }, { zh: "移轴微缩效果：画面上下大面积虚化、只有一条窄带清晰，饱和度略高，真实场景看起来像精致的微缩模型", en: "tilt-shift miniature effect: only a narrow band stays sharp while the top and bottom fall into blur, colours slightly saturated, so the real scene looks like a detailed scale model" }),
    effect("seamless-loop", { zh: "无缝循环", en: "Seamless Loop" }, { zh: "首尾相接可无限循环", en: "First and last frames join into a loop" }, { zh: "无缝循环：动作与镜头运动设计成首尾完全衔接，最后一帧与第一帧一致，可无限循环播放而看不出接缝", en: "seamless loop: the action and camera movement are choreographed so the last frame matches the first exactly, looping forever with no visible seam" }),
];

export const VIDEO_CAMERA_PRESETS: readonly VideoCameraPreset[] = [
    camera("push-in", { zh: "推近", en: "Push In" }, { zh: "镜头缓慢向前靠近主体", en: "Slow move toward the subject" }, { zh: "镜头缓慢而平稳地向主体推近，景别由中景收紧到近景，主体细节逐渐放大", en: "the camera pushes in slowly and steadily toward the subject, tightening from a medium shot to a close shot as detail grows" }),
    camera("pull-out", { zh: "拉远", en: "Pull Out" }, { zh: "镜头后退揭示环境", en: "Retreat to reveal the environment" }, { zh: "镜头平稳向后拉远，主体在画面中逐渐变小，周围环境与空间关系被完整揭示", en: "the camera pulls back smoothly, the subject shrinking in frame as the surrounding environment and spatial context are revealed" }),
    camera("pan", { zh: "横摇", en: "Pan" }, { zh: "机位不动，镜头水平扫过", en: "Fixed position, lens sweeps horizontally" }, { zh: "机位固定，镜头水平匀速横摇扫过场景，画面如展开一幅长卷", en: "from a fixed position the camera pans horizontally at an even speed, unrolling the scene like a scroll" }),
    camera("tilt", { zh: "纵摇", en: "Tilt" }, { zh: "镜头上下摇动看全高低", en: "Lens tilts up or down the subject" }, { zh: "机位固定，镜头自下而上纵摇，沿主体高度缓缓扫过，强调其体量与气势", en: "from a fixed position the camera tilts slowly upward along the subject's height, emphasising its scale and presence" }),
    camera("tracking", { zh: "跟拍", en: "Tracking Shot" }, { zh: "与主体同速并行移动", en: "Moves alongside the subject" }, { zh: "镜头与主体保持固定距离同速跟拍，主体在画面中位置稳定，背景向后流动", en: "the camera tracks alongside the subject at matching speed and fixed distance, the subject steady in frame while the background streams past" }),
    camera("dolly-zoom", { zh: "希区柯克变焦", en: "Dolly Zoom" }, { zh: "主体不变、背景被拉伸压缩", en: "Subject holds size while background warps" }, { zh: "希区柯克变焦：镜头向前推进的同时反向变焦，主体大小保持不变，背景却被明显拉伸或压缩，空间感扭曲", en: "dolly zoom: the camera dollies forward while zooming out, keeping the subject the same size as the background stretches and warps around it" }),
    camera("crane", { zh: "升降镜头", en: "Crane Shot" }, { zh: "镜头升起或降下改变视角高度", en: "Camera rises or descends" }, { zh: "升降镜头：镜头从低处平稳升起，视角由平视转为俯瞰，场景全貌逐渐展开", en: "crane shot: the camera rises smoothly from low to high, the viewpoint shifting from eye level to an overhead reveal of the whole scene" }),
    camera("orbit-half", { zh: "半环绕", en: "Half Orbit" }, { zh: "绕主体半圈换到另一侧", en: "Arcs halfway around the subject" }, { zh: "镜头绕主体匀速环绕半圈，从正面转到侧面再到背面，主体始终居中", en: "the camera arcs halfway around the subject at a steady speed, travelling from front to side to back with the subject centred throughout" }),
    camera("handheld", { zh: "手持纪实", en: "Handheld" }, { zh: "轻微晃动的临场感", en: "Slight shake, documentary presence" }, { zh: "手持摄影：画面带自然轻微的晃动与呼吸感，像纪录片现场跟拍，临场感强", en: "handheld camera with a natural slight shake and breathing movement, like documentary coverage shot on the spot" }),
    camera("locked-off", { zh: "固定机位", en: "Locked-Off" }, { zh: "镜头完全静止，主体在画内运动", en: "Camera still, action moves within frame" }, { zh: "固定机位：镜头完全静止不动，构图稳定，全部运动来自画面内的主体与环境", en: "locked-off camera: the frame is completely still with a stable composition, all movement coming from the subject and environment within it" }),
    camera("aerial-rise", { zh: "航拍拉升", en: "Aerial Rise" }, { zh: "无人机式升高并后退", en: "Drone-like rise and retreat" }, { zh: "航拍镜头：镜头如无人机般升高并向后退去，地面景物迅速缩小，大地格局完整展开", en: "aerial shot: the camera rises and retreats like a drone, the ground shrinking away as the full layout of the landscape opens up" }),
    camera("low-angle-tracking", { zh: "低角度跟拍", en: "Low-Angle Tracking" }, { zh: "贴地仰拍跟随脚步", en: "Ground-level follow, looking up" }, { zh: "低角度跟拍：镜头贴近地面仰拍并跟随主体移动，主体显得高大有压迫感，前景地面快速掠过", en: "low-angle tracking: the camera hugs the ground looking up as it follows the subject, making it loom large while the foreground rushes past" }),
    camera("over-shoulder", { zh: "过肩跟随", en: "Over-the-Shoulder Follow" }, { zh: "从肩后跟随进入场景", en: "Follows over the shoulder into the scene" }, { zh: "过肩跟随：镜头位于主体肩后略上方，跟随其走入场景，肩部与后脑在前景虚化，视线被带向前方", en: "over-the-shoulder follow: the camera rides just behind and above the subject's shoulder as they walk into the scene, shoulder and head soft in the foreground, guiding the eye forward" }),
    camera("whip-pan", { zh: "甩镜", en: "Whip Pan" }, { zh: "极快横摇带运动模糊", en: "Very fast pan with motion blur" }, { zh: "甩镜：镜头极快地横向甩动，画面拉出强烈的横向运动模糊后稳稳停在新的主体上", en: "whip pan: the camera swings sideways extremely fast, streaking the frame with horizontal motion blur before landing firmly on the new subject" }),
    camera("slow-zoom", { zh: "缓慢变焦", en: "Slow Zoom" }, { zh: "机位不动，焦距缓缓收紧", en: "Fixed position, focal length tightens" }, { zh: "缓慢变焦：机位完全不动，焦距缓缓拉长，画面像被无形的手收紧，背景压缩感逐渐增强", en: "slow zoom from a fixed position: the focal length lengthens gradually, the frame tightening as background compression grows" }),
    camera("arc-shot", { zh: "弧线绕拍", en: "Arc Shot" }, { zh: "小角度弧线移动制造视差", en: "Small arc for parallax" }, { zh: "弧线绕拍：镜头沿小角度弧线缓缓移动，前景与背景产生明显视差，画面富有立体纵深", en: "arc shot: the camera drifts along a shallow arc, foreground and background sliding against each other with clear parallax and depth" }),
    camera("slider", { zh: "横移滑轨", en: "Slider Move" }, { zh: "平行横移，前景掠过画框", en: "Parallel slide past foreground" }, { zh: "横移滑轨：镜头沿与主体平行的方向匀速横移，前景遮挡物依次掠过画框，主体保持居中", en: "slider move: the camera slides sideways parallel to the subject at an even speed, foreground obstructions sweeping across the frame while the subject stays centred" }),
    camera("dutch-roll", { zh: "荷兰角", en: "Dutch Angle" }, { zh: "画面倾斜制造不安感", en: "Tilted horizon for unease" }, { zh: "荷兰角：画面水平线明显倾斜并缓缓转动，构图失衡，营造紧张不安的氛围", en: "dutch angle: the horizon is visibly tilted and slowly rolls, the unbalanced composition creating tension and unease" }),
    camera("fpv-dive", { zh: "FPV 穿越", en: "FPV Dive" }, { zh: "第一人称高速俯冲穿越", en: "First-person high-speed dive" }, { zh: "FPV 穿越镜头：第一人称视角高速俯冲并穿过狭窄空间，带倾斜转弯与强烈的速度感和临场感", en: "FPV shot: a first-person high-speed dive threading through narrow spaces with banked turns, intense speed and immersion" }),
];

export const VIDEO_PRESETS: readonly VideoCameraPreset[] = [...VIDEO_EFFECT_PRESETS, ...VIDEO_CAMERA_PRESETS];

export function videoPresetPrompt(preset: VideoCameraPreset, language: string): string {
    return language.toLowerCase().startsWith("zh") ? preset.prompt.zh : preset.prompt.en;
}

export function videoPresetName(preset: VideoCameraPreset, language: string): string {
    return language.toLowerCase().startsWith("zh") ? preset.name.zh : preset.name.en;
}

export function videoPresetTagline(preset: VideoCameraPreset, language: string): string {
    return language.toLowerCase().startsWith("zh") ? preset.tagline.zh : preset.tagline.en;
}

/**
 * 把预设片段插入提示词：append 追加到末尾（中文用「，」衔接、英文用 ", "，已有标点不重复加），
 * replace 整体替换。片段已在提示词中时不重复插入（inserted=false，调用方据此提示已存在）。
 */
export function insertVideoPresetPrompt(current: string, fragment: string, mode: "append" | "replace", language: string): { prompt: string; inserted: boolean } {
    const text = fragment.trim();
    if (!text) return { prompt: current, inserted: false };
    if (mode === "replace") return { prompt: text, inserted: current.trim() !== text };
    const base = current.trim();
    if (!base) return { prompt: text, inserted: true };
    if (base.includes(text)) return { prompt: current, inserted: false };
    const zh = language.toLowerCase().startsWith("zh");
    const separator = /[，。；,.!?！？;：:、]$/.test(base) ? (zh ? "" : " ") : zh ? "，" : ", ";
    return { prompt: `${base}${separator}${text}`, inserted: true };
}

/** 消毒读回的库状态：丢弃结构坏的条目、去重收藏、截断过长文本，不静默修出假数据。 */
export function sanitizeVideoPresetLibrary(value: unknown): VideoPresetLibraryState {
    if (!value || typeof value !== "object") return { custom: [], favorites: [] };
    const data = value as Partial<VideoPresetLibraryState>;
    const custom: CustomVideoPreset[] = [];
    const seenIds = new Set<string>();
    if (Array.isArray(data.custom)) {
        for (const item of data.custom) {
            if (!item || typeof item !== "object") continue;
            const record = item as Partial<CustomVideoPreset>;
            const id = typeof record.id === "string" ? record.id.trim() : "";
            const name = typeof record.name === "string" ? record.name.trim().slice(0, 60) : "";
            const prompt = typeof record.prompt === "string" ? record.prompt.trim().slice(0, 2000) : "";
            if (!id || !name || !prompt || seenIds.has(id)) continue;
            seenIds.add(id);
            custom.push({ id, name, prompt, createdAt: typeof record.createdAt === "number" && Number.isFinite(record.createdAt) ? record.createdAt : 0 });
        }
    }
    const favorites: string[] = [];
    if (Array.isArray(data.favorites)) {
        for (const item of data.favorites) {
            if (typeof item !== "string") continue;
            const id = item.trim();
            if (id && !favorites.includes(id)) favorites.push(id);
        }
    }
    return { custom, favorites };
}

export function toggleVideoPresetFavorite(state: VideoPresetLibraryState, id: string): VideoPresetLibraryState {
    return state.favorites.includes(id) ? { ...state, favorites: state.favorites.filter((item) => item !== id) } : { ...state, favorites: [...state.favorites, id] };
}

export function addCustomVideoPreset(state: VideoPresetLibraryState, preset: CustomVideoPreset): VideoPresetLibraryState {
    const name = preset.name.trim().slice(0, 60);
    const prompt = preset.prompt.trim().slice(0, 2000);
    if (!preset.id || !name || !prompt) return state;
    return { ...state, custom: [{ ...preset, name, prompt }, ...state.custom.filter((item) => item.id !== preset.id)] };
}

export function removeCustomVideoPreset(state: VideoPresetLibraryState, id: string): VideoPresetLibraryState {
    return { custom: state.custom.filter((item) => item.id !== id), favorites: state.favorites.filter((item) => item !== id) };
}

type PresetStorage = {
    getItem: (key: string) => string | null | Promise<string | null>;
    setItem: (key: string, value: string) => unknown;
};

/** 读我的运镜/收藏；存储损坏时返回空库（不抛错堵住弹窗），写入失败向上抛由调用方显形。 */
export async function loadVideoPresetLibrary(storage: PresetStorage = localForageStorage): Promise<VideoPresetLibraryState> {
    try {
        const raw = await storage.getItem(VIDEO_PRESET_LIBRARY_STORAGE_KEY);
        return sanitizeVideoPresetLibrary(raw ? (JSON.parse(raw) as unknown) : null);
    } catch {
        return { custom: [], favorites: [] };
    }
}

export async function saveVideoPresetLibrary(state: VideoPresetLibraryState, storage: PresetStorage = localForageStorage): Promise<void> {
    await storage.setItem(VIDEO_PRESET_LIBRARY_STORAGE_KEY, JSON.stringify(sanitizeVideoPresetLibrary(state)));
}
