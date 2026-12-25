import { unzipSync, zipSync } from "fflate";

type ZipFile = {
    name: string;
    data: BlobPart;
};

export async function createZip(files: ZipFile[]) {
    // B5：重复路径不得静默覆盖（Object.fromEntries 会吞掉先写文件），打包前显形拒绝。
    const seen = new Set<string>();
    for (const file of files) {
        if (seen.has(file.name)) throw new Error(`ZIP 内存在重复路径：${file.name}，已取消打包，避免静默覆盖`);
        seen.add(file.name);
    }
    const entries = await Promise.all(
        files.map(async (file) => {
            const data = new Uint8Array(await new Blob([file.data]).arrayBuffer());
            return [file.name, data] as const;
        }),
    );
    return new Blob([zipSync(Object.fromEntries(entries), { level: 0 })], { type: "application/zip" });
}

export async function readZip(file: Blob) {
    const entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
    return new Map(Object.entries(entries).map(([name, data]) => [name, new Blob([data])]));
}
