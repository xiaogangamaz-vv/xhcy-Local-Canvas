// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test} from "bun:test";

import { buildReferenceRoleManifest, orderReferenceIds, orderReferenceItems, REFERENCE_ROLE_INFO, sanitizeReferenceOrder, sanitizeReferenceRoles} from "./reference-roles";

describe("sanitizeReferenceRoles", () => {
test("非对象一律返回空对象", () => {
expect(sanitizeReferenceRoles(undefined)).toEqual({});
expect(sanitizeReferenceRoles(null)).toEqual({});
expect(sanitizeReferenceRoles("product")).toEqual({});
expect(sanitizeReferenceRoles(["product"])).toEqual({});
expect(sanitizeReferenceRoles(42)).toEqual({});
});

test("合法条目保留，非法角色值逐条丢弃", () => {
expect(sanitizeReferenceRoles({ a: "product", b: "hero", c: "character", d: 7, e: null})).toEqual({ a: "product", c: "character"});
});

test("给了有效 id 集合时，指向不存在节点的条目被丢弃；不给时保留", () => {
const valid = new Set(["a", "b"]);
expect(sanitizeReferenceRoles({ a: "scene", gone: "style"}, valid)).toEqual({ a: "scene"});
expect(sanitizeReferenceRoles({ a: "scene", gone: "style"})).toEqual({ a: "scene", gone: "style"});
});
});

describe("sanitizeReferenceOrder", () => {
test("非数组返回空数组", () => {
expect(sanitizeReferenceOrder(undefined)).toEqual([]);
expect(sanitizeReferenceOrder("a")).toEqual([]);
expect(sanitizeReferenceOrder({ 0: "a"})).toEqual([]);
});

test("去重保留首次出现，非字符串丢弃", () => {
expect(sanitizeReferenceOrder(["a", "b", "a", 3, "", "c", "b"])).toEqual(["a", "b", "c"]);
});

test("给了有效 id 集合时过滤悬空 id", () => {
expect(sanitizeReferenceOrder(["gone", "b", "a"], new Set(["a", "b"]))).toEqual(["b", "a"]);
});
});

describe("orderReferenceIds / orderReferenceItems", () => {
test("空顺序原样返回", () => {
expect(orderReferenceIds(["a", "b", "c"], [])).toEqual(["a", "b", "c"]);
const items = [{ id: "a"}, { id: "b"}];
expect(orderReferenceItems(items, [])).toBe(items);
});

test("列入者按顺序在前，未列入者按原相对顺序追加", () => {
expect(orderReferenceIds(["a", "b", "c", "d"], ["c", "a"])).toEqual(["c", "a", "b", "d"]);
expect(orderReferenceItems([{ id: "a"}, { id: "b"}, { id: "c"}], ["c"])).toEqual([{ id: "c"}, { id: "a"}, { id: "b"}]);
});

test("顺序里不存在的 id 被忽略，不产生空洞", () => {
expect(orderReferenceIds(["a", "b"], ["gone", "b"])).toEqual(["b", "a"]);
});
});

describe("buildReferenceRoleManifest", () => {
const images = [{ id: "a"}, { id: "b"}, { id: "c"}];

test("没有任何角色时返回空串", () => {
expect(buildReferenceRoleManifest(images, {}, "zh")).toBe("");
expect(buildReferenceRoleManifest([], { a: "product"}, "zh")).toBe("");
});

test("中文清单：按传入顺序编号，有角色写约束、无角色标明未标注", () => {
const manifest = buildReferenceRoleManifest(images, { a: "product", c: "style"}, "zh");
expect(manifest).toBe(
[
"【参考图角色】",
`参考图1＝${REFERENCE_ROLE_INFO.product.name.zh}：${REFERENCE_ROLE_INFO.product.constraint.zh}`,
"参考图2＝未标注角色",
`参考图3＝${REFERENCE_ROLE_INFO.style.name.zh}：${REFERENCE_ROLE_INFO.style.constraint.zh}`,
].join("\n"),
);
});

test("英文清单格式一致", () => {
const manifest = buildReferenceRoleManifest([{ id: "a"}, { id: "b"}], { b: "character"}, "en");
expect(manifest).toBe(["[Reference image roles]", "Image 1 = No role assigned", `Image 2 = ${REFERENCE_ROLE_INFO.character.name.en}: ${REFERENCE_ROLE_INFO.character.constraint.en}`].join("\n"));
});

test("人物约束含多视图设定表纪律（#11a）：只取外观、不复制版式，中英同口径且进清单", () => {
expect(REFERENCE_ROLE_INFO.character.constraint.zh).toContain("表情表/三视图等多视图设定表");
expect(REFERENCE_ROLE_INFO.character.constraint.zh).toContain("只取外观，不复制其版式");
expect(REFERENCE_ROLE_INFO.character.constraint.en).toContain("multi-view sheet");
expect(REFERENCE_ROLE_INFO.character.constraint.en).toContain("do not copy its layout");
const manifest = buildReferenceRoleManifest([{ id: "a"}], { a: "character"}, "zh");
expect(manifest).toContain("只取外观，不复制其版式");
});

test("五种角色的约束句互不相同且都非空", () => {
const constraints = Object.values(REFERENCE_ROLE_INFO).map((info) => info.constraint.zh);
expect(new Set(constraints).size).toBe(5);
for (const info of Object.values(REFERENCE_ROLE_INFO)) {
expect(info.name.zh.length).toBeGreaterThan(0);
expect(info.constraint.en.length).toBeGreaterThan(0);
}
});
});
