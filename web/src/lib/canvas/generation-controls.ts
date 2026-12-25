import type { GenerationTaskRecord } from "@/stores/use-generation-task-store";

// Live generation controls registered by the canvas page while it is mounted.
// The task center overlay consumes them to cancel or retry a task without owning
// the generation machinery (request registry, node updates) itself.
export type GenerationControls = {
    cancel: (taskId: string) => void;
    retry: (task: GenerationTaskRecord) => void;
    /** B3：用户填入已核实的上游 ID 后只续查，不新建创建请求。 */
    resumeUnknown?: (task: GenerationTaskRecord, upstreamTaskId: string) => void;
};

let controls: GenerationControls | null = null;

export function registerGenerationControls(next: GenerationControls | null) {
    controls = next;
}

export function getGenerationControls() {
    return controls;
}
