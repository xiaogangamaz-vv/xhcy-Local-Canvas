/**
* 参考图角色标注（M3a）：给生成配置节点的每张参考图打一个角色（产品本体/人物/场景/道具/风格），
* 并可持久化参考图顺序。标注只存配置节点 metadata 的结构化字段（referenceRoles / referenceOrder），
* 生成定稿时在 buildNodeGenerationContext 的唯一出口消费：按顺序重排参考图，并拼一份角色清单文本
* 随上下文下发，让模型知道每张图该取什么、不该取什么。无标注时生成上下文与未引入本功能时逐字节一致。
* 组织借导演选择器（director-presets）：结构化数据存 metadata、读出时消毒、定稿时才拼文本。
*/

export type ReferenceRole = "product" | "character" | "scene" | "prop" | "style";

/** 角色的固定枚举顺序（UI 菜单、清单生成共用，保证结果稳定）。 */
export const REFERENCE_ROLES: readonly ReferenceRole[] = ["product", "character", "scene", "prop", "style"];

export type ReferenceRoleText = { zh: string; en: string};

export type ReferenceRoleInfo = {
/** 显示名，同时用作清单里的角色名。 */
name: ReferenceRoleText;
/** 该角色的约束句：清单里跟在角色名后，告诉模型这张图的使用边界。 */
constraint: ReferenceRoleText;
};

export const REFERENCE_ROLE_INFO: Record<ReferenceRole, ReferenceRoleInfo> = {
product: {
name: { zh: "产品本体", en: "Product"},
constraint: { zh: "必须保真，不得替换其图案、文字与结构", en: "must stay faithful; do not replace its pattern, text or structure"},
},
character: {
name: { zh: "人物", en: "Character"},
// 多视图设定表纪律（ComfyReel 小项 #11a）：表情表/三视图等设定表作人物参考时只取外观、
// 不带版式进分镜——约束句带条件从句，普通定妆图引用时不改变原口径；提示词明确要求
// 该版式（如派生设定表本身）时以提示词为准。与 storyboard-production 技能同口径。
constraint: { zh: "只取面部、发型与服装锚点，姿态与场景按提示词；若该图是表情表/三视图等多视图设定表，只取外观，不复制其版式（多格/多视图并排、纯色背景），除非提示词明确要求该版式", en: "take only the face, hairstyle and outfit anchors; pose and setting follow the prompt; if the image is a multi-view sheet (expression sheet / turnaround), take only the appearance and do not copy its layout (grid or side-by-side views, plain background) unless the prompt explicitly asks for that layout"},
},
scene: {
name: { zh: "场景", en: "Scene"},
constraint: { zh: "取其空间结构与氛围，内容细节按提示词", en: "take its spatial structure and atmosphere; details follow the prompt"},
},
prop: {
name: { zh: "道具", en: "Prop"},
constraint: { zh: "保持外观不变，在画面中的位置可按提示词调整", en: "keep its appearance unchanged; its placement may follow the prompt"},
},
style: {
name: { zh: "风格", en: "Style"},
constraint: { zh: "只取风格与色调，不取其内容", en: "take only the style and colour tone, not its content"},
},
};

export function isReferenceRole(value: unknown): value is ReferenceRole {
return typeof value === "string" && (REFERENCE_ROLES as readonly string[]).includes(value);
}

/**
* 消毒任意来源的角色标注（节点 metadata 读出时调用）：非对象返回空对象；
* 角色值非法的条目、（给了 validSourceIds 时）指向不存在节点的条目逐条丢弃，不整单拒绝。
*/
export function sanitizeReferenceRoles(value: unknown, validSourceIds?: ReadonlySet<string>): Record<string, ReferenceRole> {
if (!value || typeof value!== "object" || Array.isArray(value)) return {};
const result: Record<string, ReferenceRole> = {};
for (const [sourceId, role] of Object.entries(value as Record<string, unknown>)) {
if (!sourceId) continue;
if (validSourceIds &&!validSourceIds.has(sourceId)) continue;
if (isReferenceRole(role)) result[sourceId] = role;
}
return result;
}

/**
* 消毒参考图顺序：非数组返回空数组；非字符串、重复 id、（给了 validSourceIds 时）不存在的 id 逐条丢弃，
* 保留首次出现顺序。
*/
export function sanitizeReferenceOrder(value: unknown, validSourceIds?: ReadonlySet<string>): string[] {
if (!Array.isArray(value)) return [];
const seen = new Set<string>();
const result: string[] = [];
for (const item of value) {
if (typeof item!== "string" ||!item || seen.has(item)) continue;
if (validSourceIds &&!validSourceIds.has(item)) continue;
seen.add(item);
result.push(item);
}
return result;
}

/**
* 按持久化顺序重排 id 列表：列入 order 的按 order 的先后在前，未列入的按原相对顺序追加在后。
* order 为空时原样返回（同一引用，方便调用方判断「没有变化」）。
*/
export function orderReferenceIds(ids: readonly string[], order: readonly string[]): string[] {
if (!order.length) return [...ids];
const rank = new Map(order.map((id, index) => [id, index]));
return ids
.map((id, index) => ({ id, index}))
.sort((a, b) => (rank.get(a.id)?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id)?? Number.MAX_SAFE_INTEGER) || a.index - b.index)
.map((entry) => entry.id);
}

/** 按持久化顺序重排带 id 的条目（参考图对象），规则同 orderReferenceIds；order 为空时原样返回入参引用。 */
export function orderReferenceItems<T extends { id: string}>(items: readonly T[], order: readonly string[]): T[] {
if (!order.length) return items as T[];
const byId = new Map(items.map((item) => [item.id, item]));
return orderReferenceIds(
items.map((item) => item.id),
order,
)
.map((id) => byId.get(id))
.filter((item): item is T => Boolean(item));
}

/**
* 拼参考图角色清单：按传入图片的最终顺序逐张编号（参考图1、参考图2……），
* 有角色的写「角色名：约束句」，无角色的只标明未标注（保证编号与模型实际看到的图片顺序对齐）。
* 没有任何一张图带角色时返回空串（调用方不拼清单，上下文保持原样）。
*/
export function buildReferenceRoleManifest(images: readonly { id: string}[], roles: Readonly<Record<string, ReferenceRole>>, locale: "zh" | "en"): string {
if (!images.some((image) => roles[image.id])) return "";
const lines = images.map((image, index) => {
const role = roles[image.id];
if (!role) return locale === "en"? `Image ${index + 1} = No role assigned`: `参考图${index + 1}＝未标注角色`;
const info = REFERENCE_ROLE_INFO[role];
return locale === "en"? `Image ${index + 1} = ${info.name.en}: ${info.constraint.en}`: `参考图${index + 1}＝${info.name.zh}：${info.constraint.zh}`;
});
const header = locale === "en" ? "[Reference image roles]" : "【参考图角色】";
return [header,...lines].join("\n");
}
