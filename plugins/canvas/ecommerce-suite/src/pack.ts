// 纯前端打包：不依赖任何库，用 store 模式（不压缩）生成 zip。
// 图片本身已是 PNG/WebP，再压缩意义不大，换来的是零依赖、离线可用。
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(bytes: Uint8Array): number {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function dosTimestamp(date = new Date()) {
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
    const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { time, date: day };
}

export type ZipEntry = { name: string; data: Uint8Array };

/** 生成 zip Blob（UTF-8 文件名，Windows/macOS 解压都不乱码）。 */
export function createZip(entries: ZipEntry[]): Blob {
    const encoder = new TextEncoder();
    const parts: ArrayBuffer[] = [];
    const central: Uint8Array[] = [];
    const { time, date } = dosTimestamp();
    let offset = 0;

    for (const entry of entries) {
        const nameBytes = encoder.encode(entry.name);
        const crc = crc32(entry.data);
        const size = entry.data.length;

        const local = new Uint8Array(30 + nameBytes.length);
        const lv = new DataView(local.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x0800, true); // UTF-8 文件名
        lv.setUint16(8, 0, true); // store
        lv.setUint16(10, time, true);
        lv.setUint16(12, date, true);
        lv.setUint32(14, crc, true);
        lv.setUint32(18, size, true);
        lv.setUint32(22, size, true);
        lv.setUint16(26, nameBytes.length, true);
        lv.setUint16(28, 0, true);
        local.set(nameBytes, 30);

        parts.push(local.buffer as ArrayBuffer, entry.data.buffer as ArrayBuffer);

        const cen = new Uint8Array(46 + nameBytes.length);
        const cv = new DataView(cen.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, 0, true);
        cv.setUint16(12, time, true);
        cv.setUint16(14, date, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, size, true);
        cv.setUint32(24, size, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint32(42, offset, true);
        cen.set(nameBytes, 46);
        central.push(cen);

        offset += local.length + size;
    }

    const centralSize = central.reduce((sum, item) => sum + item.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    const centralBuffers = central.map((item) => item.buffer as ArrayBuffer);
    return new Blob([...parts, ...centralBuffers, eocd.buffer as ArrayBuffer], { type: "application/zip" });
}

/** 把 dataURL 或 http 地址的图片取成字节。 */
export async function fetchImageBytes(url: string): Promise<Uint8Array> {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`取图失败 (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
}

export function textBytes(text: string): Uint8Array {
    return new TextEncoder().encode(text);
}

/** 规范文件名：01_hero.png。中文角色名保不住时退回 shot，对照表写在说明里。 */
export function imageName(index: number, role?: string): string {
    const slug = (role || "shot")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 24);
    return `${String(index).padStart(2, "0")}_${slug || "shot"}.png`;
}

export function downloadBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function safeFileBase(name: string): string {
    const cleaned = (name || "product").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 40);
    return cleaned || "product";
}
