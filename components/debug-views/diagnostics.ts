import type { DebugRenderPlan } from "./debug-render-plan"

/** JSON-safe description of requested auxiliary targets. No renderer or GPU readback. */
export function inspectDebugPlan(plan: DebugRenderPlan, maxAttachments?: number) {
  if (maxAttachments !== undefined && (!Number.isSafeInteger(maxAttachments) || maxAttachments < 0)) {
    throw new RangeError("maxAttachments must be a nonnegative integer")
  }

  const attachments = [...plan.sceneTextureTypes, ...plan.materialDetailTextureTypes]
    .map(({ name }) => name)
  return {
    version: 1 as const,
    visible: plan.views.map(view => view.label),
    pipeline: plan.pipelineViews.map(view => view.label),
    attachments,
    overBudget: maxAttachments !== undefined && attachments.length > maxAttachments,
  }
}
