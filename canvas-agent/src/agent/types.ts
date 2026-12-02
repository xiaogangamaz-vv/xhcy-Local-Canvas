/** Agent 向网页广播事件的函数类型。 */
export type AgentEmit = (type: string, payload: unknown) => void;

/** 内部截图附件的 kind 标记值：面板每回合自动截的画布视图截图，仅供模型在本轮内观看，不登记落图、不落成画布节点。 */
export const CANVAS_VIEW_ATTACHMENT_KIND = "canvas-view";

/** 用户随当前 Agent 消息上传的附件；kind 为内部标记（见 CANVAS_VIEW_ATTACHMENT_KIND），无标记即普通用户附件。 */
export type AgentAttachment = { id?: string; name?: string; type?: string; size?: number; width?: number; height?: number; dataUrl?: string; kind?: string };

/** 用户消息在历史记录中展示所需的附件信息。 */
export type AgentAttachmentDisplay = { id: string; name: string; type?: string; size?: number; width?: number; height?: number; url: string };

/** 用户消息引用的画布素材。 */
export type AgentCanvasReference = { nodeId: string; label: string; title: string; kind: "image" | "video" | "audio" | "text"; previewUrl?: string; text?: string };

/** 用户消息调用的 Codex Skill。 */
export type AgentSkillReference = { name: string; path: string; displayName?: string };

/** 独立于 Codex 原生线程历史保存的用户消息展示元数据。 */
export type AgentMessageMetadata = { attachments?: AgentAttachmentDisplay[]; canvasReferences?: AgentCanvasReference[]; skill?: AgentSkillReference };

/** Codex 文件、命令和网络权限模式。 */
export type AgentPermissionMode = "request" | "automatic" | "full";
