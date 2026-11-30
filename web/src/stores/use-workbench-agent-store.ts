import { create } from "zustand";

import { useGenerationTaskStore, type GenerationTaskStatus } from "@/stores/use-generation-task-store";

// The Agent panel dispatches commands through this store to set workbench prompts and optionally start generation.
// The panel writes model, quality, size, count, and other options to use-config-store, which workbench pages read directly.
// Prompt and run are sent here; pages identify new commands by nonce and call clear after consuming them.
// Task records live in use-generation-task-store so the task center and generation_get_status share one source;
// this store only keeps the command channel and forwards task updates to that store.

export type WorkbenchCommand = {
    nonce: number;
    taskId?: string;
    prompt?: string;
    run: boolean;
};

export type WorkbenchTaskPatch = {
    status?: Extract<GenerationTaskStatus, "queued" | "running" | "succeeded" | "failed">;
    successCount?: number;
    failCount?: number;
    error?: string;
};

type WorkbenchAgentStore = {
    imageCommand: WorkbenchCommand | null;
    videoCommand: WorkbenchCommand | null;
    dispatchImage: (command: Omit<WorkbenchCommand, "nonce" | "taskId">) => string | undefined;
    dispatchVideo: (command: Omit<WorkbenchCommand, "nonce" | "taskId">) => string | undefined;
    updateTask: (id: string, patch: WorkbenchTaskPatch) => void;
    clearImageCommand: () => void;
    clearVideoCommand: () => void;
};

let nonce = 0;
const nextNonce = () => (nonce += 1);

export const useWorkbenchAgentStore = create<WorkbenchAgentStore>((set) => ({
    imageCommand: null,
    videoCommand: null,
    dispatchImage: (command) => {
        const commandNonce = nextNonce();
        const task = command.run ? useGenerationTaskStore.getState().startTask({ source: "image-workbench", kind: "image", promptSummary: command.prompt, status: "queued" }) : undefined;
        set({ imageCommand: { ...command, nonce: commandNonce, taskId: task?.id } });
        return task?.id;
    },
    dispatchVideo: (command) => {
        const commandNonce = nextNonce();
        const task = command.run ? useGenerationTaskStore.getState().startTask({ source: "video-workbench", kind: "video", promptSummary: command.prompt, status: "queued" }) : undefined;
        set({ videoCommand: { ...command, nonce: commandNonce, taskId: task?.id } });
        return task?.id;
    },
    updateTask: (id, patch) => {
        const taskStore = useGenerationTaskStore.getState();
        const { status, ...rest } = patch;
        if (status === "succeeded" || status === "failed") taskStore.finishTask(id, { status, ...rest });
        else taskStore.upsertTask({ id, ...(status ? { status } : {}), ...rest });
    },
    clearImageCommand: () => set({ imageCommand: null }),
    clearVideoCommand: () => set({ videoCommand: null }),
}));
