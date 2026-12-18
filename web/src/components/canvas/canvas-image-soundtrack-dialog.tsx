import { useState } from "react";
import { App, Button, Modal } from "antd";
import { Copy, LoaderCircle, Music2 } from "lucide-react";
import { nanoid } from "nanoid";
import { useTranslation } from "react-i18next";

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { canvasThemes } from "@/lib/canvas-theme";
import { NODE_STATUS_SUCCESS } from "@/lib/canvas/canvas-generation-helpers";
import { buildSoundtrackInstruction, formatSoundtrackText, parseSoundtrackPrompt, type SoundtrackPrompt } from "@/lib/canvas/image-soundtrack";
import { requestImageQuestion } from "@/services/api/image";
import { getMediaBlob } from "@/services/file-storage";
import { useAgentStore } from "@/stores/use-agent-store";
import { resolveModelForCapability, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

type CanvasImageSoundtrackDialogProps = {
    node: CanvasNodeData;
    open: boolean;
    onClose: () => void;
};

/**
 * 看图配乐（第五批泳道E）：图片节点入口 → 既有文本通道（带图）生成结构化配乐
 * 提示词（风格/乐器/节奏/BPM）→ 落文本节点 + 音频节点连线。平台暂无音乐生成
 * 模型：音频节点为空节点明示门控，提示词可复制去外部生成，不冒充已生成音乐。
 * LLM 解析严格（image-soundtrack），畸形整单显形不落节点。
 */
export function CanvasImageSoundtrackDialog({ node, open, onClose }: CanvasImageSoundtrackDialogProps) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const [running, setRunning] = useState(false);
    const [result, setResult] = useState<SoundtrackPrompt | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [created, setCreated] = useState(false);

    const imageUrl = async (): Promise<string> => {
        const content = node.metadata?.content || "";
        if (content.startsWith("data:") || /^https?:/i.test(content)) return content;
        const blob = node.metadata?.storageKey ? await getMediaBlob(node.metadata.storageKey).catch(() => null) : null;
        if (!blob) throw new Error(t("canvas.node.mediaSourceMissing"));
        return await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error(t("canvas.node.mediaSourceMissing")));
            reader.readAsDataURL(blob);
        });
    };

    const generate = async () => {
        if (running) return;
        setRunning(true);
        setError(null);
        setResult(null);
        setCreated(false);
        try {
            const textConfig = { ...effectiveConfig, model: resolveModelForCapability(effectiveConfig, undefined, "text") };
            if (!isAiConfigReady(textConfig, textConfig.model)) throw new Error(t("canvas.promptPanel.assistTextModelNotReady"));
            const url = await imageUrl();
            const answer = await requestImageQuestion(
                textConfig,
                [
                    {
                        role: "user",
                        content: [
                            { type: "text", text: buildSoundtrackInstruction() },
                            { type: "image_url", image_url: { url } },
                        ],
                    },
                ],
                () => undefined,
            );
            setResult(parseSoundtrackPrompt(answer));
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setRunning(false);
        }
    };

    const createNodes = () => {
        if (!result || created) return;
        const applyOps = useAgentStore.getState().canvasContext?.applyOps;
        if (!applyOps) {
            setError(t("canvas.dubbing.bridgeMissing"));
            return;
        }
        const text = formatSoundtrackText(result, {
            style: t("canvas.soundtrack.style"),
            instruments: t("canvas.soundtrack.instruments"),
            tempo: t("canvas.soundtrack.tempo"),
            bpm: t("canvas.soundtrack.bpm"),
            prompt: t("canvas.soundtrack.prompt"),
            gatedNote: t("canvas.soundtrack.gatedNote"),
        });
        const gap = 96;
        const textSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
        const audioSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
        const centerY = node.position.y + node.height / 2;
        const textId = nanoid();
        const audioId = nanoid();
        const textX = node.position.x + node.width + gap;
        const audioX = textX + textSpec.width + gap;
        const snapshot = applyOps([
            {
                type: "add_node",
                id: textId,
                nodeType: CanvasNodeType.Text,
                title: t("canvas.soundtrack.textTitle"),
                position: { x: textX, y: centerY - textSpec.height / 2 },
                width: textSpec.width,
                height: textSpec.height,
                metadata: { content: text, prompt: text, status: NODE_STATUS_SUCCESS, fontSize: 14 },
            },
            {
                type: "add_node",
                id: audioId,
                nodeType: CanvasNodeType.Audio,
                title: t("canvas.soundtrack.audioTitle"),
                position: { x: audioX, y: centerY - audioSpec.height / 2 },
                width: audioSpec.width,
                height: audioSpec.height,
                // 空音频节点：prompt 存配乐提示词供音乐模型上线后复用；面上空状态明示无音乐模型。
                metadata: { prompt: result.prompt },
            },
            { type: "connect_nodes", fromNodeId: node.id, toNodeId: textId },
            { type: "connect_nodes", fromNodeId: textId, toNodeId: audioId },
            { type: "select_nodes", ids: [textId, audioId] },
        ]);
        if (!snapshot.receipt || snapshot.receipt.failed.length) {
            setError(t("canvas.soundtrack.createFailed"));
            return;
        }
        setCreated(true);
        message.success(t("canvas.soundtrack.created"));
    };

    return (
        <Modal
            title={
                <span className="flex items-center gap-2">
                    <Music2 className="size-4" />
                    {t("canvas.soundtrack.title")}
                </span>
            }
            open={open}
            centered
            width={560}
            onCancel={() => {
                if (!running) onClose();
            }}
            closable={!running}
            maskClosable={!running}
            destroyOnHidden
            footer={
                <div className="flex items-center justify-end gap-2">
                    <Button onClick={onClose} disabled={running}>
                        {t("canvas.dubbing.close")}
                    </Button>
                    {result ? (
                        <>
                            <Button
                                icon={<Copy className="size-3.5" />}
                                onClick={() => {
                                    void navigator.clipboard.writeText(result.prompt).then(
                                        () => message.success(t("canvas.soundtrack.copied")),
                                        (err: unknown) => message.error(err instanceof Error ? err.message : String(err)),
                                    );
                                }}
                            >
                                {t("canvas.soundtrack.copyPrompt")}
                            </Button>
                            <Button type="primary" disabled={created} onClick={createNodes}>
                                {t("canvas.soundtrack.createNodes")}
                            </Button>
                        </>
                    ) : (
                        <Button type="primary" icon={running ? <LoaderCircle className="size-3.5 animate-spin" /> : <Music2 className="size-3.5" />} disabled={running} onClick={() => void generate()}>
                            {t("canvas.soundtrack.generate")}
                        </Button>
                    )}
                </div>
            }
        >
            <div data-canvas-no-zoom className="space-y-4 pt-2" style={{ color: theme.node.text }}>
                <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                    {t("canvas.soundtrack.hint")}
                </div>
                {result ? (
                    <div className="space-y-1.5 rounded-xl px-3 py-2.5 text-sm leading-6" style={{ background: theme.node.fill }}>
                        <div>
                            {t("canvas.soundtrack.style")}：{result.style}
                        </div>
                        <div>
                            {t("canvas.soundtrack.instruments")}：{result.instruments.join("、")}
                        </div>
                        <div>
                            {t("canvas.soundtrack.tempo")}：{result.tempo}（{result.bpm} {t("canvas.soundtrack.bpm")}）
                        </div>
                        <div>
                            {t("canvas.soundtrack.prompt")}：{result.prompt}
                        </div>
                    </div>
                ) : null}
                {error ? (
                    <div className="text-xs leading-5" style={{ color: theme.error.strong }}>
                        {error}
                    </div>
                ) : null}
                <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                    {t("canvas.audioUnlock.soundtrackGatedNote", {
                        defaultValue: "候选核查（2026-12-18）：平台无明确音乐生成契约；pixverse-vibemv-agent 是把已有音频做成音乐视频、pixverse-sound-effect 是给视频配音效，都不能生成配乐。音乐继续门控：先落配乐提示词，复制去外部生成后上传回音频节点。",
                    })}
                </div>
            </div>
        </Modal>
    );
}
