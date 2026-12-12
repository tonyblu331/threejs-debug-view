import { UnsignedByteType, type Texture, type TextureDataType } from "three"
import type { DebugView, DebugViewSource } from "./debug-views-tsl/compositor"
import type {
  MaterialDetailOutputs,
  SceneDebugOutputs,
} from "./debug-views-tsl/default-debug-nodes"
import {
  isResolvedDebugViewLayout,
  resolveDebugViewLayout,
  type DebugViewLayout,
  type ResolvedDebugViewLayout,
} from "./debug-view-layout"
import { getDefaultDebugViewSource, selectPipelineViews } from "./debug-view-selection"

export interface DebugTextureTypeOverride {
  name: string
  type: TextureDataType
}

export interface TextureTypedDebugPass {
  getTexture(name: string): Texture
}

export interface DebugRenderPlan {
  views: DebugView[]
  pipelineViews: DebugView[]
  activePipelineView: number
  sceneOutputs: SceneDebugOutputs
  materialDetailOutputs: MaterialDetailOutputs
  usesMaterialDetailPass: boolean
  usesWireframePass: boolean
  usesLightingOnlyPass: boolean
  usesReflectionOnlyPass: boolean
  usesOverdrawPass: boolean
  usesLightComplexityPass: boolean
  usesShaderCostPass: boolean
  sceneTextureTypes: DebugTextureTypeOverride[]
  materialDetailTextureTypes: DebugTextureTypeOverride[]
}

export function createDebugRenderPlan(
  views: readonly DebugView[],
  activeView: number,
  layout: DebugViewLayout | ResolvedDebugViewLayout,
  strategy: "reuse" | "visible" = "reuse",
  limits?: { maxColorAttachmentBytesPerSample: number; maxColorAttachments: number },
): DebugRenderPlan {
  const selectedViews = selectPipelineViews(views, activeView, layout)
  const { activePipelineView, pipelineViews } = selectRuntimePipelineViews(
    strategy === "visible" ? selectedViews : views,
    selectedViews,
    layout,
  )
  const sceneOutputs: SceneDebugOutputs = {}
  const materialDetailOutputs: MaterialDetailOutputs = {}
  let wireframe = false, lightingOnly = false, reflectionOnly = false
  let overdraw = false, lightComplexity = false, shaderCost = false

  for (const view of pipelineViews) {
    if (view.node) continue

    switch (getDefaultDebugViewSource(view)) {
      case "normalMap":
      case "materialNormal":
        materialDetailOutputs.materialNormal = true
        break
      case "wireframe": wireframe = true; break
      case "lightingOnly": lightingOnly = true; break
      case "reflectionOnly": reflectionOnly = true; break
      case "overdraw": overdraw = true; break
      case "lightComplexity": lightComplexity = true; break
      case "shaderCost": shaderCost = true; break
      case "normal":
        sceneOutputs.normal = true
        break
      case "albedo":
      case "baseColor":
        sceneOutputs.albedo = true
        break
      case "emissive":
        sceneOutputs.emissive = true
        break
      case "roughness":
        (sceneOutputs.material ??= {}).roughness = true
        break
      case "metalness":
      case "metallic":
        (sceneOutputs.material ??= {}).metalness = true
        break
      case "ao":
        (sceneOutputs.material ??= {}).ao = true
        break
      case "opacity":
      case "transparency":
        (sceneOutputs.material ??= {}).opacity = true
        break
    }
  }

  const sceneTextureTypes = getSceneTextureTypes(sceneOutputs)
  // WebGPU accounts for eight bytes per RGBA8Unorm target, including padding.
  // The scene output itself uses RGBA16Float.
  const targets = 1 + sceneTextureTypes.length
  if (limits && (targets > limits.maxColorAttachments || targets * 8 > limits.maxColorAttachmentBytesPerSample)) {
    if (pipelineViews !== selectedViews && strategy === "reuse") {
      return createDebugRenderPlan(views, activeView, layout, "visible", limits)
    }
    throw new RangeError("Debug views exceed WebGPU attachment limits. Reduce the visible pane count.")
  }

  return {
    views: selectedViews,
    pipelineViews,
    activePipelineView,
    sceneOutputs,
    materialDetailOutputs,
    usesMaterialDetailPass: Boolean(materialDetailOutputs.materialNormal),
    usesWireframePass: wireframe,
    usesLightingOnlyPass: lightingOnly,
    usesReflectionOnlyPass: reflectionOnly,
    usesOverdrawPass: overdraw,
    usesLightComplexityPass: lightComplexity,
    usesShaderCostPass: shaderCost,
    sceneTextureTypes,
    materialDetailTextureTypes: getMaterialDetailTextureTypes(materialDetailOutputs),
  }
}

export function applyDebugTextureTypes(
  passNode: TextureTypedDebugPass,
  overrides: readonly DebugTextureTypeOverride[],
) {
  for (const override of overrides) {
    passNode.getTexture(override.name).type = override.type
  }
}

function getSceneTextureTypes(outputs: SceneDebugOutputs): DebugTextureTypeOverride[] {
  const overrides: DebugTextureTypeOverride[] = []

  if (outputs.normal) overrides.push(lowPrecision("normal"))
  if (outputs.albedo) overrides.push(lowPrecision("albedo"))
  if (outputs.emissive) overrides.push(lowPrecision("emissive"))
  if (outputs.material) overrides.push(lowPrecision("material"))

  return overrides
}

function getMaterialDetailTextureTypes(
  outputs: MaterialDetailOutputs,
): DebugTextureTypeOverride[] {
  return outputs.materialNormal ? [lowPrecision("materialNormal")] : []
}

function lowPrecision(name: string): DebugTextureTypeOverride {
  return { name, type: UnsignedByteType }
}

function selectRuntimePipelineViews(
  views: readonly DebugView[],
  selectedViews: DebugView[],
  layout: DebugViewLayout | ResolvedDebugViewLayout,
) {
  if (views.length <= 1 || selectedViews.length !== 1 || isCustomView(selectedViews[0])) {
    return { activePipelineView: 0, pipelineViews: selectedViews }
  }

  const resolvedLayout = isResolvedDebugViewLayout(layout) ? layout : resolveDebugViewLayout(layout)
  if (resolvedLayout.presentation !== "single") {
    return { activePipelineView: 0, pipelineViews: selectedViews }
  }

  const activeSource = getDefaultDebugViewSource(selectedViews[0])
  const group = getReusablePipelineGroup(activeSource)

  if (!group) {
    return { activePipelineView: 0, pipelineViews: selectedViews }
  }

  const pipelineViews = views.filter((view) => {
    if (isCustomView(view)) return false
    return group.has(getDefaultDebugViewSource(view))
  })
  const active = selectedViews[0]
  const activePipelineView = Math.max(0, pipelineViews.indexOf(active))

  return { activePipelineView, pipelineViews }
}

const SCENE_PIPELINE_GROUP = new Set<DebugViewSource>([
  "beauty",
  "normal",
  "depth",
  "albedo",
  "baseColor",
  "emissive",
  "roughness",
  "metalness",
  "metallic",
  "ao",
  "opacity",
  "transparency",
] as const)

const MATERIAL_DETAIL_PIPELINE_GROUP = new Set<DebugViewSource>([
  "materialNormal",
  "normalMap",
] as const)

function getReusablePipelineGroup(source: DebugViewSource) {
  if (SCENE_PIPELINE_GROUP.has(source)) return SCENE_PIPELINE_GROUP
  if (MATERIAL_DETAIL_PIPELINE_GROUP.has(source)) return MATERIAL_DETAIL_PIPELINE_GROUP
  return undefined
}

function isCustomView(view: DebugView | undefined) {
  return Boolean(view?.node)
}
