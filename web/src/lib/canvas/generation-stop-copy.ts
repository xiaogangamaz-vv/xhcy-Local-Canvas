// Stop/cancel copy selection for generation tasks, shared by the node panel stop
// confirmation (use-generation-dispatch) and the task center cancel button
// (generation-task-panel) so both surfaces state the same consequences.
//
// Two phases, two honest descriptions:
// - queued: nothing was submitted upstream yet, cancelling dequeues immediately
//   and costs nothing, but the queue position is not kept.
// - running: only the local wait is interrupted; the upstream job may keep
//   running and charging (video gets a cancel notification, not a guarantee).
// Anything unknown falls back to the running copy: never promise "no charge"
// for a task whose state we could not confirm.

export type GenerationStopPhase = "queued" | "running";

export type GenerationStopCopyKeys = {
    title: string;
    description: string;
    ok: string;
    cancel: string;
};

/**
 * Collapse the statuses of the tasks bound to a stop target into one phase:
 * any running task makes the whole stop a running stop; only-queued stays
 * queued; no recognizable active task falls back to running (honest default).
 */
export function resolveGenerationStopPhase(statuses: readonly (string | null | undefined)[]): GenerationStopPhase {
    if (statuses.some((status) => status === "running")) return "running";
    if (statuses.some((status) => status === "queued")) return "queued";
    return "running";
}

/**
 * i18n keys for the stop confirmation dialog. `kind` is accepted so callers can
 * pass the task kind through, but the running description already covers both
 * cases (non-video may keep charging; video is notified without guarantee),
 * so kind does not change the selected keys today.
 */
export function generationStopCopyKeys(input: { phase?: string | null; kind?: string | null }): GenerationStopCopyKeys {
    return {
        title: "canvas.projectPage.stopTitle",
        description: input.phase === "queued" ? "canvas.projectPage.stopQueuedDescription" : "canvas.projectPage.stopRunningDescription",
        ok: "canvas.projectPage.stop",
        cancel: "canvas.projectPage.continue",
    };
}

/**
 * i18n key for the note recorded on a cancelled task (and shown on its loading
 * image/text slots), or null when no note should be recorded:
 * - queued: never submitted, so the note says no generation was started and
 *   nothing is charged — the upstream-billing note would be false here.
 * - running non-video: local wait interrupted, upstream may still charge.
 * - running video: a cancel notification is sent upstream; no billing note.
 * Callers that must always label a slot fall back to the upstream note
 * themselves when this returns null for an unknown state.
 */
export function generationCanceledNoteKey(input: { status?: string | null; kind?: string | null }): string | null {
    if (input.status === "queued") return "canvas.generation.canceledQueuedNote";
    if (input.status === "running" && input.kind !== "video") return "canvas.generation.canceledUpstreamNote";
    return null;
}
