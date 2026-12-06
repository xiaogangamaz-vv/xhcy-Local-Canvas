import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { Artifact, RunManifest } from "./types.js";

/** 内容寻址哈希：同一源图 + 同阶段 + 同参数 → 同一产物，跨运行命中缓存。 */
export function artifactHash(stageId: string, params: Record<string, unknown>, sourceHashes: string[]): string {
  const material = JSON.stringify({ stageId, params, sourceHashes: [...sourceHashes].sort() });
  return crypto.createHash("sha256").update(material).digest("hex").slice(0, 24);
}

export function payloadHash(payload: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(payload ?? null)).digest("hex").slice(0, 24);
}

/**
 * 文件型产物仓库 + 运行清单存储（试点实现）。
 * 产物按 hash 落 artifacts/<hash>.json；运行清单落 runs/<runId>.json，
 * 每步状态迁移后立即落盘——这是「杀进程可恢复」的地基：
 * 新进程只需按 runId 读回 manifest 即可从断点续跑。
 */
export class WorkflowStore {
  readonly artifactsDir: string;
  readonly runsDir: string;

  constructor(readonly rootDir: string) {
    this.artifactsDir = path.join(rootDir, "artifacts");
    this.runsDir = path.join(rootDir, "runs");
    fs.mkdirSync(this.artifactsDir, { recursive: true });
    fs.mkdirSync(this.runsDir, { recursive: true });
  }

  saveArtifact(artifact: Artifact): void {
    fs.writeFileSync(path.join(this.artifactsDir, `${artifact.hash}.json`), JSON.stringify(artifact, null, 2));
  }

  findArtifactByHash(hash: string): Artifact | undefined {
    const file = path.join(this.artifactsDir, `${hash}.json`);
    if (!fs.existsSync(file)) return undefined;
    return JSON.parse(fs.readFileSync(file, "utf8")) as Artifact;
  }

  saveRun(run: RunManifest): void {
    run.updatedAt = Date.now();
    fs.writeFileSync(path.join(this.runsDir, `${run.runId}.json`), JSON.stringify(run, null, 2));
  }

  loadRun(runId: string): RunManifest {
    const file = path.join(this.runsDir, `${runId}.json`);
    if (!fs.existsSync(file)) throw new Error(`运行清单不存在：${runId}`);
    return JSON.parse(fs.readFileSync(file, "utf8")) as RunManifest;
  }
}
