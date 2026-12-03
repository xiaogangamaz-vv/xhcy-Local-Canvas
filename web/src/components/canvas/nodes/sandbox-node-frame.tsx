import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { buildSandboxInitMessage, buildSandboxPropsMessage, buildSandboxSrcDoc, handleSandboxGuestMessage, SANDBOX_IFRAME_SANDBOX_ATTR, type SandboxIntentHost } from "@/lib/canvas/plugin-sandbox-bridge";
import type { CanvasNodeContext } from "@/types/canvas-plugin";

/**
 * B2 沙箱节点渲染框：把插件的 sandboxHtml 装进 srcDoc iframe（sandbox 只给脚本权限、
 * 无 allow-same-origin，文档内 CSP 禁一切外连），宿主经 plugin-sandbox-bridge 协议
 * 下发 init/props、接收并校验 guest 的 intent 意图后才执行画布变更。
 * 消息来源校验：只处理 event.source 恰为本 iframe contentWindow 的消息，其余一律忽略。
 */
export function SandboxNodeFrame({ ctx, sandboxHtml }: { ctx: CanvasNodeContext; sandboxHtml: string }) {
    const { t, i18n } = useTranslation();
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const [loaded, setLoaded] = useState(false);
    const srcDoc = useMemo(() => buildSandboxSrcDoc(sandboxHtml), [sandboxHtml]);
    const { node, theme, isSelected } = ctx;

    // 意图执行面绑定到本节点的插件上下文：updateMetadata/applyOps 走既有受控路径，
    // requestSize 经 ctx.updateNode 改高度（桥层已夹取）。
    const hostRef = useRef<SandboxIntentHost | null>(null);
    hostRef.current = {
        updateMetadata: (patch) => ctx.updateMetadata(patch),
        applyOps: (ops) => ctx.applyOps(ops),
        requestSize: (height) => ctx.updateNode({ height }),
    };

    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            const frame = iframeRef.current;
            if (!frame || event.source !== frame.contentWindow) return;
            const result = handleSandboxGuestMessage(event.data, hostRef.current!);
            if (!result.ok) console.warn(`[plugin-sandbox] rejected guest message from node ${node.id}: ${result.reason}`);
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, [node.id]);

    // 主题/语言变化重发 init（桥脚本据此刷新 CSS 变量），节点数据/选中态变化重发 props。
    useEffect(() => {
        if (!loaded) return;
        iframeRef.current?.contentWindow?.postMessage(buildSandboxInitMessage(node.id, theme, i18n.language), "*");
    }, [loaded, node.id, theme, i18n.language]);

    useEffect(() => {
        if (!loaded) return;
        iframeRef.current?.contentWindow?.postMessage(buildSandboxPropsMessage(node, isSelected), "*");
    }, [loaded, node, isSelected]);

    return (
        <iframe
            ref={iframeRef}
            title={t("canvas.plugins.sandboxFrameTitle")}
            sandbox={SANDBOX_IFRAME_SANDBOX_ATTR}
            srcDoc={srcDoc}
            onLoad={() => setLoaded(true)}
            className="block h-full w-full border-0"
            style={{ background: "transparent" }}
        />
    );
}
