import { z } from "zod";

const recordSchema = z.record(z.unknown());
const positionSchema = z.object({ x: z.number(), y: z.number() });
const viewportSchema = z.object({ x: z.number(), y: z.number(), k: z.number() });
const nodeTypeSchema = z.enum(["image", "text", "config", "video", "audio", "character", "style"]);
const generationModeSchema = z.enum(["text", "image", "video", "audio"]);

/** Canvas Agent 对外提供的工具名称。 */
export const toolNames = [
    "site_navigate",
    "canvas_list_projects",
    "canvas_get_state",
    "canvas_get_node",
    "canvas_get_selection",
    "canvas_export_snapshot",
    "canvas_apply_ops",
    "canvas_create_node",
    "canvas_create_attachment_nodes",
    "canvas_create_text_node",
    "canvas_create_text_nodes",
    "canvas_create_config_node",
    "canvas_create_image_prompt_flow",
    "canvas_create_generation_flow",
    "canvas_generate_text",
    "canvas_generate_image",
    "canvas_generate_video",
    "canvas_generate_audio",
    "canvas_update_node",
    "canvas_update_node_text",
    "canvas_move_nodes",
    "canvas_resize_node",
    "canvas_delete_nodes",
    "canvas_connect_nodes",
    "canvas_select_nodes",
    "canvas_set_viewport",
    "canvas_run_generation",
    "generation_get_status",
    "workbench_image_get_config",
    "workbench_image_generate",
    "workbench_video_get_config",
    "workbench_video_generate",
    "prompts_search",
    "assets_list",
    "assets_add",
    "canvas_subjects_save",
    "canvas_subjects_list",
    "canvas_docs_tree",
    "canvas_docs_read",
    "canvas_docs_write",
    "canvas_docs_delete",
    "canvas_edit_timeline",
    "canvas_create_script",
    "canvas_script_action",
    "canvas_episode_check",
    "canvas_get_director_scene",
    "canvas_director_scene_action",
    "canvas_director_capture",
    "canvas_director_render_pass",
    "canvas_duplicate_nodes",
    "canvas_group_nodes",
    "canvas_list_custom_actions",
    "canvas_run_custom_action",
    "project_memory_update",
    "ask_user",
    "run_subagents",
] as const;
export type ToolName = (typeof toolNames)[number];

const subjectKindSchema = z.enum(["character", "scene", "prop", "other"]);
const subjectProfileSchema = z.object({ appearance: z.string().optional(), outfit: z.string().optional(), personality: z.string().optional() });
/**
 * 主体锁定图只存引用不存字节：assetId / storageKey / url 任一带 data: 前缀（图片字节）一律在 schema 层拒绝，
 * 报错文案直接回给模型改传引用。web 侧执行层另有一道同样的校验兜底（回执逐条报错）。
 */
const subjectLockImageSchema = z
    .object({ assetId: z.string().optional(), storageKey: z.string().optional(), url: z.string().optional(), role: z.string().optional(), note: z.string().optional() })
    .superRefine((image, ctx) => {
        for (const field of ["assetId", "storageKey", "url"] as const) {
            const value = image[field];
            if (typeof value === "string" && value.startsWith("data:")) {
                ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: "主体锁定图只存引用（assetId / storageKey），不接受 data: 开头的图片字节；请先把图片落成画布节点或素材，再传它的引用" });
            }
        }
    });
/**
 * 文档单次写入的正文字符上限：与读节点的单字段口径 CANVAS_NODE_FIELD_MAX_CHARS（32,000）对齐，
 * web 侧执行层（document-agent）另有一道同值校验兜底。标题上限同为两处共用口径。
 */
export const DOC_CONTENT_MAX_CHARS = 32_000;
export const DOC_TITLE_MAX_CHARS = 200;

const docKindSchema = z.enum(["script", "outline", "setting", "note"]);
/** docs_write 的入参形状：op 与专用工具 canvas_docs_write 共用一份，避免两处口径漂移。无 docId = 新建，有 docId = 更新。 */
const docsWriteShape = {
    docId: z.string().optional(),
    parentId: z.string().nullable().optional(),
    title: z.string().min(1).max(DOC_TITLE_MAX_CHARS).optional(),
    kind: docKindSchema.optional(),
    content: z.string().max(DOC_CONTENT_MAX_CHARS).optional(),
    baseRevision: z.number().int().positive().optional(),
};

/** subjects_save 的入参形状：op 与专用工具 canvas_subjects_save 共用一份，避免两处口径漂移。 */
const subjectSaveShape = {
    name: z.string().min(1),
    kind: subjectKindSchema.optional(),
    themeId: z.string().optional(),
    folder: z.string().optional(),
    profile: subjectProfileSchema.optional(),
    lockImages: z.array(subjectLockImageSchema).optional(),
    tags: z.array(z.string()).optional(),
};

/**
 * edit_timeline 的入参形状：op 与专用工具 canvas_edit_timeline 共用一份，避免两处口径漂移。
 * shotKey 是分镜镜头的稳定键（镜像 shot.id；无 id 时为 no-<镜号>-<序号>），先读画布状态确认。
 * 语义校验（键是否存在、order 是否为排列）在 web 侧 applyTimelineEdit 整单执行，失败逐条回执。
 */
const editTimelineShape = {
    order: z.array(z.string().min(1)).optional(),
    durationsSec: z.record(z.union([z.number(), z.null()])).optional(),
    disabledShotKeys: z.array(z.string().min(1)).optional(),
    enabledShotKeys: z.array(z.string().min(1)).optional(),
    transitions: z.record(z.enum(["cut", "dissolve"])).optional(),
    tracks: z.record(z.number().int().min(0).max(7)).optional(),
};

/**
 * 剧本镜头入参形状：create_script / script_action 的 shots 与 patch 共用。
 * 注意没有 confirmedSteps 字段——确认位只能由用户在画布上确认，Agent 传了也会被 web 侧忽略。
 * 景别/时长归一与镜头 id 分配在 web 侧后处理层，schema 只卡形状与上限。
 */
const scriptShotSchema = z.object({
    no: z.number().int().min(1).optional(),
    title: z.string().max(500).optional(),
    shotSize: z.string().max(50).optional(),
    duration: z.union([z.number(), z.string()]).optional(),
    dialogue: z.string().max(2000).optional(),
    speaker: z.string().max(100).optional(),
    sceneRef: z.string().max(200).optional(),
    characterNodeIds: z.array(z.string()).optional(),
    state: z.enum(["draft", "ready", "generating", "image_done", "video_done", "failed"]).optional(),
});

/** create_script 入参形状：op 与专用工具 canvas_create_script 共用。shots 与 scriptText 至少给一个（web 侧校验）。 */
const createScriptShape = {
    title: z.string().max(200).optional(),
    scriptText: z.string().max(DOC_CONTENT_MAX_CHARS).optional(),
    episodeNo: z.number().int().min(1).optional(),
    shots: z.array(scriptShotSchema).max(200).optional(),
    step: z.number().int().min(0).max(5).optional(),
    x: z.number().optional(),
    y: z.number().optional(),
};

/** script_action 入参形状：op 与专用工具 canvas_script_action 共用。没有确认/撤销确认动作——确认位仅用户。 */
const scriptActionShape = {
    nodeId: z.string().min(1),
    action: z.enum(["append_shots", "replace_shots", "update_shot", "remove_shots", "set_step"]),
    shots: z.array(scriptShotSchema).max(200).optional(),
    shotId: z.string().optional(),
    shotNo: z.number().int().min(1).optional(),
    patch: scriptShotSchema.optional(),
    step: z.number().int().min(0).max(5).optional(),
};

const vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
const directorPoseSchema = z
    .object({
        headPitch: z.number().optional(),
        headYaw: z.number().optional(),
        torsoPitch: z.number().optional(),
        armLeftPitch: z.number().optional(),
        armRightPitch: z.number().optional(),
        armLeftSpread: z.number().optional(),
        armRightSpread: z.number().optional(),
        legLeftPitch: z.number().optional(),
        legRightPitch: z.number().optional(),
    })
    .strict();
/**
 * 导演台物体可写字段：add 的 object 与 update 的 patch 共用（object 另带 id/kind）。
 * strict 拒绝未知字段——拼错字段名在 schema 层就回给模型改，不静默剥键；
 * 语义校验（锁定、分组/引用存在、颜色格式）在 web 侧 scene-agent 整单执行。
 */
const directorObjectPatchSchema = z
    .object({
        name: z.string().min(1).max(200).optional(),
        position: vec3Schema.optional(),
        rotationY: z.number().optional(),
        scale: vec3Schema.optional(),
        color: z.string().optional(),
        visible: z.boolean().optional(),
        locked: z.boolean().optional(),
        groupId: z.string().nullable().optional(),
        propId: z.string().nullable().optional(),
        lightType: z.enum(["point", "spot", "directional"]).nullable().optional(),
        lightIntensity: z.number().optional(),
        crowdRows: z.number().optional(),
        crowdCols: z.number().optional(),
        crowdSpacing: z.number().optional(),
        bodyHeight: z.number().optional(),
        bodyBuild: z.number().optional(),
        groundSnap: z.boolean().optional(),
        modelAssetName: z.string().nullable().optional(),
        modelFormat: z.enum(["glb", "gltf", "obj", "ply-splat"]).nullable().optional(),
        pose: directorPoseSchema.optional(),
    })
    .strict();
const directorCameraPatchSchema = z
    .object({
        name: z.string().min(1).max(200).optional(),
        position: vec3Schema.optional(),
        target: vec3Schema.optional(),
        fov: z.number().optional(),
        followObjectId: z.string().nullable().optional(),
        lookAtObjectId: z.string().nullable().optional(),
    })
    .strict();

/** director_scene_action 入参形状：op 与专用工具 canvas_director_scene_action 共用。action 结构化枚举，逐项字段按动作取用。 */
const directorSceneActionShape = {
    nodeId: z.string().min(1),
    action: z.enum([
        "add_object",
        "update_object",
        "remove_object",
        "add_camera",
        "update_camera",
        "remove_camera",
        "set_active_camera",
        "add_group",
        "remove_group",
        "set_panorama",
        "add_keyframe",
        "remove_keyframe",
    ]),
    object: directorObjectPatchSchema
        .extend({
            id: z.string().min(1).optional(),
            kind: z.enum(["box", "cylinder", "sphere", "character", "prop", "light", "empty", "crowd", "model"]).optional(),
        })
        .optional(),
    objectId: z.string().min(1).optional(),
    patch: directorObjectPatchSchema.optional(),
    camera: directorCameraPatchSchema.extend({ id: z.string().min(1).optional() }).optional(),
    cameraId: z.string().min(1).optional(),
    cameraPatch: directorCameraPatchSchema.optional(),
    group: z.object({ id: z.string().min(1).optional(), name: z.string().min(1).max(200).optional() }).strict().optional(),
    groupId: z.string().min(1).optional(),
    panorama: z
        .object({
            imageUrl: z.string().nullable().optional(),
            rotationY: z.number().optional(),
            radius: z.number().optional(),
            skyColor: z.string().optional(),
        })
        .strict()
        .nullable()
        .optional(),
    keyframe: z
        .object({
            trackId: z.string().min(1).optional(),
            targetKind: z.enum(["camera", "object"]).optional(),
            targetId: z.string().min(1).optional(),
            property: z.enum(["position", "target", "rotationY", "fov"]).optional(),
            time: z.number().optional(),
            value: z.union([vec3Schema, z.number()]).optional(),
            easing: z.enum(["linear", "easeIn", "easeOut", "easeInOut", "step"]).optional(),
        })
        .strict()
        .optional(),
    trackId: z.string().min(1).optional(),
    keyframeId: z.string().min(1).optional(),
    keyframeTime: z.number().optional(),
};

export const canvasOpSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("add_node"), nodeType: nodeTypeSchema.optional(), id: z.string().optional(), title: z.string().optional(), x: z.number().optional(), y: z.number().optional(), width: z.number().optional(), height: z.number().optional(), position: positionSchema.optional(), metadata: recordSchema.optional() }).passthrough(),
    z.object({ type: z.literal("update_node"), id: z.string(), patch: recordSchema.optional(), metadata: recordSchema.optional() }).passthrough(),
    z.object({ type: z.literal("delete_node"), id: z.string().optional(), ids: z.array(z.string()).optional() }).passthrough(),
    z.object({ type: z.literal("delete_connections"), id: z.string().optional(), ids: z.array(z.string()).optional(), all: z.boolean().optional() }).passthrough(),
    z.object({ type: z.literal("connect_nodes"), id: z.string().optional(), fromNodeId: z.string(), toNodeId: z.string() }).passthrough(),
    z.object({ type: z.literal("insert_between"), id: z.string().optional(), nodeType: nodeTypeSchema.optional(), title: z.string().optional(), x: z.number().optional(), y: z.number().optional(), width: z.number().optional(), height: z.number().optional(), position: positionSchema.optional(), metadata: recordSchema.optional(), fromNodeId: z.string(), toNodeId: z.string() }).passthrough(),
    z.object({ type: z.literal("align_nodes"), ids: z.array(z.string()), align: z.enum(["left", "right", "top", "bottom", "centerX", "centerY"]) }).passthrough(),
    z.object({ type: z.literal("distribute_nodes"), ids: z.array(z.string()), direction: z.enum(["horizontal", "vertical"]) }).passthrough(),
    z.object({ type: z.literal("set_viewport"), viewport: viewportSchema }).passthrough(),
    z.object({ type: z.literal("select_nodes"), ids: z.array(z.string()) }).passthrough(),
    z.object({ type: z.literal("run_generation"), nodeId: z.string(), mode: generationModeSchema.optional(), prompt: z.string().optional() }).passthrough(),
    z.object({ type: z.literal("subjects_save"), ...subjectSaveShape }).passthrough(),
    z.object({ type: z.literal("docs_write"), ...docsWriteShape }).passthrough(),
    z.object({ type: z.literal("docs_delete"), docId: z.string().min(1) }).passthrough(),
    z.object({ type: z.literal("edit_timeline"), ...editTimelineShape }).passthrough(),
    z.object({ type: z.literal("create_script"), id: z.string().optional(), position: positionSchema.optional(), ...createScriptShape }).passthrough(),
    z.object({ type: z.literal("script_action"), ...scriptActionShape }).passthrough(),
    z.object({ type: z.literal("episode_check"), nodeId: z.string().optional() }).passthrough(),
    z.object({ type: z.literal("director_scene"), nodeId: z.string().optional() }).passthrough(),
    z.object({ type: z.literal("director_scene_action"), ...directorSceneActionShape }).passthrough(),
    z.object({ type: z.literal("director_capture"), nodeId: z.string().min(1), cameraId: z.string().optional() }).passthrough(),
    z.object({ type: z.literal("director_render_pass"), nodeId: z.string().min(1), pass: z.enum(["depth", "normal", "line"]) }).passthrough(),
    z.object({ type: z.literal("duplicate_nodes"), ids: z.array(z.string().min(1)).min(1), offset: positionSchema.optional() }).passthrough(),
    z.object({ type: z.literal("group_nodes"), action: z.enum(["group", "ungroup"]), ids: z.array(z.string().min(1)).min(1), title: z.string().max(200).optional() }).passthrough(),
]);

const textNodeSchema = z.object({
    text: z.string(),
    title: z.string().optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
});

const generationOptionsSchema = z.object({
    model: z.string().optional(),
    size: z.string().optional(),
    quality: z.string().optional(),
    count: z.number().optional(),
    seconds: z.string().optional(),
    vquality: z.string().optional(),
    generateAudio: z.string().optional(),
    watermark: z.string().optional(),
    videoMode: z.string().optional(),
    audioVoice: z.string().optional(),
    audioFormat: z.string().optional(),
    audioSpeed: z.string().optional(),
    audioInstructions: z.string().optional(),
});

const generationFlowSchema = z.object({
    prompt: z.string(),
    title: z.string().optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    referenceNodeIds: z.array(z.string()).optional(),
});

export const toolInputSchemas = {
    site_navigate: z.object({ path: z.string() }),
    canvas_list_projects: z.object({ keyword: z.string().optional(), page: z.number().optional(), pageSize: z.number().optional() }),
    canvas_get_state: z.object({ cursor: z.string().optional(), fields: z.array(z.string()).optional() }).passthrough(),
    canvas_get_node: z.object({ nodeId: z.string().min(1), fields: z.array(z.string()).optional() }),
    canvas_get_selection: z.object({}).passthrough(),
    canvas_export_snapshot: z.object({}).passthrough(),
    canvas_apply_ops: z.object({ ops: z.array(canvasOpSchema), validateOnly: z.boolean().optional() }),
    canvas_create_node: z.object({ nodeType: nodeTypeSchema, title: z.string().optional(), x: z.number().optional(), y: z.number().optional(), width: z.number().optional(), height: z.number().optional(), metadata: recordSchema.optional() }),
    canvas_create_attachment_nodes: z.object({ attachmentIds: z.array(z.string()).min(1), x: z.number().optional(), y: z.number().optional(), gap: z.number().optional(), direction: z.enum(["row", "column"]).optional() }),
    canvas_create_text_node: z.object({ text: z.string().optional(), x: z.number().optional(), y: z.number().optional(), title: z.string().optional(), width: z.number().optional(), height: z.number().optional() }),
    canvas_create_text_nodes: z.object({ items: z.array(textNodeSchema).min(1), x: z.number().optional(), y: z.number().optional(), gap: z.number().optional(), direction: z.enum(["row", "column"]).optional() }),
    canvas_create_config_node: z.object({ prompt: z.string().optional(), mode: generationModeSchema.optional(), title: z.string().optional(), x: z.number().optional(), y: z.number().optional(), width: z.number().optional(), height: z.number().optional(), autoRun: z.boolean().optional() }).merge(generationOptionsSchema),
    canvas_create_image_prompt_flow: z.object({ prompt: z.string(), x: z.number().optional(), y: z.number().optional(), autoRun: z.boolean().optional() }).merge(generationOptionsSchema),
    canvas_create_generation_flow: generationFlowSchema.extend({ mode: generationModeSchema.optional(), autoRun: z.boolean().optional() }).merge(generationOptionsSchema),
    canvas_generate_text: generationFlowSchema.merge(generationOptionsSchema),
    canvas_generate_image: generationFlowSchema.merge(generationOptionsSchema),
    canvas_generate_video: generationFlowSchema.merge(generationOptionsSchema),
    canvas_generate_audio: generationFlowSchema.merge(generationOptionsSchema),
    canvas_update_node: z.object({ id: z.string(), patch: recordSchema.optional(), metadata: recordSchema.optional() }),
    canvas_update_node_text: z.object({ id: z.string(), text: z.string(), title: z.string().optional() }),
    canvas_move_nodes: z.object({ items: z.array(z.object({ id: z.string(), x: z.number().optional(), y: z.number().optional(), dx: z.number().optional(), dy: z.number().optional() })).min(1) }),
    canvas_resize_node: z.object({ id: z.string(), width: z.number(), height: z.number(), freeResize: z.boolean().optional() }),
    canvas_delete_nodes: z.object({ ids: z.array(z.string()).min(1) }),
    canvas_connect_nodes: z.object({ connections: z.array(z.object({ fromNodeId: z.string(), toNodeId: z.string() })).min(1) }),
    canvas_select_nodes: z.object({ ids: z.array(z.string()) }),
    canvas_set_viewport: z.object({ viewport: viewportSchema }),
    canvas_run_generation: z.object({ nodeId: z.string(), mode: generationModeSchema.optional(), prompt: z.string().optional() }),
    generation_get_status: z.object({ scope: z.enum(["all", "canvas", "image", "video"]).optional(), taskId: z.string().optional(), nodeIds: z.array(z.string()).optional(), limit: z.number().optional() }),
    workbench_image_get_config: z.object({}).passthrough(),
    workbench_image_generate: z.object({ prompt: z.string(), model: z.string().optional(), quality: z.string().optional(), size: z.string().optional(), count: z.number().optional(), run: z.boolean().optional() }),
    workbench_video_get_config: z.object({}).passthrough(),
    workbench_video_generate: z.object({ prompt: z.string(), model: z.string().optional(), size: z.string().optional(), seconds: z.string().optional(), resolution: z.string().optional(), generateAudio: z.boolean().optional(), watermark: z.boolean().optional(), mode: z.enum(["frames", "reference"]).optional(), run: z.boolean().optional() }),
    prompts_search: z.object({ keyword: z.string().optional(), category: z.string().optional(), tags: z.array(z.string()).optional(), page: z.number().optional(), pageSize: z.number().optional() }),
    assets_list: z.object({ kind: z.enum(["all", "text", "image", "video"]).optional(), keyword: z.string().optional(), page: z.number().optional(), pageSize: z.number().optional() }),
    assets_add: z.object({ kind: z.enum(["text", "image", "audio"]), title: z.string(), content: z.string().optional(), imageUrl: z.string().optional(), tags: z.array(z.string()).optional(), source: z.string().optional(), note: z.string().optional() }),
    canvas_subjects_save: z.object(subjectSaveShape),
    canvas_subjects_list: z.object({}).passthrough(),
    canvas_docs_tree: z.object({}).passthrough(),
    canvas_docs_read: z.object({ docId: z.string().min(1) }),
    canvas_docs_write: z.object(docsWriteShape),
    canvas_docs_delete: z.object({ docId: z.string().min(1) }),
    canvas_edit_timeline: z.object(editTimelineShape),
    canvas_create_script: z.object(createScriptShape),
    canvas_script_action: z.object(scriptActionShape),
    canvas_episode_check: z.object({ nodeId: z.string().optional() }),
    canvas_get_director_scene: z.object({ nodeId: z.string().optional() }),
    canvas_director_scene_action: z.object(directorSceneActionShape),
    canvas_director_capture: z.object({ nodeId: z.string().min(1), cameraId: z.string().optional() }),
    canvas_director_render_pass: z.object({ nodeId: z.string().min(1), pass: z.enum(["depth", "normal", "line"]) }),
    canvas_duplicate_nodes: z.object({ ids: z.array(z.string().min(1)).min(1), offset: positionSchema.optional() }),
    canvas_group_nodes: z.object({ action: z.enum(["group", "ungroup"]), ids: z.array(z.string().min(1)).min(1), title: z.string().max(200).optional() }),
    canvas_list_custom_actions: z.object({}).passthrough(),
    // params 以 record 透传（参数槽位定义见 list 回执）；{{参数名}} 占位在 web 侧填充，未声明参数只登记不冒充消费。
    canvas_run_custom_action: z.object({ actionId: z.string().min(1).optional(), name: z.string().min(1).optional(), params: recordSchema.optional() }),
    project_memory_update: z.object({ projectId: z.string().min(1), label: z.string().min(1), content: z.string().optional(), invalidate: z.boolean().optional() }),
    // 形状只做宽松校验（选项/问题数量、选择数范围、应答规则等语义校验在 agent/asks.ts 的 validateAskSpec 里，
    // 非法时以可读的工具级错误回给模型修正，而不是 zod 的原始报错）。
    ask_user: z.object({
        prompt: z.string().optional(),
        options: z.array(z.object({ id: z.string().optional(), label: z.string(), description: z.string().optional() })).optional(),
        minSelections: z.number().optional(),
        maxSelections: z.number().optional(),
        allowOther: z.boolean().optional(),
        questions: z.array(z.object({
            id: z.string().optional(),
            prompt: z.string(),
            options: z.array(z.object({ id: z.string().optional(), label: z.string(), description: z.string().optional() })).optional(),
            maxSelections: z.number().optional(),
            allowOther: z.boolean().optional(),
            required: z.boolean().optional(),
        })).optional(),
    }),
    // 子任务分发：tasks 1..4 条、每条 task 非空是硬约束，直接在 schema 层卡住；语义执行在 native 回合内（agent/native.ts）。
    run_subagents: z.object({
        team: z.string().optional(),
        tasks: z.array(z.object({ name: z.string().optional(), task: z.string().min(1), preset: z.string().optional() })).min(1).max(4),
        guide: z.string().optional(),
    }),
} satisfies Record<ToolName, z.AnyZodObject>;

export const toolDescriptions: Record<ToolName, string> = {
    site_navigate: "跳转网站页面。path 可为 / (首页)、/canvas (我的画布)、/canvas/:id (指定画布)、/image (生图工作台)、/video (视频创作台)、/prompts (提示词库)、/assets (我的素材)、/config (配置)。操作画布前若不在画布页，先用本工具打开画布。",
    canvas_list_projects: "列出用户全部画布（仅标题、创建/更新时间、节点数、连线数，不含完整数据），支持 keyword 搜索和 page/pageSize 分页。返回的 id 可配合 site_navigate 跳转到 /canvas/:id 打开对应画布。",
    canvas_get_state: "读取当前网页画布的节点、连线、选区和视口（长文本会被截断，只适合看全局；视口外的节点只给位置与尺寸、不带元数据，计数在 distantNodeCount）。总量超 64KiB 时按节点分页：用 cursor 逐页翻、看回执 pagination.nextCursor；fields 可只取需要的字段（如 [\"id\",\"type\",\"title\",\"metadata.prompt\"]）。",
    canvas_get_node: "按节点 ID 读取单个节点的内容；图片 dataUrl 只回元信息（类型/字节数），超长文本字段会截断并在回执 truncations 里点名字段与原长；读回《项目状态》、卖点库、分镜表等长文本节点时用它，fields 可只取需要的字段。",
    canvas_get_selection: "读取当前网页画布选中的节点。",
    canvas_export_snapshot: "导出当前画布快照，用于理解布局。",
    canvas_apply_ops: "批量操作当前网页画布。ops 支持 add_node、update_node、delete_node、delete_connections、connect_nodes、insert_between（在一条已有连线中间插入新节点）、align_nodes（按 left/right/top/bottom/centerX/centerY 对齐一组节点）、distribute_nodes（横向/纵向等距分布一组节点）、set_viewport、select_nodes、run_generation、subjects_save（按 name+kind 把主体存入主体库，同名同类则更新，回执带 subject id 与 created/updated；锁定图只传引用不传图片字节）、docs_write / docs_delete（写/删当前项目文档树里的文档，与 canvas_docs_write / canvas_docs_delete 同口径）、edit_timeline（改成片时间线：顺序/时长/停用/转场/轨道，与 canvas_edit_timeline 同口径）、create_script / script_action / episode_check（剧本专用工具，与 canvas_create_script 等同口径）、director_scene / director_scene_action / director_capture / director_render_pass（导演台专用工具，与 canvas_get_director_scene 等同口径）、duplicate_nodes / group_nodes（复制/成组解组，与 canvas_duplicate_nodes / canvas_group_nodes 同口径）。传 validateOnly: true 时只干跑校验并返回逐条回执，不改动画布——大批量改动先干跑再真跑。",
    canvas_create_node: "创建任意类型节点：text、image、config、video、audio、character、style（风格节点：metadata.directorSelections/stylePalette/styleGrading，连到生成节点后拼风格后缀）。适合创建占位图、媒体占位、配置节点或自定义 metadata 节点。",
    canvas_create_attachment_nodes: "把当前对话中用户上传的图片附件创建成真实画布图片节点。attachmentIds 使用本轮附件清单中的 ID；返回的节点 ID 可传给 canvas_create_generation_flow.referenceNodeIds 作为生成参考图。",
    canvas_create_text_node: "在当前画布创建单个文本节点。",
    canvas_create_text_nodes: "批量创建文本节点，适合生成标题、段落、脚本、说明等内容块。",
    canvas_create_config_node: "创建生成配置节点，可指定 text/image/video/audio 模式和生成参数，可选择立即触发生成（autoRun=true 为【付费】真生成，须经用户确认/审批门；缺省只建节点不扣费）。",
    canvas_create_image_prompt_flow: "创建提示词文本节点和图片生成配置节点，并自动连线，可选择立即触发生图（autoRun=true 为【付费】真生成，须经用户确认/审批门；缺省只搭流程不扣费）。",
    canvas_create_generation_flow: "创建通用生成流程：提示词文本节点、生成配置节点、参考节点连线，可用于文案、生图、视频或音频（autoRun=true 为【付费】真生成，须经用户确认/审批门；缺省只搭流程不扣费）。",
    canvas_generate_text: "创建通用文本生成流程并立即触发生成。【付费】会真正调用生成模型扣费，调用前须经用户确认/审批门，不要在用户未要求生成时顺手调用；只想搭流程不生成用 canvas_create_generation_flow（不带 autoRun）。",
    canvas_generate_image: "创建通用图片生成流程并立即触发生成。【付费】会真正调用生成模型扣费，调用前须经用户确认/审批门；只想搭流程不生成用 canvas_create_image_prompt_flow（不带 autoRun）。",
    canvas_generate_video: "创建通用视频生成流程并立即触发生成。【付费】视频生成费用较高，会真正调用生成模型扣费，调用前须经用户确认/审批门；只想搭流程不生成用 canvas_create_generation_flow（不带 autoRun）。",
    canvas_generate_audio: "创建通用音频生成流程并立即触发生成。【付费】会真正调用生成模型扣费，调用前须经用户确认/审批门；只想搭流程不生成用 canvas_create_generation_flow（不带 autoRun）。",
    canvas_update_node: "更新节点基础字段或 metadata。",
    canvas_update_node_text: "更新文本节点内容和标题。",
    canvas_move_nodes: "移动一个或多个节点，支持绝对坐标或 dx/dy 偏移。",
    canvas_resize_node: "调整节点尺寸。",
    canvas_delete_nodes: "删除指定节点及相关连线。",
    canvas_connect_nodes: "批量连接节点。",
    canvas_select_nodes: "设置当前选中节点。",
    canvas_set_viewport: "调整画布视口。",
    canvas_run_generation: "触发指定节点生成，通常用于配置节点或文本/图片/视频/音频节点。【付费】会真正调用生成模型扣费，调用前须经用户确认/审批门；节点已在生成中不要重复触发。",
    generation_get_status: "查询当前活动网页的生成任务状态。默认返回画布、生图工作台和视频工作台最近任务；可用 scope 过滤来源，用 taskId 查询工作台任务，用 nodeIds 查询画布节点。",
    workbench_image_get_config: "读取生图工作台的当前参数和可选项（可用模型、质量、分辨率 1k/2k/4k/auto、宽高比、张数范围），在调用 workbench_image_generate 前先了解可选值。",
    workbench_image_generate: "在生图工作台填入提示词并按需设置 model、quality、size（如 16:9 或 2048x1152）、count，run 默认 true 会自动点击生成按钮。【付费】run=true 会真正调用生成模型扣费，调用前须经用户确认/审批门；只想填参数不生成传 run:false。会自动跳转到生图工作台。生成为异步过程，提交后返回 taskId，可用 generation_get_status 查询状态。",
    workbench_video_get_config: "读取视频创作台的当前参数和可选项（可用模型、清晰度 480/720/1080、比例 1:1/3:4/4:3/16:9/9:16/21:9/auto、时长 4–30 秒、首尾帧或全能参考模式、是否生成声音与水印）。",
    workbench_video_generate: "在视频创作台填入提示词并按需设置 model、size（1:1、3:4、4:3、16:9、9:16、21:9、auto 或 1280x720）、seconds（4–30）、resolution（480/720/1080）、generateAudio、watermark、mode（frames 首尾帧 / reference 全能参考），run 默认 true 会自动点击生成按钮。【付费】run=true 会真正调用生成模型扣费（视频费用较高），调用前须经用户确认/审批门；只想填参数不生成传 run:false。会自动跳转到视频创作台。生成为异步过程，提交后返回 taskId，可用 generation_get_status 查询状态。",
    prompts_search: "搜索提示词库（第三方提示词合集），支持 keyword、category、tags 过滤和 page/pageSize 分页，返回标题、提示词、分类、标签、封面等。",
    assets_list: "列出用户「我的素材」，支持 kind（text/image/video）过滤、keyword 搜索和 page/pageSize 分页。为控制体积不返回图片/视频原始 data，仅返回封面与元信息。",
    assets_add: "向「我的素材」新增素材。kind=text 时用 content 传文本内容；kind=image 时用 imageUrl 传图片地址或 dataURL；kind=audio 时同样用 imageUrl 传音频地址或 dataURL。可附带 title、tags、source、note。",
    canvas_subjects_save: "把一个主体（角色/场景/道具）存入主体库——跨项目复用的主体库，不是某个画布项目里的节点。按 name + kind 查：已有同名同类主体则更新它，没有则新建；回执里带 subject id 与 created/updated 标记，存完核对回执再报存档完成。profile 分三段写：appearance（外观/形制构成）、outfit（服装/材质陈设）、personality（性格/气质氛围）。lockImages 只传图片引用（assetId / storageKey，可带 url 展示快照与 role 视图名，如「正面」「主全景」），每张至少给 assetId 或 storageKey；绝不传 data: 开头的图片字节——图片要先落成画布节点或素材再引用。存场景主体时 kind=scene，themeId 传场景主题 id。folder 是素材文件夹的嵌套路径（如「电商/模特」），不传则新建为未分类、更新时保留原文件夹，传空字符串移回未分类。",
    canvas_subjects_list: "列出主体库现有主体（id、名称、kind、themeId、锁定图数量），不含图片字节。存主体前先查有没有同名同类，避免重复建；引用某个主体前先用它确认条目存在、锁定图齐不齐。",
    canvas_docs_tree: "读当前画布项目的文档树：返回每篇文档的 id、标题、类型（script 剧本 / outline 大纲 / setting 设定 / note 笔记）、revision、字数与子文档结构，不含正文。写文档前先用它看清现有结构与 revision；返回里的 agentReadOnly 为 true 时本项目文档树是只读的，不要再尝试写入。",
    canvas_docs_read: "按 docId 读当前项目的一篇文档全文（标题、类型、revision、正文）。正文超过 32,000 字时只回前 32,000 字并在 truncated 里注明原长。改一篇文档前先用它读回最新内容与 revision。",
    canvas_docs_write: "写当前画布项目文档树里的一篇文档：不传 docId = 新建（title 必填，可传 parentId 挂到某篇文档下面，缺省顶层）；传 docId = 更新（title / kind / content 传哪个改哪个，传 parentId 移动父级、传 null 移到顶层）。content 单次上限 32,000 字，更长请拆成多篇。改已有文档时建议带上 canvas_docs_read 读到的 baseRevision：文档已被用户或别人改过时 revision 对不上会报冲突而不是覆盖，先读回再改。回执带文档 id 与 created/updated。项目开了「Agent 只读」或文档存储损坏时会被拒绝，按回执原文向用户说明，不要绕道把长文塞进画布文本节点硬顶。",
    canvas_docs_delete: "删除当前项目文档树里的一篇文档，连同它的全部子文档一并删除（不可恢复）。删前先用 canvas_docs_tree 确认它下面有没有子文档，并向用户确认再删。",
    canvas_edit_timeline: "编辑当前画布的成片时间线（分镜镜头的顺序/时长/停用/转场/轨道），不触发生成、不扣费。shotKey 是镜头稳定键：分镜镜像 shot.id（无 id 时为 no-<镜号>-<序号>），调用前先 canvas_get_state 读分镜表节点确认。order 给定时必须是全部镜头的排列；durationsSec 值为秒数（≥0.5），传 null 清除覆盖恢复推导；disabledShotKeys 是停用清单整表替换，enabledShotKeys 把镜头移出停用；transitions 键为镜头、值 cut/dissolve（该镜到下一镜）；tracks 键为镜头、值 0–7 的轨道号（0 为主轨，轨道只是组织层，不改顺序与导出）。任一键对不上整单拒绝并逐条回执原因，按回执修正后重试，不要绕道改节点硬顶。回执 timeline 摘要写明实际改了什么，据此向用户汇报。",
    canvas_create_script: "新建剧本（分镜表）节点：传 shots（镜头数组，每镜可给 title 画面描述、shotSize 景别、duration 时长秒、dialogue 台词、speaker 说话人、sceneRef 场景、characterNodeIds 角色节点）或 scriptText 剧本正文，至少给一个；episodeNo 标集数、title 缺省按集数生成。景别/时长由画布侧归一、镜头 id 自动分配；新建剧本确认位为空——剧本/分镜表/交付的确认只能由用户在画布上点，你不能替用户确认。回执 script 摘要与 createdNodes 给出节点 id，后续改镜用 canvas_script_action、体检用 canvas_episode_check。不要再手写 metadata.storyboard 原始结构建剧本。",
    canvas_script_action: "对已有剧本节点做结构化操作：append_shots 追加镜头（自动续号）、replace_shots 整表替换（镜头 id 与已生成产物按内容继承）、update_shot 改单镜（shotId 优先、其次 shotNo，patch 只改给出的字段）、remove_shots 删单镜并重新编号、set_step 只移动当前 Step 定位（0–5）。确认位（confirmedSteps）不在本工具能力内：任何动作都保留用户已确认的状态，你不能确认或撤销确认。整单成败，失败逐条回执原因。",
    canvas_episode_check: "分集检查（只读，不改画布、不扣费）：体检剧本节点的镜号连续性、每镜标题/景别/时长缺失、failed 镜头、失效的角色引用，并回阶段进度与总时长。nodeId 缺省时查画布上全部剧本节点。交付或批量生成前先跑一遍，按回执 episodeCheck.issues 逐条修（修镜用 canvas_script_action）。",
    canvas_get_director_scene: "读 3D 导演台场景摘要（只读，不改画布、不扣费）：物体（id/kind/名称/位置/朝向/颜色/显隐/锁定/分组，角色带体型与姿势、灯光带类型与强度）、机位（位置/注视/fov/当前机位/跟随注视）、分组、全景、动画轨道概览。nodeId 缺省时查画布上全部导演台节点。改场景前先用它确认物体/机位 id，不要凭记忆猜 id，也不要手写 metadata.directorScene 原始结构。回执在 directorScene 数组里。",
    canvas_director_scene_action: "对导演台节点做一条结构化场景操作：add_object 添加物体（object.kind 必填：box/cylinder/sphere/character/prop/light/empty/crowd/model，可带 name/position[x,y,z]米/rotationY 弧度/scale/color #rrggbb/visible/groupId/lightType/lightIntensity/bodyHeight/bodyBuild/pose 关节角弧度）、update_object 改物体（objectId+patch 只改给出字段，pose 按关节合并）、remove_object 删物体、add_camera 添加机位（camera{name,position,target,fov}）、update_camera 改机位（cameraId+cameraPatch）、remove_camera 删机位、set_active_camera 设当前机位（cameraId）、add_group 添加分组（group{name}，再用 update_object 的 patch.groupId 移入物体）、remove_group 删分组（groupId，组内物体保留）、set_panorama 设全景（panorama{imageUrl,rotationY,radius,skyColor}，传 null 清除；imageUrl 不接受 data: 图片字节）、add_keyframe 加动画关键帧（keyframe{targetKind:camera/object,targetId,property:position/target/rotationY/fov,time 秒,value,easing}，轨道不存在自动新建）、remove_keyframe 删关键帧（trackId+keyframeId 或 keyframeTime）。锁定物体拒绝修改/删除/加关键帧，解锁只能用户在编辑器做。整单成败，失败逐条回执原文原因，按回执修正重试。回执 director 摘要写明实际改了什么。",
    canvas_director_capture: "把导演台当前机位（或 cameraId 指定机位）真渲染截图落成图片节点并连回导演台节点，不调用生成模型、不扣费。前提：该导演台节点在当前打开的画布上且预览视口已挂载；不在当前画布时回执 directorCapture.available=false 并带原文原因与手动替代路径——收到不可用回执时原样转述用户，不要声称截图已落画布。成功回执 directorCapture.imageNodeId 是落成的图片节点 id，可作生成参考图连入配置节点。搭完场景想立刻出图时，可与 canvas_director_scene_action 同批经 canvas_apply_ops 调用（场景先落、截图后执行）。",
    canvas_director_render_pass: "把导演台场景渲染成结构通道图落图片节点：pass=depth 线性深度图（近白远黑）/ normal 法线图 / line 近似线稿（深度+法线边缘合成，不是真线稿描边，汇报时如实标注近似）。前端 3D 通道渲染，不调用生成模型、不扣费；前提与不可用回执口径同 canvas_director_capture。通道图适合连入图片生成配置节点作结构参考（配合小样截图一起用效果更好）。",
    canvas_duplicate_nodes: "复制一组节点（与画布 Ctrl+D 同口径）：副本偏移 offset（缺省 36,36），选区内部连线两端重映射、外部指向选区的入边保留、选区指向外部的出边不复制；选中分组时整组复制且成员归属重映射。锁定节点拒绝复制。回执 createdNodes 给出副本 id，副本自动选中。不触发生成、不扣费。",
    canvas_group_nodes: "成组/解组：action=group 把 ids（至少 2 个成员）打成新分组框（title 可选，分组框自动贴合成员），action=ungroup 解散 ids 所在分组（传分组 id 或任一成员 id，成员节点保留、只删分组框）。锁定节点拒绝。回执 structure 摘要与 createdNodes（新分组 id）写明结果。不触发生成、不扣费。",
    canvas_list_custom_actions: "列出用户保存的自定义动作（id、名称、步骤数、步骤类型、参数/槽位定义 params 与 slots），不执行。运行前先用它确认动作存在、id 与参数口径；回执 corrupt 为 true 时动作存储已损坏只读，不要尝试运行或写入。",
    canvas_run_custom_action: "运行一个用户保存的自定义动作：actionId 优先、或按 name 定位（同名多个会报错要求改用 id）。params 以对象透传：步骤标题/提示词里的 {{参数名}} 占位会被填充，参数定义见 canvas_list_custom_actions 的 params/slots；未被占位消费的参数只在回执 paramsReceived 登记。执行走画布同一 ops 执行面（含锁定防线、可撤销）；回执 applied/failures 写明实际应用步数与逐条失败原因，据此向用户汇报，不要把部分失败说成全部成功。",
    project_memory_update: "维护当前画布项目的长期记忆（已确认决策、卖点库、角色设定、风格约束、项目状态等跨会话事实）。projectId 传当前画布项目 id（见 canvas_get_state 返回的 projectId，或开局注入的项目记忆一节里标注的 id），label 用稳定名（如《项目状态》、卖点库、已确认决策、角色设定、风格约束）。传 content 做新增/更新；传 invalidate: true 把该 label 的旧条目标记失效（失效条目保留备查、不再注入，旧条目被推翻时先失效再写新条目）。新会话开局时有效条目会自动注入上下文。关键确认、定版、卖点定稿后应同步调用本工具。由本地 Agent 直接处理，不经过画布网页。",
    ask_user: "暂停当前回合，在画布的 Agent 面板里向用户发一张结构化提问卡，等用户点选作答后才返回（最长等 540 秒）。只在决定确实属于用户、且能列出明确选项时用：创意方向拍板、破坏性操作确认、长耗时生成前的关键选择。不要拿它问开放式问题，也不要问你自己能从画布或上下文查到的事。单问：传 prompt + options（2..12 个，每个 {label, id?, description?}），maxSelections 缺省 1（单选），多选时调大它，minSelections 是最少必选数，allowOther: true 时用户可另填自由文本。多问：改传 questions（1..8 题，每题 {prompt, options?, maxSelections?, allowOther?, required?}，可加顶层 prompt 说明为何发问），一组相关问题一次问完。注意参数形状：questions 必须始终是数组，只问一题也要包成单元素数组 questions: [{…}]，不要把单个问题对象直接当 questions 传，也不要把整个入参序列化成 JSON 字符串再传。返回 {status:\"answered\", selected, otherText} 或多问的 {status:\"answered\", answers:{题id:{selected, otherText}}}。status 为 cancelled（用户跳过）或 expired（超时未答）时表示用户没有作答：不要替用户做这个决定，也不要立即重复提问，基于已有信息保守继续，或结束本轮并说明在等用户确认。",
    run_subagents: "把 2..4 件互相独立的子任务并行分发给子代理执行，收齐结论后汇总（适合多路调研、并行核对、拆开核查这类不需要彼此等待的活；有先后依赖的步骤不要拆）。tasks 每条给 name（短名）与 task（把要做的事、要查的对象、期望产出写清），guide 写所有子任务共用的背景（项目、画布现状、口径）。每个子代理是全新会话：看不到本回合的对话历史，只能靠 guide+task 理解任务；能读写画布，但不能再分发子任务、不能向用户提问、不能调用任何生成工具（生成决策由你汇总后走正常确认流程）。返回 {results:[{name, status:\"done\"|\"error\"|\"aborted\", reply, toolCalls}]}，reply 每条最长 800 字，单条失败不影响其余。仅内置 Agent（原生模式）可用。可传 team 指定团队包（如 storyboard-team），每条 task 可传 preset 指定包内成员（成员自带角色提示词与技能）；查无此 team/preset 会明确报错。",
};
