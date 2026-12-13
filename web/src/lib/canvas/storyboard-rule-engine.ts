/**
 * 规则预分镜引擎（纯函数、确定性、无 LLM）：把剧本文本按规则切场、解析台词、
 * 套用机位覆盖模式，直接产出一份分镜草稿 + 质检问题清单。
 *
 * 语义借鉴 Toonflow trumanMap 的 shotCoverage（纯规则预演），按本项目口径重写：
 * - 台词时长公式与其一致：0.8 + 字数 × 0.25（约每秒 4 字，含标点、不含空白）；
 * - 对话覆盖与其一致：双人全景建立 + 过肩正反打、全部机位在轴线同一侧（不越轴）；
 * - 景别只用后处理层的规范词表（storyboard-postprocess 的 STORYBOARD_SHOT_SIZES）；
 * - 与其差异：说话人上限、氛围推断、质检清单是我们自己的口径（见下）。
 *
 * 解析规则：
 * - 分场：命中任一场景标题正则（SCENE_HEADING_PATTERNS，见下）开新场；标题前的
 * 内容自成一场；全文识别不到任何标题时全文作一场。
 * - 台词行：「角色名：台词」或「角色名（提示）：台词」（中英文冒号皆可），角色名
 * 1–8 字、不含空白与标点，或间隔号连接的多段名（如「迪丽热巴·迪力木拉提」，
 * 每段 1–8 字、至多 4 段，#12a）；旁白/画外音/字幕/解说作叙述处理；整行括号行作叙述。
 * - 叙述行不单独成镜：首句台词前的叙述并入建立镜头的标题依据，其后的叙述
 * 追加到上一镜头的标题（截断），只作文案补充。
 * - 台词时长：rawDuration = 0.8 + 台词字数 × 0.25（原始估算，不取整）；
 * duration 在规则层钳制到 [1.5, 12]；无台词的建立/群像镜头 3 秒；反应镜头 1.2 秒
 * （反应镜头是固定短镜，不走台词钳制下限）。
 * - 覆盖模式（每场）：先一镜全景建立镜头；双人对话用中近景过肩镜逐句交替；
 * 单人用中景/近景交替；3–6 人先一镜全景群像、再逐句近景；台词以 ？！… 结尾时，
 * 其后插入一镜 1.2 秒近景反应镜头。同场全部镜头 cameraSide 钉死 "A"——
 * 规则草稿不越轴是构造保证，越轴质检只对外部来源的草稿有意义（validateRuleDraft）。
 * - 说话人上限：单场超过 6 位说话人报 speaker-overflow（error），该场只按
 * 出场顺序前 6 位生成，被舍弃者的台词不成镜，名字写进 issue。
 * - 每镜必须有描述（ComfyReel 小项 #11b）：批量清单质检（validateRuleDraft）逐镜查
 * title（画面描述），为空/缺失/纯空白报 missing-description（error，带镜号）——
 * 面板预览合并 issues 后 error 阻断写入。规则引擎自产镜头 title 由构造保证非空，
 * 这条主要拦外部来源（LLM 产出经适配）的批量清单；只有台词、没有画面描述同样算缺。
 * - 氛围推断（场级，赋给该场全部镜头）：在场景标题与叙述文本里找时间/天气词
 * （夜/晚→night+夜戏，清晨/凌晨→dawn，黄昏/傍晚/日落→dusk+dusk，正午/中午→noon，
 * 雨→drizzle 且夜雨→rainyNight，雾→fog，雪→snow，阴→overcast+阴天），
 * 写法见 inferSceneAtmosphere；什么都没命中则不设（undefined）。
 *
 * 时长口径差（重要）：规则层的 duration 是台词节奏估算（1.5–12 秒，可带小数），
 * 分镜镜像的 duration 是出片口径（后处理层钳制 5–15 的整数秒）。toStoryboardShots
 * 做映射时按后处理层口径重新钳制取整——3 秒建立镜、1.2 秒反应镜进镜像后都会变成 5 秒，
 * 这是两个口径的既定差异，不是数据丢失：节奏估算仍留在 RuleDraftShot.rawDuration 里。
 */

import type { AtmosphereSelection } from "./atmosphere";
import type { StoryboardShotMirror } from "./storyboard-mirror";
import { clampStoryboardShotDurationSeconds } from "./storyboard-postprocess";

export type RuleDraftShot = {
    /** 全局镜号（跨场连续，从 1 起）。 */
    no: number;
    title: string;
    /** 景别：必是规范词表（STORYBOARD_SHOT_SIZES）内的值。 */
    shotSize: string;
    /** 规则层时长（秒，可带小数）：台词镜为钳制 [1.5, 12] 后的估算，建立/群像 3，反应 1.2。 */
    duration: number;
    /** 钳制前的原始估算（秒）：台词镜为 0.8 + 字数 × 0.25，其余与 duration 同值。 */
    rawDuration: number;
    speaker?: string;
    dialogue?: string;
    /** 规则草稿恒为 "A"（同场同侧、不越轴是构造保证）。 */
    cameraSide: "A";
    /** 所属场序（从 0 起）。 */
    sceneIndex: number;
    atmosphere?: AtmosphereSelection;
};

export type RuleIssueCode = "speaker-overflow" | "line-overrun" | "axis-crossing" | "empty-scene" | "no-dialogue" | "missing-description";

export type RuleIssue = {
    level: "error" | "warning";
    code: RuleIssueCode;
    message: string;
    sceneIndex?: number;
    shotNo?: number;
};

export type RuleDraft = {
    shots: RuleDraftShot[];
    issues: RuleIssue[];
    sceneCount: number;
    /** 全剧本说话人（按出场顺序去重，含被单场上限舍弃者）。 */
    speakers: string[];
};

/** 单场说话人上限（与 Toonflow extractSpeakers 的 6 人上限同口径）。 */
export const RULE_MAX_SPEAKERS_PER_SCENE = 6;
/** 台词时长钳制（规则层口径，区别于镜像的 5–15）。 */
export const RULE_LINE_DURATION_MIN_SECONDS = 1.5;
export const RULE_LINE_DURATION_MAX_SECONDS = 12;
/** 单句台词字数上限：超过即 line-overrun（46 字 × 0.25 + 0.8 = 12.3，恰好越过时长上限）。 */
export const RULE_LINE_MAX_CHARS = 46;
/** 建立/群像镜头时长（秒）。 */
const ESTABLISHING_DURATION_SECONDS = 3;
/** 反应镜头时长（秒，固定短镜）。 */
const REACTION_DURATION_SECONDS = 1.2;

/**
 * 场景标题正则集合（分场与标题识别共用同一份，测试锁定）：
 * 1. 「第X场 / 第X幕」：第 + 汉字数字或阿拉伯数字（1–4 位）+ 场|幕；
 * 2. 「场景：…」或「场景 …」行首；
 * 3. INT. / EXT. / 内景 / 外景 行首（英文不分大小写）；
 * 4. 「X、地点」式场次行：1–3 位序号 + 、或. 或 ． + 内容；
 * 5. 「地点 + 时间词」短行：无标点短语（≤10 字）+ 分隔符 + 日/夜/晨/昏/黄昏/清晨/傍晚/深夜，
 * 可带尾随 内/外；或「地点 + 日/夜 + 内/外」无分隔的紧凑写法（如「码头夜外」）。
 * 另加全局护栏：标题行总长 ≤ 30 字才认，避免长叙述句误命中。
 */
const SCENE_HEADING_PATTERNS: readonly RegExp[] = [
    /^第[一二三四五六七八九十百零\d]{1,4}[场幕]/,
    /^场景\s*[：:]|^场景\s/,
    /^(?:INT\.|EXT\.|内景|外景)/i,
    /^\d{1,3}\s*[、.．]\s*\S/,
    /^[^：:，。！？；,.!?;\s]{1,10}[\s·\-—]+(?:日|夜|晨|昏|黄昏|清晨|傍晚|深夜)(?:[\s·\-—]*(?:内|外))?$/,
    /^[^：:，。！？；,.!?;\s]{1,10}(?:日|夜)(?:内|外)$/,
];

function isSceneHeading(line: string): boolean {
    if (line.length > 30) return false;
    return SCENE_HEADING_PATTERNS.some((pattern) => pattern.test(line));
}

/**
 * 台词行正则：「角色名：台词」/「角色名（提示）：台词」。
 * 角色名每段 1–8 字，字符类排除空白、冒号、括号与句读标点——首字必非标点；
 * 间隔号（· • ・ ‧）连接的多段名至多 4 段（#12a：音译全名如
 * 「亚历山大·尼古拉耶维奇」总长超 8 字也须识别，间隔号不许首尾/连写）；
 * 括号提示（中英文括号）不计入角色名。
 */
const SPEAKER_SEGMENT = "[^\\s：:（(）)、，。！？；,.!?;「」《》/\\\\|·•・‧]{1,8}";
const DIALOGUE_LINE_RE = new RegExp(`^(${SPEAKER_SEGMENT}(?:[·•・‧]${SPEAKER_SEGMENT}){0,3})(?:[（(][^）)]*[）)])?\\s*[：:]\\s*(\\S[\\s\\S]*)$`);

/**
 * 解析一行台词：「角色名：台词」→ { speaker, text }，不命中返回 null。
 * 分镜规则引擎与配音按行分段共用这一份（双份解析不许漂移）；旁白类标签是否
 * 按叙述处理由调用方决定（见 NARRATOR_LABELS 的使用处）。
 */
export function parseDialogueLine(line: string): { speaker: string; text: string } | null {
    const match = line.trim().match(DIALOGUE_LINE_RE);
    return match ? { speaker: match[1], text: match[2].trim() } : null;
}

/** 这些名义上的「角色」实际不在画面里说话，按叙述处理（借 Toonflow 的 narrator 口径）。 */
const NARRATOR_LABELS: ReadonlySet<string> = new Set(["旁白", "画外音", "字幕", "解说"]);

/** 整行被括号包住的是动作/氛围说明，按叙述处理。 */
const BRACKET_LINE_RE = /^[（(\]]$/;

/** 台词字数：去掉全部空白后按字符（码点）计，标点计入（与 Toonflow estimateLineSeconds 同口径）。 */
function countDialogueChars(text: string): number {
    return [...text.replace(/\s/g, "")].length;
}

function estimateLineSeconds(text: string): number {
    return 0.8 + countDialogueChars(text) * 0.25;
}

function clampLineSeconds(raw: number): number {
    return Math.min(RULE_LINE_DURATION_MAX_SECONDS, Math.max(RULE_LINE_DURATION_MIN_SECONDS, raw));
}

/** 台词以这些标点结尾时，其后插入反应镜头。 */
function endsWithReactionCue(text: string): boolean {
    const trimmed = text.trim();
    return /[？！…]$/.test(trimmed) || /[?!]$/.test(trimmed) || trimmed.endsWith("...");
}

function truncate(text: string, max: number): string {
    const chars = [...text];
    return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}

type SceneItem = { kind: "dialogue"; speaker: string; text: string } | { kind: "narration"; text: string };

type ParsedScene = {
    heading?: string;
    items: SceneItem[];
};

/** 把剧本切成场：标题行开新场（标题本身不算内容），标题前的内容自成一场。 */
function splitScriptScenes(script: string): ParsedScene[] {
    const scenes: ParsedScene[] = [];
    let current: ParsedScene | null = null;
    const ensure = (): ParsedScene => {
        if (!current) {
            current = { items: [] };
            scenes.push(current);
        }
        return current;
    };
    for (const rawLine of script.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (isSceneHeading(line)) {
            current = { heading: line, items: [] };
            scenes.push(current);
            continue;
        }
        const scene = ensure();
        if (BRACKET_LINE_RE.test(line)) {
            scene.items.push({ kind: "narration", text: line });
            continue;
        }
        const parsed = parseDialogueLine(line);
        if (parsed && !NARRATOR_LABELS.has(parsed.speaker)) {
            scene.items.push({ kind: "dialogue", speaker: parsed.speaker, text: parsed.text });
        } else if (parsed) {
            scene.items.push({ kind: "narration", text: `${parsed.speaker}：${parsed.text}` });
        } else {
            scene.items.push({ kind: "narration", text: line });
        }
    }
    return scenes.length ? scenes : [{ items: [] }];
}

/**
 * 场级氛围推断：在标题 + 叙述文本里找词（台词不参与，避免台词内容污染场景氛围）。
 * 判定顺序即优先级：先黄昏（「傍晚」含「晚」，须排在夜之前）、再夜、再晨、再正午；
 * 天气雪 > 雾 > 雨 > 阴；光照：夜+雨合成 rainyNight，其余跟随时间/天气。
 * id 均为 atmosphere.ts 词表的合法值；什么都没命中返回 undefined。
 */
function inferSceneAtmosphere(scene: ParsedScene): AtmosphereSelection | undefined {
    const text = [scene.heading ?? "", ...scene.items.filter((item) => item.kind === "narration").map((item) => item.text)].join("\n");
    if (!text) return undefined;
    const selection: AtmosphereSelection = {};
    if (/黄昏|傍晚|日落/.test(text)) {
        selection.timeId = "dusk";
        selection.lightingId = "dusk";
    } else if (/夜|晚/.test(text)) {
        selection.timeId = "night";
        selection.lightingId = "night";
    } else if (/清晨|凌晨|晨/.test(text)) {
        selection.timeId = "dawn";
    } else if (/正午|中午/.test(text)) {
        selection.timeId = "noon";
    }
    if (/雪/.test(text)) selection.weatherId = "snow";
    else if (/雾/.test(text)) selection.weatherId = "fog";
    else if (/雨/.test(text)) selection.weatherId = "drizzle";
    else if (/阴天|阴/.test(text)) {
        selection.weatherId = "overcast";
        if (!selection.lightingId) selection.lightingId = "overcast";
    }
    if (selection.timeId === "night" && selection.weatherId === "drizzle") selection.lightingId = "rainyNight";
    return Object.keys(selection).length ? selection : undefined;
}

/** 场景的短标签：优先标题（去掉场次前缀后截断），其次第一句叙述，最后用场序兜底。 */
function sceneLabel(scene: ParsedScene, sceneIndex: number): string {
    if (scene.heading) return truncate(scene.heading.replace(/^第[一二三四五六七八九十百零\d]{1,4}[场幕]\s*[：:、.．]?\s*/, "").replace(/^场景\s*[：:]\s*/, ""), 20) || `第${sceneIndex + 1}场`;
    const firstNarration = scene.items.find((item) => item.kind === "narration");
    if (firstNarration) return truncate(firstNarration.text, 20);
    return `第${sceneIndex + 1}场`;
}

/** 纯函数：剧本文本 → 分镜草稿 + 质检清单。同一输入恒得同一输出（无随机、无时间）。 */
export function buildStoryboardDraftFromScript(script: string): RuleDraft {
    const scenes = splitScriptScenes(typeof script === "string" ? script : "");
    const shots: RuleDraftShot[] = [];
    const issues: RuleIssue[] = [];
    const speakers: string[] = [];
    let nextNo = 1;

    scenes.forEach((scene, sceneIndex) => {
        const atmosphere = inferSceneAtmosphere(scene);
        const push = (shot: Omit<RuleDraftShot, "no" | "cameraSide" | "sceneIndex" | "atmosphere">) => {
            shots.push({ ...shot, no: nextNo++, cameraSide: "A", sceneIndex, atmosphere });
        };

        if (!scene.items.length) {
            issues.push({ level: "warning", code: "empty-scene", message: `第${sceneIndex + 1}场只有标题、没有内容，未产镜头`, sceneIndex });
            return;
        }

        const label = sceneLabel(scene, sceneIndex);
        const sceneSpeakers: string[] = [];
        for (const item of scene.items) {
            if (item.kind === "dialogue" && !sceneSpeakers.includes(item.speaker)) sceneSpeakers.push(item.speaker);
        }
        for (const name of sceneSpeakers) if (!speakers.includes(name)) speakers.push(name);
        const keptSpeakers = sceneSpeakers.slice(0, RULE_MAX_SPEAKERS_PER_SCENE);
        const droppedSpeakers = sceneSpeakers.slice(RULE_MAX_SPEAKERS_PER_SCENE);
        if (droppedSpeakers.length) {
            issues.push({
                level: "error",
                code: "speaker-overflow",
                message: `第${sceneIndex + 1}场说话人 ${sceneSpeakers.length} 位超过上限 ${RULE_MAX_SPEAKERS_PER_SCENE} 位，只按前 ${RULE_MAX_SPEAKERS_PER_SCENE} 位生成，被舍弃：${droppedSpeakers.join("、")}`,
                sceneIndex,
            });
        }
        const dialogueItems = scene.items.filter((item): item is Extract<SceneItem, { kind: "dialogue" }> => item.kind === "dialogue" && keptSpeakers.includes(item.speaker));
        if (!dialogueItems.length) {
            issues.push({ level: "warning", code: "no-dialogue", message: `第${sceneIndex + 1}场没有台词，只产建立镜头`, sceneIndex });
        }

        // 建立镜头：全景，标题取场景标签（无标题时标签已回退到首句叙述）。
        push({ title: `${label}·建立镜头`, shotSize: "全景", duration: ESTABLISHING_DURATION_SECONDS, rawDuration: ESTABLISHING_DURATION_SECONDS });
        // 3–6 人场：建立之后先一镜全景群像，再逐句近景。
        if (keptSpeakers.length >= 3 && dialogueItems.length) {
            push({ title: `${label}·群像`, shotSize: "全景", duration: ESTABLISHING_DURATION_SECONDS, rawDuration: ESTABLISHING_DURATION_SECONDS });
        }

        let lastShot: RuleDraftShot | undefined = shots[shots.length - 1];
        let dialogueShotIndex = 0;
        // 无标题场的第一句叙述被 sceneLabel 用作建立镜头的标题依据，这一句不重复并入；
        // 其余叙述一律追加到当前最后一镜（台词前是建立镜、台词后是上一台词镜）的标题。
        const labelNarrationConsumed = !scene.heading && scene.items[0]?.kind === "narration";
        scene.items.forEach((item, itemIndex) => {
            if (item.kind === "narration") {
                if (labelNarrationConsumed && itemIndex === 0) return;
                if (lastShot) lastShot.title = truncate(`${lastShot.title}；${item.text}`, 40);
                return;
            }
            if (!keptSpeakers.includes(item.speaker)) return;
            const rawDuration = estimateLineSeconds(item.text);
            const shotSize = keptSpeakers.length === 1 ? (dialogueShotIndex % 2 === 0 ? "中景" : "近景") : keptSpeakers.length === 2 ? "中近景" : "近景";
            push({
                title: `${item.speaker}：${truncate(item.text, 18)}`,
                shotSize,
                duration: clampLineSeconds(rawDuration),
                rawDuration,
                speaker: item.speaker,
                dialogue: item.text,
            });
            dialogueShotIndex += 1;
            lastShot = shots[shots.length - 1];
            if (endsWithReactionCue(item.text)) {
                const listener = keptSpeakers.length === 2 ? keptSpeakers.find((name) => name !== item.speaker) : undefined;
                push({
                    title: listener ? `${listener}的反应镜头` : "反应镜头",
                    shotSize: "近景",
                    duration: REACTION_DURATION_SECONDS,
                    rawDuration: REACTION_DURATION_SECONDS,
                    speaker: listener,
                });
                lastShot = shots[shots.length - 1];
            }
        });
    });

    // 草稿自检：并入 validateRuleDraft 的逐镜质检（台词超时）；speaker-overflow 已在
    // 生成时以更具体的消息报过（带被舍弃者名单），这里过滤掉同码重复项。
    for (const issue of validateRuleDraft(shots)) {
        if (issue.code !== "speaker-overflow") issues.push(issue);
    }
    return { shots, issues, sceneCount: scenes.length, speakers };
}

/**
 * 合并引擎草稿自带的 issues 与对成稿镜头重跑 validateRuleDraft 的结果（面板预览口径）：
 * 引擎的在前——speaker-overflow（带被舍弃者名单）、empty-scene、no-dialogue 只有引擎知道，
 * 成稿镜头只剩被保留的镜头，validate 从镜头反推不出这些问题；validate 的按
 * code+sceneIndex+shotNo+message 去重后追加（引擎草稿的 issues 本就并入了 validate 的
 * 逐镜质检，重复项不许出现两遍）。面板若只用 validate 的结果，speaker-overflow 这类
 * 阻断 error 永不出现、溢出说话人被静默舍弃（PT-042）。
 */
export function mergeRuleDraftIssues(draftIssues: readonly RuleIssue[], validationIssues: readonly RuleIssue[]): RuleIssue[] {
    const keyOf = (issue: RuleIssue) => `${issue.code}|${issue.sceneIndex ?? ""}|${issue.shotNo ?? ""}|${issue.message}`;
    const seen = new Set(draftIssues.map(keyOf));
    const merged = [...draftIssues];
    for (const issue of validationIssues) {
        if (seen.has(keyOf(issue))) continue;
        seen.add(keyOf(issue));
        merged.push(issue);
    }
    return merged;
}

/**
 * 质检入参（宽结构）：规则草稿天然满足，外部来源的草稿（LLM 产出经适配后）也可喂。
 * speaker 是契约字段之外的可选补充——没有它时 speaker-overflow 检查无从触发、不误报。
 * title 是画面描述（#11b）：类型上可选是为了让缺描述的清单也能进质检被点名，
 * 但质检口径上每镜必须有——为空/缺失/纯空白即 missing-description error。
 * no 是镜号（可选）：报 issue 时优先用它指出哪一镜，没给时按清单位置（从 1 起）。
 */
export type RuleDraftShotLike = {
    sceneIndex: number;
    no?: number;
    title?: string;
    cameraSide?: string;
    speaker?: string;
    dialogue?: string;
    rawDuration?: number;
    duration?: number;
};

/**
 * 对任意来源的草稿做质检（纯函数）：
 * - 每镜 title（画面描述）为空/缺失/纯空白 → missing-description（error，每镜一条，
 *   带 shotNo 指出哪一镜；只有台词没有画面描述同样算缺）；
 * - 同场出现不一致的 cameraSide → axis-crossing（error，每场一条）；
 * - 单镜 rawDuration > 12 秒，或台词字数 > 46 → line-overrun（warning，每镜一条）；
 * - 同场说话人 > 6 位 → speaker-overflow（error，每场一条；入参没带 speaker 时不触发）。
 */
export function validateRuleDraft(shots: readonly RuleDraftShotLike[]): RuleIssue[] {
    const issues: RuleIssue[] = [];
    const byScene = new Map<number, { shot: RuleDraftShotLike; index: number }[]>();
    (shots ?? []).forEach((shot, index) => {
        if (!shot || typeof shot.sceneIndex !== "number") return;
        const list = byScene.get(shot.sceneIndex) ?? [];
        list.push({ shot, index });
        byScene.set(shot.sceneIndex, list);
    });
    for (const sceneIndex of [...byScene.keys()].sort((a, b) => a - b)) {
        const entries = byScene.get(sceneIndex)!;
        const sceneShots = entries.map((entry) => entry.shot);
        const sides = [...new Set(sceneShots.map((shot) => shot.cameraSide).filter((side): side is string => typeof side === "string" && !!side))];
        if (sides.length > 1) {
            issues.push({
                level: "error",
                code: "axis-crossing",
                message: `第${sceneIndex + 1}场机位侧不一致（${sides.join(" / ")}），同场镜头越轴`,
                sceneIndex,
            });
        }
        const sceneSpeakers = [...new Set(sceneShots.map((shot) => shot.speaker).filter((name): name is string => typeof name === "string" && !!name))];
        if (sceneSpeakers.length > RULE_MAX_SPEAKERS_PER_SCENE) {
            issues.push({
                level: "error",
                code: "speaker-overflow",
                message: `第${sceneIndex + 1}场说话人 ${sceneSpeakers.length} 位超过上限 ${RULE_MAX_SPEAKERS_PER_SCENE} 位`,
                sceneIndex,
            });
        }
        for (const { shot, index } of entries) {
            if (typeof shot.title !== "string" || !shot.title.trim()) {
                const shotNo = typeof shot.no === "number" && Number.isFinite(shot.no) ? shot.no : index + 1;
                issues.push({
                    level: "error",
                    code: "missing-description",
                    message: `第${shotNo}镜缺少画面描述（title 为空），补齐该镜描述后再写入`,
                    sceneIndex,
                    shotNo,
                });
            }
            const chars = typeof shot.dialogue === "string" ? countDialogueChars(shot.dialogue) : 0;
            const overDuration = typeof shot.rawDuration === "number" && shot.rawDuration > RULE_LINE_DURATION_MAX_SECONDS;
            const overChars = chars > RULE_LINE_MAX_CHARS;
            if (overDuration || overChars) {
                issues.push({
                    level: "warning",
                    code: "line-overrun",
                    message: `第${sceneIndex + 1}场有一句台词过长（${overChars ? `${chars} 字` : ""}${overDuration && overChars ? "，" : ""}${overDuration ? `估算 ${shot.rawDuration!.toFixed(1)} 秒` : ""}），建议拆句或拆镜`,
                    sceneIndex,
                });
            }
        }
    }
    return issues;
}

/**
 * 规则草稿 → 分镜镜像镜头：no/title/shotSize 原样，duration 按镜像口径
 * （postprocess 的 clamp：四舍五入并钳制 5–15 的整数秒）重新归一——口径差见文件头；
 * speaker/dialogue/cameraSide/atmosphere 透传（镜像类型暂未声明这四个字段，
 * 以扩展对象携带，待镜像类型补字段后即为正式字段）；state 恒 "draft"；
 * id 不分配——稳定 id 由后处理层（postprocessStoryboardShots）负责。
 */
export function toStoryboardShots(draft: RuleDraft): StoryboardShotMirror[] {
    return (draft?.shots ?? []).map((shot) => {
        const mirror: StoryboardShotMirror & { speaker?: string; dialogue?: string; cameraSide?: string; atmosphere?: AtmosphereSelection } = {
            no: shot.no,
            title: shot.title,
            shotSize: shot.shotSize,
            duration: clampStoryboardShotDurationSeconds(shot.duration),
            state: "draft",
            cameraSide: shot.cameraSide,
            ...(shot.speaker ? { speaker: shot.speaker } : {}),
            ...(shot.dialogue ? { dialogue: shot.dialogue } : {}),
            ...(shot.atmosphere ? { atmosphere: shot.atmosphere } : {}),
        };
        return mirror;
    });
}
