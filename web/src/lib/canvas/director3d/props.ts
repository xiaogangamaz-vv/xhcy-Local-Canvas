import type { DirectorVec3 } from "./scene";

// 导演台道具库：34 类道具的 three 几何体拼装 recipe（纯数据，不依赖 three）。
// 约定：原点在地面中心、朝向 +Z、单位米。部件 size 语义按 shape：
// box=[宽,高,深]；cylinder=[顶半径,高,底半径]；sphere=[x,y,z] 直径（单位球缩放）；
// cone=[底半径,高,0]；capsule=[半径,圆柱段长,0]；torus=[环半径,管半径,0]（默认躺 XY 平面）。
// 道具名/分类名是目录数据（中英双语字段），不进 i18n 资源，与模型目录名同口径。

export type DirectorPropShape = "box" | "cylinder" | "sphere" | "cone" | "capsule" | "torus";

export type DirectorPropPart = {
    shape: DirectorPropShape;
    size: DirectorVec3;
    position: DirectorVec3;
    /** 欧拉角（弧度）[x,y,z]，缺省无旋转。 */
    rotation?: DirectorVec3;
    color: string;
    /** 自发光强度 0–1（灯罩/屏幕等），缺省 0。 */
    emissive?: number;
};

export type DirectorPropCategory = "furniture" | "architecture" | "nature" | "vehicle" | "street" | "decor";

export const DIRECTOR_PROP_CATEGORIES: Array<{ id: DirectorPropCategory; nameZh: string; nameEn: string }> = [
    { id: "furniture", nameZh: "家具", nameEn: "Furniture" },
    { id: "architecture", nameZh: "建筑", nameEn: "Architecture" },
    { id: "nature", nameZh: "自然", nameEn: "Nature" },
    { id: "vehicle", nameZh: "交通", nameEn: "Vehicles" },
    { id: "street", nameZh: "街道", nameEn: "Street" },
    { id: "decor", nameZh: "装饰", nameEn: "Decor" },
];

export type DirectorPropDef = {
    id: string;
    category: DirectorPropCategory;
    nameZh: string;
    nameEn: string;
    parts: DirectorPropPart[];
};

const WOOD = "#9a6b45";
const WOOD_DARK = "#6f4a2f";
const FABRIC = "#7d8aa5";
const METAL = "#9aa3ad";
const LEAF = "#4d7c4f";
const LEAF_DARK = "#38603c";
const STONE = "#8d8d93";
const WHITE = "#e8e4da";

function part(shape: DirectorPropShape, size: DirectorVec3, position: DirectorVec3, color: string, extra: Partial<DirectorPropPart> = {}): DirectorPropPart {
    return { shape, size, position, color, ...extra };
}
const box = (size: DirectorVec3, position: DirectorVec3, color: string, extra?: Partial<DirectorPropPart>) => part("box", size, position, color, extra);
const cyl = (size: DirectorVec3, position: DirectorVec3, color: string, extra?: Partial<DirectorPropPart>) => part("cylinder", size, position, color, extra);
const sph = (size: DirectorVec3, position: DirectorVec3, color: string, extra?: Partial<DirectorPropPart>) => part("sphere", size, position, color, extra);
const cone = (size: DirectorVec3, position: DirectorVec3, color: string, extra?: Partial<DirectorPropPart>) => part("cone", size, position, color, extra);

/** 四条桌腿（以桌面中心为原点的 x/z 半距、腿高）。 */
function legs(halfX: number, halfZ: number, height: number, color: string, thickness = 0.06): DirectorPropPart[] {
    return [
        box([thickness, height, thickness], [-halfX, height / 2, -halfZ], color),
        box([thickness, height, thickness], [halfX, height / 2, -halfZ], color),
        box([thickness, height, thickness], [-halfX, height / 2, halfZ], color),
        box([thickness, height, thickness], [halfX, height / 2, halfZ], color),
    ];
}

export const DIRECTOR_PROPS: DirectorPropDef[] = [
    // ---- 家具 ----
    {
        id: "table",
        category: "furniture",
        nameZh: "桌子",
        nameEn: "Table",
        parts: [box([1.6, 0.06, 0.9], [0, 0.75, 0], WOOD), ...legs(0.72, 0.38, 0.72, WOOD_DARK)],
    },
    {
        id: "chair",
        category: "furniture",
        nameZh: "椅子",
        nameEn: "Chair",
        parts: [box([0.46, 0.05, 0.44], [0, 0.46, 0], WOOD), box([0.46, 0.55, 0.05], [0, 0.78, -0.2], WOOD), ...legs(0.19, 0.18, 0.44, WOOD_DARK, 0.045)],
    },
    {
        id: "sofa",
        category: "furniture",
        nameZh: "沙发",
        nameEn: "Sofa",
        parts: [
            box([2.0, 0.45, 0.9], [0, 0.32, 0], FABRIC),
            box([2.0, 0.65, 0.22], [0, 0.75, -0.36], FABRIC),
            box([0.24, 0.35, 0.9], [-0.95, 0.62, 0], "#6d7b96"),
            box([0.24, 0.35, 0.9], [0.95, 0.62, 0], "#6d7b96"),
            box([0.85, 0.14, 0.72], [-0.46, 0.6, 0.04], "#8b99b5"),
            box([0.85, 0.14, 0.72], [0.46, 0.6, 0.04], "#8b99b5"),
        ],
    },
    {
        id: "bed",
        category: "furniture",
        nameZh: "床",
        nameEn: "Bed",
        parts: [
            box([1.6, 0.3, 2.2], [0, 0.25, 0], WOOD_DARK),
            box([1.5, 0.22, 2.05], [0, 0.5, 0.02], WHITE),
            box([1.5, 0.1, 1.3], [0, 0.58, 0.42], "#b06a5a"),
            box([1.6, 0.95, 0.1], [0, 0.65, -1.08], WOOD),
            box([0.62, 0.14, 0.4], [-0.38, 0.66, -0.78], "#f4f1e8"),
            box([0.62, 0.14, 0.4], [0.38, 0.66, -0.78], "#f4f1e8"),
        ],
    },
    {
        id: "cabinet",
        category: "furniture",
        nameZh: "柜子",
        nameEn: "Cabinet",
        parts: [
            box([1.2, 1.1, 0.45], [0, 0.58, 0], WOOD),
            box([0.54, 0.92, 0.03], [-0.29, 0.58, 0.24], "#a97a52"),
            box([0.54, 0.92, 0.03], [0.29, 0.58, 0.24], "#a97a52"),
            sph([0.05, 0.05, 0.05], [-0.06, 0.58, 0.27], METAL),
            sph([0.05, 0.05, 0.05], [0.06, 0.58, 0.27], METAL),
        ],
    },
    {
        id: "bookshelf",
        category: "furniture",
        nameZh: "书架",
        nameEn: "Bookshelf",
        parts: [
            box([0.05, 1.9, 0.32], [-0.48, 0.95, 0], WOOD_DARK),
            box([0.05, 1.9, 0.32], [0.48, 0.95, 0], WOOD_DARK),
            box([1.0, 0.05, 0.32], [0, 1.9, 0], WOOD_DARK),
            box([0.92, 0.04, 0.3], [0, 0.5, 0], WOOD),
            box([0.92, 0.04, 0.3], [0, 0.98, 0], WOOD),
            box([0.92, 0.04, 0.3], [0, 1.46, 0], WOOD),
            box([0.08, 0.34, 0.22], [-0.34, 0.7, 0], "#b04a4a"),
            box([0.07, 0.3, 0.22], [-0.25, 0.68, 0], "#4a6fb0"),
            box([0.09, 0.36, 0.22], [-0.15, 0.71, 0], "#4a9a6a"),
            box([0.08, 0.32, 0.22], [0.2, 1.17, 0], "#c9a13b"),
            box([0.07, 0.3, 0.22], [0.3, 1.16, 0], "#7a5aa0"),
            box([0.1, 0.28, 0.22], [-0.28, 1.63, 0], "#b06a3b"),
        ],
    },
    {
        id: "wardrobe",
        category: "furniture",
        nameZh: "衣柜",
        nameEn: "Wardrobe",
        parts: [
            box([1.5, 2.1, 0.6], [0, 1.05, 0], "#8a6242"),
            box([0.68, 1.9, 0.03], [-0.37, 1.05, 0.31], "#966e4b"),
            box([0.68, 1.9, 0.03], [0.37, 1.05, 0.31], "#966e4b"),
            cyl([0.02, 0.3, 0.02], [-0.07, 1.05, 0.35], METAL),
            cyl([0.02, 0.3, 0.02], [0.07, 1.05, 0.35], METAL),
        ],
    },
    {
        id: "tv",
        category: "furniture",
        nameZh: "电视",
        nameEn: "TV",
        parts: [box([1.5, 0.42, 0.42], [0, 0.24, 0], WOOD_DARK), box([1.35, 0.78, 0.05], [0, 0.95, 0], "#1c1e22"), box([1.27, 0.7, 0.02], [0, 0.95, 0.03], "#3d5a73", { emissive: 0.55 }), box([0.5, 0.04, 0.26], [0, 0.49, 0], "#2a2c30")],
    },
    {
        id: "floor-lamp",
        category: "furniture",
        nameZh: "落地灯",
        nameEn: "Floor lamp",
        parts: [cyl([0.16, 0.04, 0.18], [0, 0.02, 0], METAL), cyl([0.02, 1.45, 0.02], [0, 0.76, 0], METAL), cyl([0.16, 0.34, 0.22], [0, 1.6, 0], "#f2d492", { emissive: 0.8 })],
    },
    {
        id: "desk-lamp",
        category: "furniture",
        nameZh: "台灯",
        nameEn: "Desk lamp",
        parts: [cyl([0.11, 0.03, 0.13], [0, 0.02, 0], "#3a3f46"), cyl([0.015, 0.42, 0.015], [0, 0.24, 0], "#3a3f46", { rotation: [0.35, 0, 0] }), cone([0.13, 0.18, 0], [0, 0.48, 0.09], "#f2d492", { rotation: [2.6, 0, 0], emissive: 0.8 })],
    },
    // ---- 建筑 ----
    {
        id: "door",
        category: "architecture",
        nameZh: "门",
        nameEn: "Door",
        parts: [
            box([0.1, 2.15, 0.14], [-0.5, 1.07, 0], WOOD_DARK),
            box([0.1, 2.15, 0.14], [0.5, 1.07, 0], WOOD_DARK),
            box([1.1, 0.1, 0.14], [0, 2.18, 0], WOOD_DARK),
            box([0.9, 2.05, 0.06], [0, 1.03, 0], "#7d5636"),
            box([0.66, 0.8, 0.03], [0, 1.55, 0.04], "#8a6242"),
            box([0.66, 0.7, 0.03], [0, 0.55, 0.04], "#8a6242"),
            sph([0.06, 0.06, 0.06], [0.36, 1.02, 0.07], "#c9a13b"),
        ],
    },
    {
        id: "window",
        category: "architecture",
        nameZh: "窗户",
        nameEn: "Window",
        parts: [
            box([1.3, 1.5, 0.08], [0, 1.35, 0], WHITE),
            box([1.14, 1.34, 0.04], [0, 1.35, 0.02], "#a8c8dc", { emissive: 0.25 }),
            box([0.05, 1.34, 0.05], [0, 1.35, 0.04], WHITE),
            box([1.14, 0.05, 0.05], [0, 1.35, 0.04], WHITE),
            box([1.44, 0.07, 0.18], [0, 0.56, 0.04], WHITE),
            box([0.14, 0.6, 0.14], [-0.55, 0.3, 0], STONE),
            box([0.14, 0.6, 0.14], [0.55, 0.3, 0], STONE),
        ],
    },
    {
        id: "wall",
        category: "architecture",
        nameZh: "墙",
        nameEn: "Wall",
        parts: [box([3.0, 2.6, 0.18], [0, 1.3, 0], "#cfc8ba"), box([3.1, 0.12, 0.26], [0, 2.66, 0], "#b8b0a0")],
    },
    {
        id: "pillar",
        category: "architecture",
        nameZh: "柱子",
        nameEn: "Pillar",
        parts: [box([0.62, 0.22, 0.62], [0, 0.11, 0], STONE), cyl([0.24, 2.6, 0.27], [0, 1.52, 0], "#d8d2c4"), box([0.62, 0.2, 0.62], [0, 2.92, 0], STONE)],
    },
    {
        id: "stairs",
        category: "architecture",
        nameZh: "楼梯",
        nameEn: "Stairs",
        parts: Array.from({ length: 8 }, (_, i) => box([1.2, 0.18 * (i + 1), 0.32], [0, (0.18 * (i + 1)) / 2, 1.12 - i * 0.32], i % 2 ? "#b8b0a0" : "#c4bca9")),
    },
    {
        id: "bridge",
        category: "architecture",
        nameZh: "桥",
        nameEn: "Bridge",
        parts: [
            box([1.6, 0.14, 4.6], [0, 0.85, 0], WOOD),
            box([0.08, 0.08, 4.6], [-0.76, 1.5, 0], WOOD_DARK),
            box([0.08, 0.08, 4.6], [0.76, 1.5, 0], WOOD_DARK),
            ...[-2.1, -1.05, 0, 1.05, 2.1].flatMap((z) => [box([0.07, 0.62, 0.07], [-0.76, 1.2, z], WOOD_DARK), box([0.07, 0.62, 0.07], [0.76, 1.2, z], WOOD_DARK)]),
            box([0.24, 0.85, 0.24], [-0.6, 0.42, -1.9], STONE),
            box([0.24, 0.85, 0.24], [0.6, 0.42, -1.9], STONE),
            box([0.24, 0.85, 0.24], [-0.6, 0.42, 1.9], STONE),
            box([0.24, 0.85, 0.24], [0.6, 0.42, 1.9], STONE),
        ],
    },
    {
        id: "fence",
        category: "architecture",
        nameZh: "围栏",
        nameEn: "Fence",
        parts: [
            box([3.0, 0.07, 0.04], [0, 0.82, 0], WHITE),
            box([3.0, 0.07, 0.04], [0, 0.42, 0], WHITE),
            ...[-1.4, -0.7, 0, 0.7, 1.4].map((x) => box([0.11, 1.0, 0.05], [x, 0.5, 0], WHITE)),
            ...[-1.4, -0.7, 0, 0.7, 1.4].map((x) => cone([0.09, 0.16, 0], [x, 1.08, 0], WHITE, { rotation: [0, Math.PI / 4, 0] })),
        ],
    },
    {
        id: "arch",
        category: "architecture",
        nameZh: "拱门",
        nameEn: "Arch",
        parts: [
            box([0.4, 2.4, 0.4], [-1.1, 1.2, 0], "#c4bca9"),
            box([0.4, 2.4, 0.4], [1.1, 1.2, 0], "#c4bca9"),
            part("torus", [1.1, 0.22, 0], [0, 2.4, 0], "#cfc8ba"),
            box([0.55, 0.18, 0.55], [-1.1, 0.09, 0], STONE),
            box([0.55, 0.18, 0.55], [1.1, 0.09, 0], STONE),
        ],
    },
    {
        id: "house",
        category: "architecture",
        nameZh: "小屋",
        nameEn: "House",
        parts: [
            box([3.2, 2.2, 2.8], [0, 1.1, 0], "#e0d6c2"),
            cone([2.6, 1.3, 0], [0, 2.85, 0], "#a05244", { rotation: [0, Math.PI / 4, 0] }),
            box([0.8, 1.6, 0.06], [0, 0.8, 1.42], "#7d5636"),
            box([0.7, 0.7, 0.05], [-1.0, 1.4, 1.42], "#a8c8dc", { emissive: 0.3 }),
            box([0.7, 0.7, 0.05], [1.0, 1.4, 1.42], "#a8c8dc", { emissive: 0.3 }),
            box([0.4, 0.9, 0.4], [1.0, 3.0, -0.6], "#9a8d7a"),
        ],
    },
    // ---- 自然 ----
    {
        id: "tree",
        category: "nature",
        nameZh: "树",
        nameEn: "Tree",
        parts: [cyl([0.14, 1.6, 0.2], [0, 0.8, 0], "#6f4a2f"), sph([1.9, 1.7, 1.9], [0, 2.5, 0], LEAF), sph([1.3, 1.2, 1.3], [0.7, 2.0, 0.3], LEAF_DARK), sph([1.2, 1.1, 1.2], [-0.7, 2.1, -0.2], "#5c8a5e")],
    },
    {
        id: "pine",
        category: "nature",
        nameZh: "松树",
        nameEn: "Pine tree",
        parts: [cyl([0.11, 1.0, 0.16], [0, 0.5, 0], "#5d4028"), cone([1.05, 1.6, 0], [0, 1.7, 0], LEAF_DARK), cone([0.82, 1.4, 0], [0, 2.6, 0], "#40684a"), cone([0.55, 1.2, 0], [0, 3.4, 0], LEAF_DARK)],
    },
    {
        id: "rock",
        category: "nature",
        nameZh: "石头",
        nameEn: "Rock",
        parts: [sph([1.1, 0.75, 0.9], [0, 0.3, 0], STONE), sph([0.65, 0.5, 0.55], [0.55, 0.2, 0.25], "#7d7d84"), sph([0.45, 0.35, 0.4], [-0.55, 0.14, 0.3], "#9a9aa0")],
    },
    {
        id: "bush",
        category: "nature",
        nameZh: "灌木",
        nameEn: "Bush",
        parts: [sph([0.95, 0.7, 0.95], [0, 0.36, 0], LEAF), sph([0.65, 0.55, 0.65], [0.45, 0.3, 0.2], LEAF_DARK), sph([0.6, 0.5, 0.6], [-0.45, 0.28, -0.15], "#5c8a5e")],
    },
    {
        id: "flower",
        category: "nature",
        nameZh: "花丛",
        nameEn: "Flowers",
        parts: [
            sph([0.8, 0.4, 0.8], [0, 0.2, 0], LEAF),
            ...[
                [0.25, 0.42, 0.1],
                [-0.2, 0.45, 0.22],
                [0.05, 0.5, -0.2],
                [-0.32, 0.38, -0.12],
                [0.34, 0.36, -0.24],
            ].map((p, i) => sph([0.13, 0.13, 0.13], p as DirectorVec3, ["#e26a8a", "#f2c14e", "#e26a8a", "#f4f1e8", "#c95a6a"][i])),
        ],
    },
    // ---- 交通 ----
    {
        id: "car",
        category: "vehicle",
        nameZh: "汽车",
        nameEn: "Car",
        parts: [
            box([1.8, 0.55, 4.2], [0, 0.55, 0], "#b04a4a"),
            box([1.62, 0.52, 2.0], [0, 1.06, -0.15], "#933d3d"),
            box([1.66, 0.4, 1.9], [0, 1.08, -0.15], "#2e3a44", { emissive: 0.15 }),
            ...[
                [-0.82, 1.35],
                [0.82, 1.35],
                [-0.82, -1.35],
                [0.82, -1.35],
            ].map(([x, z]) => cyl([0.34, 0.24, 0.34], [x, 0.34, z], "#22252a", { rotation: [0, 0, Math.PI / 2] })),
            box([0.36, 0.14, 0.05], [-0.58, 0.62, 2.11], "#f2e3a0", { emissive: 0.7 }),
            box([0.36, 0.14, 0.05], [0.58, 0.62, 2.11], "#f2e3a0", { emissive: 0.7 }),
        ],
    },
    {
        id: "truck",
        category: "vehicle",
        nameZh: "卡车",
        nameEn: "Truck",
        parts: [
            box([2.0, 1.5, 1.6], [0, 1.15, 1.9], "#4a6fb0"),
            box([1.9, 0.62, 0.06], [0, 1.5, 2.71], "#2e3a44", { emissive: 0.15 }),
            box([2.2, 2.0, 3.6], [0, 1.55, -0.9], "#d8d4c8"),
            box([2.0, 0.3, 5.6], [0, 0.5, 0], "#3a3f46"),
            ...[
                [-0.95, 1.9],
                [0.95, 1.9],
                [-0.95, -1.7],
                [0.95, -1.7],
            ].map(([x, z]) => cyl([0.42, 0.3, 0.42], [x, 0.42, z], "#22252a", { rotation: [0, 0, Math.PI / 2] })),
        ],
    },
    {
        id: "bicycle",
        category: "vehicle",
        nameZh: "自行车",
        nameEn: "Bicycle",
        parts: [
            part("torus", [0.34, 0.025, 0], [0, 0.36, 0.55], "#2a2c30", { rotation: [0, Math.PI / 2, 0] }),
            part("torus", [0.34, 0.025, 0], [0, 0.36, -0.55], "#2a2c30", { rotation: [0, Math.PI / 2, 0] }),
            cyl([0.022, 0.85, 0.022], [0, 0.62, 0.05], "#b04a4a", { rotation: [1.15, 0, 0] }),
            cyl([0.022, 0.6, 0.022], [0, 0.68, -0.32], "#b04a4a", { rotation: [0.5, 0, 0] }),
            cyl([0.02, 0.5, 0.02], [0, 0.72, 0.48], METAL, { rotation: [0.35, 0, 0] }),
            box([0.44, 0.04, 0.05], [0, 0.98, 0.42], "#3a3f46"),
            box([0.24, 0.05, 0.3], [0, 0.95, -0.42], "#5d4028"),
        ],
    },
    {
        id: "boat",
        category: "vehicle",
        nameZh: "小船",
        nameEn: "Boat",
        parts: [
            box([1.3, 0.5, 3.2], [0, 0.35, 0], "#7d5636"),
            cone([0.65, 1.0, 0], [0, 0.35, 2.05], "#7d5636", { rotation: [Math.PI / 2, 0, 0] }),
            box([1.1, 0.08, 0.4], [0, 0.55, 0.5], WOOD),
            box([1.1, 0.08, 0.4], [0, 0.55, -0.7], WOOD),
            cyl([0.04, 2.4, 0.04], [0, 1.6, 0.1], WOOD_DARK),
            box([0.04, 1.5, 1.1], [0.03, 1.85, -0.45], WHITE),
        ],
    },
    // ---- 街道 ----
    {
        id: "streetlight",
        category: "street",
        nameZh: "路灯",
        nameEn: "Street light",
        parts: [
            cyl([0.16, 0.3, 0.2], [0, 0.15, 0], "#3a3f46"),
            cyl([0.05, 4.2, 0.07], [0, 2.25, 0], "#454b54"),
            cyl([0.04, 1.1, 0.04], [0, 4.35, 0.5], "#454b54", { rotation: [Math.PI / 2.3, 0, 0] }),
            box([0.24, 0.1, 0.55], [0, 4.5, 1.0], "#3a3f46"),
            box([0.18, 0.04, 0.44], [0, 4.44, 1.0], "#f7e3a1", { emissive: 0.9 }),
        ],
    },
    {
        id: "bench",
        category: "street",
        nameZh: "长椅",
        nameEn: "Bench",
        parts: [box([1.9, 0.07, 0.5], [0, 0.46, 0], WOOD), box([1.9, 0.4, 0.06], [0, 0.78, -0.26], WOOD, { rotation: [-0.15, 0, 0] }), box([0.08, 0.46, 0.5], [-0.85, 0.23, 0], "#3a3f46"), box([0.08, 0.46, 0.5], [0.85, 0.23, 0], "#3a3f46")],
    },
    {
        id: "trashcan",
        category: "street",
        nameZh: "垃圾桶",
        nameEn: "Trash can",
        parts: [cyl([0.26, 0.75, 0.22], [0, 0.38, 0], "#4a7a5c"), cyl([0.28, 0.07, 0.28], [0, 0.79, 0], "#3c6650")],
    },
    {
        id: "signpost",
        category: "street",
        nameZh: "路牌",
        nameEn: "Signpost",
        parts: [cyl([0.035, 2.4, 0.035], [0, 1.2, 0], METAL), box([0.95, 0.24, 0.04], [0.3, 2.15, 0], "#3f7a4d"), box([0.8, 0.24, 0.04], [-0.24, 1.82, 0], "#4a6fb0"), sph([0.06, 0.06, 0.06], [0, 2.46, 0], METAL)],
    },
    {
        id: "cone",
        category: "street",
        nameZh: "路锥",
        nameEn: "Traffic cone",
        parts: [box([0.4, 0.04, 0.4], [0, 0.02, 0], "#d86a35"), cone([0.19, 0.62, 0], [0, 0.35, 0], "#e8753a"), cyl([0.115, 0.13, 0.145], [0, 0.36, 0], WHITE)],
    },
    {
        id: "hydrant",
        category: "street",
        nameZh: "消防栓",
        nameEn: "Fire hydrant",
        parts: [
            cyl([0.16, 0.55, 0.19], [0, 0.3, 0], "#b03a3a"),
            sph([0.16, 0.14, 0.16], [0, 0.62, 0], "#c24848"),
            cyl([0.07, 0.14, 0.07], [0.2, 0.42, 0], "#933030", { rotation: [0, 0, Math.PI / 2] }),
            cyl([0.07, 0.14, 0.07], [-0.2, 0.42, 0], "#933030", { rotation: [0, 0, Math.PI / 2] }),
            cyl([0.2, 0.08, 0.23], [0, 0.04, 0], "#933030"),
        ],
    },
    // ---- 装饰 ----
    {
        id: "plant",
        category: "decor",
        nameZh: "盆栽",
        nameEn: "Potted plant",
        parts: [cyl([0.24, 0.36, 0.17], [0, 0.18, 0], "#b06a4a"), cyl([0.03, 0.4, 0.04], [0, 0.52, 0], "#5d4028"), sph([0.62, 0.72, 0.62], [0, 0.95, 0], LEAF), sph([0.42, 0.5, 0.42], [0.28, 0.78, 0.14], LEAF_DARK)],
    },
    {
        id: "rug",
        category: "decor",
        nameZh: "地毯",
        nameEn: "Rug",
        parts: [box([2.4, 0.03, 1.7], [0, 0.015, 0], "#a05252"), box([2.1, 0.035, 1.42], [0, 0.018, 0], "#c9a86a"), box([1.7, 0.04, 1.05], [0, 0.02, 0], "#8a4a52")],
    },
    {
        id: "painting",
        category: "decor",
        nameZh: "画框",
        nameEn: "Painting",
        parts: [
            box([1.1, 0.85, 0.06], [0, 1.55, 0], "#8a6a35"),
            box([0.94, 0.69, 0.03], [0, 1.55, 0.03], "#7a9ab5"),
            sph([0.3, 0.22, 0.05], [-0.18, 1.42, 0.05], "#4d7c4f"),
            sph([0.14, 0.14, 0.05], [0.26, 1.74, 0.05], "#f2c14e", { emissive: 0.4 }),
            box([0.08, 1.15, 0.08], [-0.45, 0.58, -0.1], WOOD_DARK, { rotation: [0.18, 0, 0.12] }),
            box([0.08, 1.15, 0.08], [0.45, 0.58, -0.1], WOOD_DARK, { rotation: [0.18, 0, -0.12] }),
        ],
    },
    {
        id: "clock",
        category: "decor",
        nameZh: "落地钟",
        nameEn: "Grandfather clock",
        parts: [
            box([0.55, 2.05, 0.34], [0, 1.03, 0], WOOD_DARK),
            cyl([0.21, 0.05, 0.21], [0, 1.78, 0.18], WHITE, { rotation: [Math.PI / 2, 0, 0] }),
            box([0.03, 0.16, 0.02], [0, 1.82, 0.22], "#2a2c30", { rotation: [0, 0, -0.7] }),
            box([0.03, 0.12, 0.02], [0.03, 1.76, 0.22], "#2a2c30", { rotation: [0, 0, 1.9] }),
            box([0.36, 0.85, 0.03], [0, 0.95, 0.18], "#3d3325"),
            cyl([0.09, 0.04, 0.09], [0, 0.72, 0.2], "#c9a13b", { rotation: [Math.PI / 2, 0, 0] }),
        ],
    },
    {
        id: "mirror",
        category: "decor",
        nameZh: "镜子",
        nameEn: "Mirror",
        parts: [
            box([0.75, 1.7, 0.05], [0, 0.95, 0], "#8a6a35"),
            box([0.62, 1.56, 0.03], [0, 0.95, 0.03], "#c3d5de", { emissive: 0.35 }),
            box([0.06, 0.35, 0.5], [-0.3, 0.18, -0.12], WOOD_DARK, { rotation: [0.3, 0, 0] }),
            box([0.06, 0.35, 0.5], [0.3, 0.18, -0.12], WOOD_DARK, { rotation: [0.3, 0, 0] }),
        ],
    },
    {
        id: "curtain",
        category: "decor",
        nameZh: "窗帘",
        nameEn: "Curtain",
        parts: [
            cyl([0.025, 2.4, 0.025], [0, 2.45, 0], METAL, { rotation: [0, 0, Math.PI / 2] }),
            box([0.62, 2.3, 0.09], [-0.82, 1.28, 0], "#9a5a6a"),
            box([0.62, 2.3, 0.09], [0.82, 1.28, 0], "#9a5a6a"),
            box([0.14, 2.3, 0.12], [-0.62, 1.28, 0.02], "#8a4f5e"),
            box([0.14, 2.3, 0.12], [0.62, 1.28, 0.02], "#8a4f5e"),
            box([1.05, 0.32, 0.08], [0, 2.28, 0], "#a8667a"),
        ],
    },
    {
        id: "gift-box",
        category: "decor",
        nameZh: "礼物盒",
        nameEn: "Gift box",
        parts: [
            box([0.55, 0.45, 0.55], [0, 0.23, 0], "#b04a6a"),
            box([0.6, 0.09, 0.6], [0, 0.5, 0], "#c95a7d"),
            box([0.1, 0.56, 0.62], [0, 0.28, 0], "#f2c14e"),
            box([0.62, 0.56, 0.1], [0, 0.28, 0], "#f2c14e"),
            sph([0.16, 0.1, 0.16], [0, 0.6, 0], "#f2c14e"),
        ],
    },
];

const PROP_BY_ID = new Map(DIRECTOR_PROPS.map((prop) => [prop.id, prop]));

export function getDirectorProp(propId: string | null | undefined): DirectorPropDef | null {
    return propId ? (PROP_BY_ID.get(propId) ?? null) : null;
}

/** 道具选择器过滤：分类（null 全部）+ 中英文名/id 关键词（大小写不敏感）。 */
export function filterDirectorProps(category: DirectorPropCategory | null, query: string): DirectorPropDef[] {
    const keyword = query.trim().toLowerCase();
    return DIRECTOR_PROPS.filter((prop) => {
        if (category && prop.category !== category) return false;
        if (!keyword) return true;
        return prop.nameZh.includes(keyword) || prop.nameEn.toLowerCase().includes(keyword) || prop.id.includes(keyword);
    });
}
