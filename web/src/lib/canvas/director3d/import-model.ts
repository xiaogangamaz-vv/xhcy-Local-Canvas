import localforage from "localforage";
import { nanoid } from "nanoid";

// 3D 模型导入（第五批泳道 B）：glb/gltf/obj/ply（高斯泼溅 PLY）文件选择、
// 格式判定（扩展名 + 文件头魔数）、大小上限、资产存 localForage（ArrayBuffer +
// 元信息，version 信封）。视口按 modelAssetName 读资产懒加载渲染。
//
// 边界披露：
// - 单文件上限 50MB（DIRECTOR_MODEL_MAX_BYTES），超限明示拒绝，不截断。
// - gltf 只支持自包含单文件（内嵌 data URI）；引用外部 .bin/贴图的 gltf/glb 在
//   加载前由 findExternalGltfReferences 拦下、视口红占位 + 原文显形（不走网络请求，
//   避免 SPA fallback 回 index.html 被当 buffer 静默解析）；导入时另给 warning 提醒优先用 glb。
// - ply 高斯泼溅：真泼溅评估结论（收尾批泳道 F，证据见施工报告）——已装
//   three 0.186.1 的 GaussianSplat 明确只能跑 WebGPURenderer（其源码注释
//   「can only be used with WebGPURenderer，WebGLRenderer is not」），
//   forceWebGL 回退也要引入 three/webgpu+three/tsl 两套包（build 2.2MB+36KB，
//   现 WebGL 主包 648KB）且与现有 WebGLRenderer 场景无法同画布合成，等于
//   整个视口迁移渲染器；第三方 WebGL 泼溅库则要新增依赖+排序 worker+
//   每帧深度排序（上限 200 万点），包体/性能/维护均不达标。故保留点云降级
//   （parsePlyPointCloud 解析位置 + f_dc 颜色 + opacity 飞点过滤），
//   面板与汇报均明示，不冒充泼溅效果。

export type DirectorModelFormat = "glb" | "gltf" | "obj" | "ply-splat";

/** 单文件大小上限 50MB（披露值，超限拒绝导入）。 */
export const DIRECTOR_MODEL_MAX_BYTES = 50 * 1024 * 1024;
export const DIRECTOR_MODEL_ACCEPT = ".glb,.gltf,.obj,.ply";

export type DirectorModelAsset = {
    version: 1;
    assetName: string;
    fileName: string;
    format: DirectorModelFormat;
    size: number;
    createdAt: string;
    data: ArrayBuffer;
};

export type ModelImportErrorCode = "unsupported-format" | "too-large" | "empty" | "format-mismatch";

export class DirectorModelImportError extends Error {
    code: ModelImportErrorCode;
    constructor(code: ModelImportErrorCode, message: string) {
        super(message);
        this.name = "DirectorModelImportError";
        this.code = code;
    }
}

/** 按文件名扩展名判定格式；未知扩展名返回 null。 */
export function detectModelFormatByName(fileName: string): DirectorModelFormat | null {
    const lower = fileName.toLowerCase();
    if (lower.endsWith(".glb")) return "glb";
    if (lower.endsWith(".gltf")) return "gltf";
    if (lower.endsWith(".obj")) return "obj";
    if (lower.endsWith(".ply")) return "ply-splat";
    return null;
}

/**
 * 按文件头魔数判定格式：glb 以 "glTF" 开头；gltf 是 JSON（首个非空白字符 {）；
 * ply 以 "ply" 开头；obj 为文本（v/f/vn/vt/# 开头行）。判不出返回 null。
 */
export function detectModelFormatByHeader(header: ArrayBuffer | Uint8Array): DirectorModelFormat | null {
    const bytes = header instanceof Uint8Array ? header : new Uint8Array(header);
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, 256));
    if (text.startsWith("glTF")) return "glb";
    if (text.startsWith("ply\n") || text.startsWith("ply\r")) return "ply-splat";
    const trimmed = text.trimStart();
    if (trimmed.startsWith("{")) return "gltf";
    if (/^(#|v |vn |vt |f |o |g |mtllib |usemtl )/m.test(text)) return "obj";
    return null;
}

export type ModelFileValidation = { format: DirectorModelFormat; warnings: string[] };

/**
 * 导入前校验（纯函数可单测）：空文件/超限/扩展名不支持/扩展名与文件头不一致
 * 均抛 DirectorModelImportError 分因显形；gltf 附自包含提醒 warning。
 */
export function validateModelFile(file: { name: string; size: number }, header?: ArrayBuffer | Uint8Array): ModelFileValidation {
    if (file.size <= 0) throw new DirectorModelImportError("empty", `导入失败：${file.name} 是空文件`);
    if (file.size > DIRECTOR_MODEL_MAX_BYTES) {
        // 带精确字节数：只写一位小数 MB 时 50MB+1 字节会显示成「50.0MB 超过 50MB」自相矛盾。
        throw new DirectorModelImportError("too-large", `导入失败：${file.name} 为 ${(file.size / 1024 / 1024).toFixed(1)}MB（${file.size} 字节），超过单文件上限 50MB（${DIRECTOR_MODEL_MAX_BYTES} 字节）`);
    }
    const byName = detectModelFormatByName(file.name);
    if (!byName) throw new DirectorModelImportError("unsupported-format", `导入失败：不支持的文件类型 ${file.name}（只支持 .glb/.gltf/.obj/.ply）`);
    if (header) {
        const byHeader = detectModelFormatByHeader(header);
        if (byHeader && byHeader !== byName) {
            throw new DirectorModelImportError("format-mismatch", `导入失败：${file.name} 扩展名是 ${byName}，但文件头看起来是 ${byHeader}，请确认文件未改名冒充`);
        }
        if (!byHeader && byName === "glb") throw new DirectorModelImportError("format-mismatch", `导入失败：${file.name} 文件头不是 glTF 魔数，可能已损坏或不是 glb`);
    }
    const warnings: string[] = [];
    if (byName === "gltf") warnings.push("gltf 只支持自包含单文件（内嵌资源）；若它引用外部 .bin/贴图将加载失败，建议改用 glb");
    if (byName === "ply-splat") warnings.push("ply 高斯泼溅在本视口降级为点云渲染（three 0.186 泼溅渲染需 WebGPU，本视口为 WebGL），效果与真泼溅不同");
    return { format: byName, warnings };
}

/**
 * 找出 gltf/glb 引用的外部资源（buffers/images 的非 data: uri）。
 * 本视口只支持自包含单文件：外链在 SPA fallback 部署下会被服务器回 index.html，
 * GLTFLoader 把 HTML 当 buffer 解析「成功」导致物体不可见且不报错——加载前先拦下显形。
 * 解析不了 JSON 时返回空（交给 GLTFLoader 自身报错显形，不在此冒充结论）。
 */
export function findExternalGltfReferences(data: ArrayBuffer, format: DirectorModelFormat): string[] {
    if (format !== "gltf" && format !== "glb") return [];
    let jsonText: string;
    if (format === "glb") {
        const view = new DataView(data);
        if (data.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(16, true) !== 0x4e4f534a) return [];
        const chunkLength = Math.min(view.getUint32(12, true), data.byteLength - 20);
        jsonText = new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(data, 20, chunkLength));
    } else {
        jsonText = new TextDecoder("utf-8", { fatal: false }).decode(data);
    }
    let parsed: { buffers?: { uri?: unknown }[]; images?: { uri?: unknown }[] };
    try {
        parsed = JSON.parse(jsonText) as typeof parsed;
    } catch {
        return [];
    }
    const refs: string[] = [];
    for (const entry of [...(parsed.buffers ?? []), ...(parsed.images ?? [])]) {
        if (typeof entry?.uri === "string" && entry.uri && !entry.uri.startsWith("data:")) refs.push(entry.uri);
    }
    return [...new Set(refs)];
}

/** 模型加载失败占位盒颜色（失败态必须在视口持久可辨，不被物体颜色同步覆盖）。 */
export const MODEL_LOAD_FAILED_COLOR = "#ef4444";
export function modelPlaceholderColor(objectColor: string, loadFailed: boolean): string {
    return loadFailed ? MODEL_LOAD_FAILED_COLOR : objectColor;
}

const modelStore = localforage.createInstance({ name: "xhcy-canvas", storeName: "director3d_models" });

export type ImportedModel = { assetName: string; fileName: string; format: DirectorModelFormat; size: number; warnings: string[] };

/** 校验并把模型文件存入本地资产库，返回资产引用（落场景 model 物体用）。 */
export async function importModelFile(file: File): Promise<ImportedModel> {
    const header = await file.slice(0, 256).arrayBuffer();
    const { format, warnings } = validateModelFile(file, header);
    const data = await file.arrayBuffer();
    const assetName = `model-${nanoid()}`;
    const asset: DirectorModelAsset = { version: 1, assetName, fileName: file.name, format, size: file.size, createdAt: new Date().toISOString(), data };
    await modelStore.setItem(assetName, asset);
    return { assetName, fileName: file.name, format, size: file.size, warnings };
}

/** 读资产（视口加载用）；不存在/信封版本不符返回 null，调用方显形占位。 */
export async function loadModelAsset(assetName: string): Promise<DirectorModelAsset | null> {
    const raw = await modelStore.getItem<DirectorModelAsset>(assetName);
    if (!raw || raw.version !== 1 || !(raw.data instanceof ArrayBuffer)) return null;
    return raw;
}

export async function deleteModelAsset(assetName: string): Promise<void> {
    await modelStore.removeItem(assetName);
}

/** 弹文件选择框选一个模型文件；用户取消返回 null。 */
export function pickModelFile(): Promise<File | null> {
    return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = DIRECTOR_MODEL_ACCEPT;
        input.onchange = () => resolve(input.files?.[0] ?? null);
        input.oncancel = () => resolve(null);
        input.click();
    });
}

// ---- PLY 点云解析（泼溅降级渲染 + 单测）----

export type PlyPointCloud = {
    /** xyz 交错位置，长度 = count*3。 */
    positions: Float32Array;
    /** rgb 交错颜色 0–1，长度 = count*3；无颜色信息时全为中性灰。 */
    colors: Float32Array;
    count: number;
    /** 是否从高斯泼溅的 f_dc 球谐系数换算颜色。 */
    fromSplatDc: boolean;
    /** 因泼溅 opacity 过低被过滤的飞点数（无 opacity 属性时为 0），调用方披露。 */
    droppedLowOpacity: number;
};

const PLY_TYPE_SIZES: Record<string, number> = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2, int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
const SH_C0 = 0.28209479177387814;

/**
 * 解析 PLY 顶点为点云：支持 ascii 与 binary_little_endian 的 vertex 元素，
 * 读 x/y/z 与颜色（red/green/blue 或泼溅 f_dc_0/1/2 换算）。畸形抛错显形。
 * 点数上限 200 万（超限截断并在 count 上如实反映实际解析数，调用方披露）。
 * 带泼溅 opacity 属性时过滤 sigmoid(opacity) < 0.05 的飞点：真泼溅里它们近乎
 * 透明，点云降级若全画会变成满屏噪点；过滤数在 droppedLowOpacity 如实披露。
 */
export function parsePlyPointCloud(data: ArrayBuffer, maxPoints = 2_000_000): PlyPointCloud {
    const bytes = new Uint8Array(data);
    const headerText = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, Math.min(bytes.length, 65536)));
    const headerEnd = headerText.indexOf("end_header");
    if (!headerText.startsWith("ply") || headerEnd < 0) throw new Error("PLY 解析失败：缺少 ply 文件头");
    const headerLines = headerText.slice(0, headerEnd).split(/\r?\n/);
    let format = "";
    let vertexCount = 0;
    const properties: { name: string; type: string }[] = [];
    let inVertex = false;
    for (const line of headerLines) {
        const parts = line.trim().split(/\s+/);
        if (parts[0] === "format") format = parts[1] ?? "";
        else if (parts[0] === "element") {
            inVertex = parts[1] === "vertex";
            if (inVertex) vertexCount = Number(parts[2]) || 0;
        } else if (parts[0] === "property" && inVertex && parts[1] !== "list") {
            properties.push({ type: parts[1], name: parts[2] });
        }
    }
    if (vertexCount <= 0) throw new Error("PLY 解析失败：vertex 元素为空");
    const indexOf = (name: string) => properties.findIndex((property) => property.name === name);
    const xi = indexOf("x");
    const yi = indexOf("y");
    const zi = indexOf("z");
    if (xi < 0 || yi < 0 || zi < 0) throw new Error("PLY 解析失败：缺少 x/y/z 顶点属性");
    const ri = indexOf("red");
    const gi = indexOf("green");
    const bi = indexOf("blue");
    const dci = [indexOf("f_dc_0"), indexOf("f_dc_1"), indexOf("f_dc_2")];
    const fromSplatDc = ri < 0 && dci[0] >= 0;
    const opacityIndex = indexOf("opacity");
    const count = Math.min(vertexCount, maxPoints);
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3).fill(0.75);
    const bodyStart = headerEnd + "end_header".length + (headerText[headerEnd + "end_header".length] === "\r" ? 2 : 1);
    let kept = 0;
    let droppedLowOpacity = 0;

    const writePoint = (values: number[]) => {
        if (opacityIndex >= 0) {
            const alpha = 1 / (1 + Math.exp(-values[opacityIndex]));
            if (!(alpha >= 0.05)) {
                droppedLowOpacity++;
                return;
            }
        }
        const i = kept++;
        positions[i * 3] = values[xi];
        positions[i * 3 + 1] = values[yi];
        positions[i * 3 + 2] = values[zi];
        if (ri >= 0 && gi >= 0 && bi >= 0) {
            const scale = properties[ri].type.includes("char") || properties[ri].type.includes("int8") ? 1 / 255 : 1;
            colors[i * 3] = values[ri] * scale;
            colors[i * 3 + 1] = values[gi] * scale;
            colors[i * 3 + 2] = values[bi] * scale;
        } else if (fromSplatDc) {
            for (let channel = 0; channel < 3; channel++) {
                colors[i * 3 + channel] = Math.min(1, Math.max(0, 0.5 + SH_C0 * values[dci[channel]]));
            }
        }
    };

    if (format === "ascii") {
        const body = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(bodyStart));
        const rows = body.split(/\r?\n/);
        let read = 0;
        for (const row of rows) {
            if (read >= count) break;
            const trimmed = row.trim();
            if (!trimmed) continue;
            const values = trimmed.split(/\s+/).map(Number);
            if (values.length < properties.length || values.some((value) => Number.isNaN(value))) throw new Error(`PLY 解析失败：第 ${read + 1} 个顶点数据畸形`);
            writePoint(values);
            read++;
        }
        if (read < count) throw new Error(`PLY 解析失败：声明 ${vertexCount} 个顶点，实际只读到 ${read} 个`);
    } else if (format === "binary_little_endian") {
        const stride = properties.reduce((sum, property) => sum + (PLY_TYPE_SIZES[property.type] ?? 4), 0);
        const offsets: number[] = [];
        let offset = 0;
        for (const property of properties) {
            offsets.push(offset);
            offset += PLY_TYPE_SIZES[property.type] ?? 4;
        }
        const view = new DataView(data, bodyStart);
        if (view.byteLength < stride * count) throw new Error("PLY 解析失败：二进制数据长度不足（文件可能截断）");
        const readValue = (base: number, propertyIndex: number): number => {
            const type = properties[propertyIndex].type;
            const at = base + offsets[propertyIndex];
            switch (type) {
                case "char":
                case "int8":
                    return view.getInt8(at);
                case "uchar":
                case "uint8":
                    return view.getUint8(at);
                case "short":
                case "int16":
                    return view.getInt16(at, true);
                case "ushort":
                case "uint16":
                    return view.getUint16(at, true);
                case "int":
                case "int32":
                    return view.getInt32(at, true);
                case "uint":
                case "uint32":
                    return view.getUint32(at, true);
                case "double":
                case "float64":
                    return view.getFloat64(at, true);
                default:
                    return view.getFloat32(at, true);
            }
        };
        for (let i = 0; i < count; i++) {
            const base = i * stride;
            writePoint(properties.map((_, propertyIndex) => readValue(base, propertyIndex)));
        }
    } else {
        throw new Error(`PLY 解析失败：不支持的格式 ${format || "（未声明）"}（只支持 ascii / binary_little_endian）`);
    }
    if (kept === 0) throw new Error(`PLY 解析失败：${count} 个顶点全部因 opacity 过低被过滤，没有可渲染的点`);
    return {
        positions: kept === count ? positions : positions.slice(0, kept * 3),
        colors: kept === count ? colors : colors.slice(0, kept * 3),
        count: kept,
        fromSplatDc,
        droppedLowOpacity,
    };
}
