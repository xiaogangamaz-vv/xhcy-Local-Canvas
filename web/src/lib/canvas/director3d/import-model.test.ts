// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { DIRECTOR_MODEL_MAX_BYTES, MODEL_LOAD_FAILED_COLOR, detectModelFormatByHeader, detectModelFormatByName, findExternalGltfReferences, modelPlaceholderColor, parsePlyPointCloud, validateModelFile } from "./import-model";
import { depthToLineArt } from "./render-passes";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("model format detection", () => {
    test("by extension", () => {
        expect(detectModelFormatByName("a.GLB")).toBe("glb");
        expect(detectModelFormatByName("a.gltf")).toBe("gltf");
        expect(detectModelFormatByName("a.obj")).toBe("obj");
        expect(detectModelFormatByName("a.ply")).toBe("ply-splat");
        expect(detectModelFormatByName("a.fbx")).toBeNull();
    });
    test("by header magic", () => {
        expect(detectModelFormatByHeader(bytes("glTF\x02\x00\x00\x00"))).toBe("glb");
        expect(detectModelFormatByHeader(bytes("ply\nformat ascii 1.0\n"))).toBe("ply-splat");
        expect(detectModelFormatByHeader(bytes(' {"asset":{}}'))).toBe("gltf");
        expect(detectModelFormatByHeader(bytes("# comment\nv 0 0 0\n"))).toBe("obj");
        expect(detectModelFormatByHeader(bytes("\x00\x01\x02"))).toBeNull();
    });
    test("validation rejects empty/oversize/unsupported/mismatch with codes", () => {
        expect(() => validateModelFile({ name: "a.glb", size: 0 })).toThrow("空文件");
        expect(() => validateModelFile({ name: "a.glb", size: DIRECTOR_MODEL_MAX_BYTES + 1 })).toThrow("50MB");
        expect(() => validateModelFile({ name: "a.fbx", size: 10 })).toThrow("不支持");
        expect(() => validateModelFile({ name: "a.glb", size: 10 }, bytes("ply\nformat ascii 1.0"))).toThrow("文件头");
        expect(() => validateModelFile({ name: "a.glb", size: 10 }, bytes("not a glb at all"))).toThrow("glTF");
    });
    test("oversize message carries exact bytes so 50MB+1 does not read as 50.0MB over 50MB", () => {
        expect(() => validateModelFile({ name: "oversize.glb", size: DIRECTOR_MODEL_MAX_BYTES + 1 })).toThrow(`${DIRECTOR_MODEL_MAX_BYTES + 1} 字节`);
        expect(() => validateModelFile({ name: "oversize.glb", size: DIRECTOR_MODEL_MAX_BYTES + 1 })).toThrow(`上限 50MB（${DIRECTOR_MODEL_MAX_BYTES} 字节）`);
    });
    test("external gltf references are detected before load; data URIs are self-contained", () => {
        const external = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ uri: "missing-external.bin", byteLength: 10 }], images: [{ uri: "textures/skin.png" }, { uri: "data:image/png;base64,AAAA" }] });
        expect(findExternalGltfReferences(bytes(external).buffer as ArrayBuffer, "gltf")).toEqual(["missing-external.bin", "textures/skin.png"]);
        const embedded = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ uri: "data:application/octet-stream;base64,AAAA", byteLength: 3 }] });
        expect(findExternalGltfReferences(bytes(embedded).buffer as ArrayBuffer, "gltf")).toEqual([]);
        // 畸形 JSON 不在此下结论（交给 GLTFLoader 报错显形）；非 gltf/glb 不检查
        expect(findExternalGltfReferences(bytes("{broken").buffer as ArrayBuffer, "gltf")).toEqual([]);
        expect(findExternalGltfReferences(bytes(external).buffer as ArrayBuffer, "obj")).toEqual([]);
    });
    test("external references inside a glb JSON chunk are detected; embedded BIN buffer is not external", () => {
        const makeGlb = (json: object) => {
            const jsonBytes = bytes(JSON.stringify(json));
            const padded = Math.ceil(jsonBytes.length / 4) * 4;
            const data = new Uint8Array(20 + padded);
            const view = new DataView(data.buffer);
            view.setUint32(0, 0x46546c67, true);
            view.setUint32(4, 2, true);
            view.setUint32(8, data.length, true);
            view.setUint32(12, padded, true);
            view.setUint32(16, 0x4e4f534a, true);
            data.fill(0x20, 20);
            data.set(jsonBytes, 20);
            return data.buffer as ArrayBuffer;
        };
        expect(findExternalGltfReferences(makeGlb({ asset: { version: "2.0" }, buffers: [{ byteLength: 10 }], images: [{ uri: "https://example.com/skin.png" }] }), "glb")).toEqual(["https://example.com/skin.png"]);
        expect(findExternalGltfReferences(makeGlb({ asset: { version: "2.0" }, buffers: [{ byteLength: 10 }] }), "glb")).toEqual([]);
    });
    test("failed model placeholder stays red regardless of object color", () => {
        expect(modelPlaceholderColor("#f97316", true)).toBe(MODEL_LOAD_FAILED_COLOR);
        expect(modelPlaceholderColor("#f97316", false)).toBe("#f97316");
    });
    test("gltf and ply carry disclosure warnings", () => {
        expect(validateModelFile({ name: "a.gltf", size: 10 }).warnings.join()).toContain("glb");
        expect(validateModelFile({ name: "a.ply", size: 10 }).warnings.join()).toContain("点云");
        expect(validateModelFile({ name: "a.glb", size: 10 }, bytes("glTF....")).warnings).toEqual([]);
    });
});

describe("parsePlyPointCloud", () => {
    test("ascii ply with rgb", () => {
        const ply = ["ply", "format ascii 1.0", "element vertex 2", "property float x", "property float y", "property float z", "property uchar red", "property uchar green", "property uchar blue", "end_header", "0 1 2 255 0 0", "3 4 5 0 255 0"].join("\n");
        const cloud = parsePlyPointCloud(new TextEncoder().encode(ply).buffer as ArrayBuffer);
        expect(cloud.count).toBe(2);
        expect([...cloud.positions]).toEqual([0, 1, 2, 3, 4, 5]);
        expect(cloud.colors[0]).toBe(1);
        expect(cloud.colors[4]).toBe(1);
        expect(cloud.fromSplatDc).toBe(false);
    });
    test("binary splat ply converts f_dc to color", () => {
        const header = ["ply", "format binary_little_endian 1.0", "element vertex 1", "property float x", "property float y", "property float z", "property float f_dc_0", "property float f_dc_1", "property float f_dc_2", "end_header", ""].join("\n");
        const body = new Float32Array([1, 2, 3, 0, 0, 0]);
        const data = new Uint8Array(header.length + body.byteLength);
        data.set(new TextEncoder().encode(header));
        data.set(new Uint8Array(body.buffer), header.length);
        const cloud = parsePlyPointCloud(data.buffer as ArrayBuffer);
        expect(cloud.count).toBe(1);
        expect([...cloud.positions]).toEqual([1, 2, 3]);
        expect(cloud.colors[0]).toBeCloseTo(0.5);
        expect(cloud.fromSplatDc).toBe(true);
    });
    test("malformed ply throws visibly", () => {
        expect(() => parsePlyPointCloud(new TextEncoder().encode("not ply").buffer as ArrayBuffer)).toThrow("PLY");
        const truncated = ["ply", "format ascii 1.0", "element vertex 3", "property float x", "property float y", "property float z", "end_header", "0 0 0"].join("\n");
        expect(() => parsePlyPointCloud(new TextEncoder().encode(truncated).buffer as ArrayBuffer)).toThrow("实际只读到");
    });
});

describe("depthToLineArt", () => {
    test("flat depth gives white, step edge gives black line", () => {
        const width = 8;
        const height = 8;
        const flat = new Uint8ClampedArray(width * height * 4).fill(128);
        expect([...depthToLineArt(flat, width, height)].every((value) => value === 255)).toBe(true);
        const stepped = new Uint8ClampedArray(width * height * 4);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const index = (y * width + x) * 4;
                const value = x < 4 ? 30 : 220;
                stepped[index] = stepped[index + 1] = stepped[index + 2] = value;
                stepped[index + 3] = 255;
            }
        }
        const line = depthToLineArt(stepped, width, height);
        const blackAt = (x: number, y: number) => line[(y * width + x) * 4] === 0;
        expect(blackAt(3, 4) || blackAt(4, 4)).toBe(true);
        expect(blackAt(0, 4)).toBe(false);
        expect(blackAt(7, 4)).toBe(false);
    });
});

describe("ply splat opacity filtering", () => {
    const splatPly = (rows: string[]) =>
        [
            "ply",
            "format ascii 1.0",
            `element vertex ${rows.length}`,
            "property float x",
            "property float y",
            "property float z",
            "property float f_dc_0",
            "property float f_dc_1",
            "property float f_dc_2",
            "property float opacity",
            "end_header",
            ...rows,
        ].join("\n");

    test("low-opacity floaters are dropped and counted, opaque points kept", () => {
        // opacity 是 logit：2 → sigmoid≈0.88 保留；-6 → ≈0.002 过滤。
        const cloud = parsePlyPointCloud(bytes(splatPly(["0 0 0 0 0 0 2", "9 9 9 0 0 0 -6", "1 0 0 0 0 0 0"])).buffer as ArrayBuffer);
        expect(cloud.count).toBe(2);
        expect(cloud.droppedLowOpacity).toBe(1);
        expect([...cloud.positions]).toEqual([0, 0, 0, 1, 0, 0]);
    });

    test("all points filtered out fails visibly instead of an empty cloud", () => {
        expect(() => parsePlyPointCloud(bytes(splatPly(["0 0 0 0 0 0 -9"])).buffer as ArrayBuffer)).toThrow("全部因 opacity 过低被过滤");
    });
});
