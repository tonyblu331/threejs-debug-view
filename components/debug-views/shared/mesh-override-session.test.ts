import { createMeshOverrideSession } from "./mesh-override-session"
import { describe, expect, it, vi } from "vitest"
import { BoxGeometry, Mesh, MeshStandardMaterial, Scene } from "three"
import { createOverdrawOverride } from "../overdraw/overdraw-override"
import { createShaderCostOverride } from "../shader-cost/cost-override"

describe("mesh override session", () => {
  it("reuses cached mesh entries across apply calls for overdraw", () => {
    const scene = new Scene()
    const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ transparent: true, opacity: 0.5 }))
    scene.add(mesh)

    const override = createOverdrawOverride()
    override.prepare(scene)

    const traverse = vi.spyOn(scene, "traverse")
    traverse.mockClear()

    const first = override.apply(scene)
    first.restore()

    expect(traverse).not.toHaveBeenCalled()

    const second = override.apply(scene)
    second.restore()

    expect(traverse).not.toHaveBeenCalled()
    traverse.mockRestore()
    override.dispose()
  })

  it("reuses cached mesh entries across apply calls for shader cost", () => {
    const scene = new Scene()
    const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial())
    scene.add(mesh)

    const override = createShaderCostOverride({ bucketCount: 4 })
    override.prepare(scene)

    const traverse = vi.spyOn(scene, "traverse")
    traverse.mockClear()

    const first = override.apply(scene)
    first.restore()

    expect(traverse).not.toHaveBeenCalled()

    const second = override.apply(scene)
    second.restore()

    expect(traverse).not.toHaveBeenCalled()
    traverse.mockRestore()
    override.dispose()
  })
})

it("isolates scene changes and stale handles and restores on disposal", () => {
  const a = new Scene()
  const b = new Scene()
  const touched = new Set<Scene>()
  const session = createMeshOverrideSession({
    rebuild: scene => [{ parent: scene as Scene }],
    applyEntry: entry => { touched.add(entry.parent) },
    restoreEntry: entry => { touched.delete(entry.parent) },
  })
  const first = session.apply(a)
  session.apply(b)
  first.restore()
  expect([...touched]).toEqual([b])
  session.dispose()
  expect(touched.size).toBe(0)
})

it("rolls back a partially applied pass", () => {
  const restored: number[] = []
  const session = createMeshOverrideSession({
    rebuild: () => [1, 2, 3].map(parent => ({ parent })),
    applyEntry: entry => { if (entry.parent === 2) throw Error("failed") },
    restoreEntry: entry => { restored.push(entry.parent) },
  })
  expect(() => session.apply(new Scene())).toThrow("failed")
  expect(restored).toEqual([2, 1])
})
