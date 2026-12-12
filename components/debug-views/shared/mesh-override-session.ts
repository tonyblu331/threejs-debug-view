import type { Object3D, Scene } from "three"
import {
  createSceneGraphRescanScheduler,
  type SceneGraphRescanScheduler,
} from "./scene-graph-cache"

type SceneRoot = Scene | Object3D

export interface MeshOverrideSession<TEntry extends MeshOverrideSessionEntry> {
  prepare: (scene: SceneRoot) => void
  apply: (scene: SceneRoot) => MeshOverrideRestore
  invalidate: () => void
  dispose: () => void
}

export interface MeshOverrideRestore {
  restore: () => void
  readonly replacements: number
}

export interface MeshOverrideSessionEntry {
  parent: unknown | null
}

function materialUnchanged<TEntry extends MeshOverrideSessionEntry & {
  mesh: { material: unknown }
  originalMaterial: unknown
  overrideMaterial: unknown
}>(entry: TEntry) {
  return (
    entry.mesh.material === entry.originalMaterial
    || entry.mesh.material === entry.overrideMaterial
  )
}

export function createMeshOverrideSession<TEntry extends MeshOverrideSessionEntry>(options: {
  rebuild: (scene: SceneRoot) => TEntry[]
  applyEntry: (entry: TEntry) => void
  restoreEntry: (entry: TEntry) => void
  refreshEntry?: (entry: TEntry) => void
  scheduler?: SceneGraphRescanScheduler
}): MeshOverrideSession<TEntry> {
  const scheduler = options.scheduler ?? createSceneGraphRescanScheduler()
  let entries: TEntry[] = []
  let root: SceneRoot | undefined
  let active: MeshOverrideRestore | undefined

  const rebuild = (scene: SceneRoot) => {
    active?.restore()
    entries = options.rebuild(scene)
    root = scene
    scheduler.markRescanned()
  }

  const apply = (scene: SceneRoot): MeshOverrideRestore => {
    active?.restore()
    if (scene !== root || scheduler.shouldRescan(entries)) {
      rebuild(scene)
    } else if (options.refreshEntry) {
      for (const entry of entries) {
        options.refreshEntry(entry)
      }
    }

    const batch = entries
    let count = 0
    const handle: MeshOverrideRestore = {
      replacements: batch.length,
      restore() {
        if (active !== handle) return
        active = undefined
        while (count > 0) options.restoreEntry(batch[--count]!)
      },
    }
    active = handle
    try {
      for (const entry of batch) {
        count++
        options.applyEntry(entry)
      }
    } catch (error) {
      handle.restore()
      throw error
    }
    return handle
  }

  return {
    prepare: rebuild,
    apply,
    invalidate: scheduler.invalidate,
    dispose() {
      active?.restore()
      root = undefined
      entries = []
      scheduler.dispose()
    },
  }
}

export { materialUnchanged }
