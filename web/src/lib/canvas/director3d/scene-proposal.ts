import { applyDirectorSceneAction, summarizeDirectorScene, type DirectorSceneActionInput } from "./scene-agent";
import { DIRECTOR_PROPS } from "./props";
import { sanitizeDirectorScene, type DirectorSceneState } from "./scene";

/**
 * 对话搭建导演台场景（第五批泳道 D）：描述 → 场景操作提案的纯逻辑层。
 * 与 sequence-ai-edit 同纪律：本模块只产出「提案」，绝不直接落场景——提案逐项
 * 预览、用户确认后才由面板调用 applySceneProposals 落（确认位仅用户）。
 * LLM 调用不在这里发生：面板经注入的 callTextModel 回调走宿主既有文本渠道
 * （提示词优化同路 requestImageQuestion），本模块只管 prompt 构建与严格解析；
 * 畸形响应整单抛错显形（带原文片段），不落脏数据、不静默丢弃条目。
 */

/** 对话历史上限（条，user+assistant 合计）：面板组件内 state 保留，超限丢最旧并在 UI 披露。 */
export const SCENE_CHAT_HISTORY_LIMIT = 20;
/** 单次提案 action 上限：防模型一次吐出失控批量，超限整单拒绝。 */
export const SCENE_PROPOSAL_MAX_ACTIONS = 40;

export type SceneChatMessage = { role: "user" | "assistant"; text: string };

/** 一条可应用的场景提案：description 给用户预览，input 是结构化 action 原样。 */
export type SceneProposal = {
    id: string;
    /** 提案内序号（0 起），apply 时按序折叠。 */
    index: number;
    description: string;
    input: DirectorSceneActionInput;
};

export type SceneProposalResult = {
    /** 模型对整批提案的一句话说明（可空）。 */
    summary: string;
    proposals: SceneProposal[];
};

/** 场景现状文本（prompt 用）：物体/机位/分组逐行列明，id 是回填键，锁定物体点名。 */
export function buildSceneContextText(scene: DirectorSceneState): string {
    const summary = summarizeDirectorScene("", "", scene);
    const lines: string[] = [];
    lines.push(`物体（${summary.objectCount}）：`);
    for (const object of summary.objects) {
        lines.push(
            `- id=${object.id} | ${object.kind} | 「${object.name}」 | 位置 ${JSON.stringify(object.position)} | 朝向rotationY=${object.rotationY} | 颜色 ${object.color}${object.locked ? " | 已锁定（禁止修改/删除）" : ""}${object.visible === false ? " | 隐藏" : ""}${object.groupName ? ` | 分组「${object.groupName}」` : ""}`,
        );
    }
    lines.push(`机位（${summary.cameraCount}，当前 ${summary.activeCameraId ?? "无"}）：`);
    for (const camera of summary.cameras) {
        lines.push(`- id=${camera.id} | 「${camera.name}」 | 位置 ${JSON.stringify(camera.position)} | 注视 ${JSON.stringify(camera.target)} | fov=${camera.fov}${camera.active ? " | 当前机位" : ""}`);
    }
    lines.push(`分组：${summary.groups.length ? summary.groups.map((group) => `「${group.name}」(id=${group.id})`).join("、") : "无"}`);
    lines.push(`全景：${summary.panorama ? `有（天空色 ${summary.panorama.skyColor}${summary.panorama.hasImage ? "，带全景图" : ""}）` : "无"}`);
    return lines.join("\n");
}

/**
 * 对话搭建 prompt：要求严格 JSON 的结构化 action 数组。
 * history 只带最近若干条对话文本供模型理解上下文（提案本身不进历史，避免自引用膨胀）。
 */
export function buildSceneChatPrompt(scene: DirectorSceneState, description: string, options: { referenceNote?: string; history?: readonly SceneChatMessage[] } = {}): string {
    const history = (options.history || []).slice(-6);
    return [
        "你是 3D 导演台的场景搭建助手。用户用自然语言描述想要的场景，你输出一组结构化操作提案（增删改物体/机位、姿势、灯光、全景），用户逐项确认后才会真正落场景，所以只提议、不要假设已执行。",
        "坐标系：米，Y 轴向上，地面 y=0；position 是 [x,y,z]；rotationY 是绕 Y 轴弧度；角色 pose 关节角是弧度（headPitch/torsoPitch/armLeftPitch/armRightPitch/legLeftPitch/legRightPitch 俯仰，headYaw 左右转，armLeftSpread/armRightSpread 手臂外展）。",
        "物体 kind 只认：box 方块 / cylinder 圆柱 / sphere 球 / character 角色 / prop 道具 / light 灯光（lightType: point/spot/directional，lightIntensity 0–5）/ empty 空对象 / crowd 群众阵列（crowdRows/crowdCols/crowdSpacing）。",
        `prop 道具必须带 propId（道具库目录，id=中文名）：${DIRECTOR_PROPS.map((prop) => `${prop.id}=${prop.nameZh}`).join("、")}。不要编造目录外的 propId，目录里没有的物件用 box/cylinder/sphere 拼。`,
        "规则：update/remove 只能引用下面现状里已有的 id；已锁定物体禁止修改或删除；新建物体/机位给清晰中文名；一次最多 40 条 action；只做用户描述要求的事，不要顺手大改无关物体。",
        "只输出一个 JSON 对象，不要解释、不要 Markdown 代码块，格式严格如下：",
        '{"summary":"一句话说明这批提案做了什么","actions":[{"action":"add_object","description":"给用户看的一句话","object":{"kind":"character","name":"男主","position":[0,0,0],"pose":{"armRightPitch":-1.2}}},{"action":"update_object","objectId":"已有物体id","patch":{"position":[1,0,0]}},{"action":"add_camera","camera":{"name":"特写","position":[0,1.6,2.5],"target":[0,1.4,0],"fov":40}},{"action":"set_active_camera","cameraId":"已有机位id"},{"action":"set_panorama","panorama":{"skyColor":"#1a2436"}}]}',
        "action 只认：add_object / update_object / remove_object / add_camera / update_camera / remove_camera / set_active_camera / add_group / remove_group / set_panorama / add_keyframe / remove_keyframe。字段口径：add_object 用 object{kind,name,position,rotationY,scale,color,visible,groupId,propId,lightType,lightIntensity,crowdRows,crowdCols,crowdSpacing,bodyHeight,bodyBuild,pose}；update_object 用 objectId+patch（同字段集）；remove_object 用 objectId；add_camera 用 camera{name,position,target,fov,followObjectId,lookAtObjectId}（follow/lookAt 引用已有物体 id，传 null 清除）；update_camera 用 cameraId+cameraPatch；remove_camera/set_active_camera 用 cameraId；add_group 用 group{name}；remove_group 用 groupId；set_panorama 用 panorama{imageUrl,rotationY,radius,skyColor} 或 null 清除；add_keyframe 用 keyframe{targetKind:camera/object,targetId,property:position/target/rotationY/fov,time 秒,value,easing:linear/easeIn/easeOut/easeInOut/step}（target/fov 只适用于机位）；remove_keyframe 用 trackId+keyframeTime。color/skyColor 必须是 #rrggbb。",
        ...(history.length ? ["", "此前对话（供理解上下文）：", ...history.map((message) => `${message.role === "user" ? "用户" : "助手"}：${message.text}`)] : []),
        "",
        "当前场景现状：",
        buildSceneContextText(scene),
        "",
        `用户描述：${description.trim()}`,
        options.referenceNote?.trim() ? `参考图说明（用户文字描述，图片本身未传入）：${options.referenceNote.trim()}` : "",
    ]
        .filter(Boolean)
        .join("\n");
}

/** 从模型回复里抠 JSON 对象：容忍代码块围栏与前后闲聊，抠不出/解析失败整单抛错带原文片段。 */
function parseJsonObject(text: string): Record<string, unknown> {
    const raw = (text || "").trim();
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error(`场景提案响应里没有 JSON 对象，整单拒绝；原文：${raw.slice(0, 200) || "（空）"}`);
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw.slice(start, end + 1));
    } catch (error) {
        throw new Error(`场景提案响应 JSON 解析失败，整单拒绝：${error instanceof Error ? error.message : String(error)}；原文：${raw.slice(0, 200)}`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`场景提案响应不是 JSON 对象，整单拒绝；原文：${raw.slice(0, 200)}`);
    return parsed as Record<string, unknown>;
}

const ACTION_LABELS: Record<string, string> = {
    add_object: "添加物体",
    update_object: "修改物体",
    remove_object: "删除物体",
    add_camera: "添加机位",
    update_camera: "修改机位",
    remove_camera: "删除机位",
    set_active_camera: "设为当前机位",
    add_group: "添加分组",
    remove_group: "删除分组",
    set_panorama: "设置全景",
    add_keyframe: "添加关键帧",
    remove_keyframe: "删除关键帧",
};

/** 提案预览文案：优先模型自带 description，缺省按 action 结构生成，不凭空编造。 */
export function describeSceneProposal(input: DirectorSceneActionInput, scene: DirectorSceneState): string {
    const objectName = (id: unknown) => scene.objects.find((object) => object.id === id)?.name ?? String(id ?? "");
    const cameraName = (id: unknown) => scene.cameras.find((camera) => camera.id === id)?.name ?? String(id ?? "");
    switch (input.action) {
        case "add_object":
            return `添加${input.object?.kind === "light" ? "灯光" : input.object?.kind === "character" ? "角色" : "物体"}「${input.object?.name || input.object?.kind || ""}」${input.object?.position ? `于 ${JSON.stringify(input.object.position)}` : ""}`;
        case "update_object":
            return `修改物体「${objectName(input.objectId)}」：${Object.keys(input.patch || {}).join("、")}`;
        case "remove_object":
            return `删除物体「${objectName(input.objectId)}」`;
        case "add_camera":
            return `添加机位「${input.camera?.name || ""}」`;
        case "update_camera":
            return `修改机位「${cameraName(input.cameraId)}」：${Object.keys(input.cameraPatch || {}).join("、")}`;
        case "remove_camera":
            return `删除机位「${cameraName(input.cameraId)}」`;
        case "set_active_camera":
            return `当前机位设为「${cameraName(input.cameraId)}」`;
        case "add_group":
            return `添加分组「${input.group?.name || ""}」`;
        case "remove_group":
            return `删除分组「${scene.groups.find((group) => group.id === input.groupId)?.name ?? input.groupId ?? ""}」`;
        case "set_panorama":
            return input.panorama === null ? "清除全景背景" : "设置全景背景";
        default:
            return ACTION_LABELS[input.action] || input.action;
    }
}

/**
 * 解析场景提案响应：严格校验——actions 必须是非空数组且不超上限，每条 action
 * 按序在当前场景的克隆上试应用（scene-agent 同一校验面，含锁定拒绝），任一条
 * 不合规整单抛错（带条号与原因），不部分应用、不静默丢弃。试应用只为校验，
 * 真实落场景等用户确认后走 applySceneProposals。
 */
export function parseSceneProposalResponse(text: string, scene: DirectorSceneState): SceneProposalResult {
    const root = parseJsonObject(text);
    if (!Array.isArray(root.actions) || !root.actions.length) {
        throw new Error(`场景提案响应缺少非空 actions 数组，整单拒绝；原文：${(text || "").trim().slice(0, 200)}`);
    }
    if (root.actions.length > SCENE_PROPOSAL_MAX_ACTIONS) {
        throw new Error(`场景提案 action 数量超限：本次 ${root.actions.length} 条，上限 ${SCENE_PROPOSAL_MAX_ACTIONS} 条，整单拒绝`);
    }
    const proposals: SceneProposal[] = [];
    let trial = sanitizeDirectorScene(scene);
    root.actions.forEach((raw, index) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`场景提案 actions[${index}] 不是对象，整单拒绝`);
        const { description, ...input } = raw as Record<string, unknown> & { description?: unknown };
        const actionInput = input as unknown as DirectorSceneActionInput;
        const result = applyDirectorSceneAction(trial, actionInput);
        if ("errors" in result) throw new Error(`场景提案第 ${index + 1} 条不合规：${result.errors.join("；")}，整单拒绝`);
        trial = result.scene;
        proposals.push({
            id: `scene-proposal-${index}`,
            index,
            description: typeof description === "string" && description.trim() ? description.trim() : describeSceneProposal(actionInput, scene),
            input: actionInput,
        });
    });
    return { summary: typeof root.summary === "string" ? root.summary.trim() : "", proposals };
}

/**
 * 应用用户确认的提案子集：按原序逐条折叠，整批原子——任一条失败返回 errors
 * 且不落任何一条（子集可能破坏提案间依赖，如删了后加的物体，失败显形让用户重选）。
 */
export function applySceneProposals(
    scene: DirectorSceneState,
    proposals: readonly SceneProposal[],
): { scene: DirectorSceneState; summary: string[] } | { errors: string[] } {
    let current = sanitizeDirectorScene(scene);
    const summary: string[] = [];
    const ordered = [...proposals].sort((a, b) => a.index - b.index);
    for (const proposal of ordered) {
        const result = applyDirectorSceneAction(current, proposal.input);
        if ("errors" in result) return { errors: [`第 ${proposal.index + 1} 条提案「${proposal.description}」应用失败：${result.errors.join("；")}，整批未落场景`] };
        current = result.scene;
        summary.push(...result.summary);
    }
    return { scene: current, summary };
}

/**
 * 一次对话搭建请求：构建 prompt → 经注入的文本模型通道调用 → 严格解析成提案。
 * callTextModel 由宿主注入既有文本渠道（假端点单测同路）；失败原样抛出显形。
 */
export async function requestSceneProposal(
    callTextModel: (prompt: string) => Promise<string>,
    scene: DirectorSceneState,
    description: string,
    options: { referenceNote?: string; history?: readonly SceneChatMessage[] } = {},
): Promise<SceneProposalResult> {
    if (!description.trim()) throw new Error("场景描述为空：先写一句想要的场景再生成提案");
    const answer = await callTextModel(buildSceneChatPrompt(scene, description, options));
    return parseSceneProposalResponse(answer, scene);
}

/** 历史截断：保留最近 SCENE_CHAT_HISTORY_LIMIT 条，返回是否丢弃过旧消息（UI 披露用）。 */
export function trimSceneChatHistory(messages: readonly SceneChatMessage[]): { messages: SceneChatMessage[]; trimmed: boolean } {
    if (messages.length <= SCENE_CHAT_HISTORY_LIMIT) return { messages: [...messages], trimmed: false };
    return { messages: messages.slice(-SCENE_CHAT_HISTORY_LIMIT), trimmed: true };
}
