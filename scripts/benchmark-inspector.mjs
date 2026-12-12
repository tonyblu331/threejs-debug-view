// Run after building dist. CHROME can point to a system Chromium executable.
import { chromium } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { resolve, sep } from "node:path"
const smoke = process.argv.includes("--software-smoke")
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  args: smoke ? ["--enable-unsafe-webgpu","--use-angle=swiftshader","--enable-features=Vulkan","--use-vulkan=swiftshader"] : [],
})
const root = resolve(".")
const modes = ["baseline", "inspector", "visible", "limited", "reuse"]
try {
  for (const mode of modes) {
    const page = await browser.newPage()
    page.on("console", msg => { if (msg.type() === "error") console.error(msg.text()) })
    const errors = []
    page.on("pageerror", error => errors.push(error.message))
    await page.route("**/*", async route => {
      const url = new URL(route.request().url())
      if (url.origin !== "http://localhost") return route.abort()
      if (url.pathname === "/") return route.fulfill({contentType:"text/html",body:
        '<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/webgpu":"/node_modules/three/build/three.webgpu.js","three/tsl":"/node_modules/three/build/three.tsl.js"}}</script><body></body>'})
      const file = resolve(root, "." + url.pathname)
      if (!file.startsWith(root + sep) || !(file.endsWith(".js") || file.endsWith("/extensions.json"))) return route.abort()
      try { await route.fulfill({body: await readFile(file),contentType:file.endsWith(".json") ? "application/json" : "text/javascript"}) }
      catch { await route.abort() }
    })
    await page.goto("http://localhost/")
    const result = await page.evaluate(async ({mode,smoke}) => {
      const adapter = await navigator.gpu?.requestAdapter({powerPreference:"high-performance"})
      if (!adapter?.features.has("timestamp-query")) throw Error("Timestamp-capable WebGPU adapter required")
      const {vendor,architecture,description,isFallbackAdapter} = adapter.info
      const fallback = isFallbackAdapter || /swiftshader|llvmpipe|software|warp/i.test([vendor,architecture,description].join(" "))
      if (!smoke && (fallback || isFallbackAdapter !== false || !vendor)) throw Error("Hardware adapter required: "+vendor+" "+architecture)
      const bytes = mode === "limited" ? 32 : Math.min(40, adapter.limits.maxColorAttachmentBytesPerSample)
      const device = await adapter.requestDevice({requiredFeatures:["timestamp-query"],requiredLimits:{maxColorAttachmentBytesPerSample:bytes}})
      const errors = []
      device.onuncapturederror = e => errors.push(e.error.message)
      const T = await import("three/webgpu")
      const renderer = new T.WebGPURenderer({device})
      renderer.setSize(...(smoke ? [320,180] : [2560,1440]))
      document.body.append(renderer.domElement)
      if (mode === "inspector") {
        const {Inspector} = await import("/node_modules/three/examples/jsm/inspector/Inspector.js")
        renderer.inspector = new Inspector()
      }
      await renderer.init()
      if (renderer.backend.device !== device) throw Error("WebGPU device mismatch")
      const scene = new T.Scene(), camera = new T.PerspectiveCamera(45,16/9,.1,100)
      camera.position.z = 5
      const mesh = new T.Mesh(new T.TorusKnotGeometry(1,.3,128,24),new T.MeshNormalMaterial())
      scene.add(mesh)
      let draw = () => renderer.render(scene,camera)
      let attachments = 0
      if (mode !== "baseline" && mode !== "inspector") {
        const D = await import("/dist/index.js")
        const layout = D.resolveDebugViewLayout("single")
        const plan = D.createDebugRenderPlan(D.DEFAULT_DEBUG_VIEWS,0,layout,mode === "limited" ? "reuse" : mode,device.limits)
        attachments = plan.sceneTextureTypes.length
        const u = D.createDebugViewUniforms()
        D.updateDebugViewUniforms(u,0,"single",plan.pipelineViews.length,1)
        const runtime = D.createDebugPipelineRuntime(scene,camera,plan,layout,renderer,u)
        draw = () => runtime.pipeline.render()
      }
      const queries = device.createQuerySet({type:"timestamp",count:2})
      const buffer = device.createBuffer({size:16,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC})
      const read = device.createBuffer({size:16,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST})
      function mark(index) {
        const encoder = device.createCommandEncoder()
        encoder.beginComputePass({timestampWrites:{querySet:queries,beginningOfPassWriteIndex:index}}).end()
        if (index) {
          encoder.resolveQuerySet(queries,0,2,buffer,0)
          encoder.copyBufferToBuffer(buffer,0,read,0,16)
        }
        device.queue.submit([encoder.finish()])
      }
      const samples = []
      for (let i=-(smoke?3:30);i<(smoke?5:120);i++) {
        await new Promise(requestAnimationFrame)
        mesh.rotation.y=i*.01
        if (!smoke) mark(0)
        draw()
        if (smoke) {
          await device.queue.onSubmittedWorkDone()
          if (errors.length) throw Error(errors.join("\n"))
          continue
        }
        mark(1)
        await read.mapAsync(GPUMapMode.READ)
        const [a,b] = new BigUint64Array(read.getMappedRange())
        read.unmap()
        if (errors.length) throw Error(errors.join("\n"))
        if (i>=0) samples.push(Number(b-a)/1e6)
      }
      if (!smoke && (samples.some(t=>t<0)||!samples.some(t=>t>0))) throw Error("Invalid GPU timestamps")
      return {mode,attachments,bytes,smoke,vendor,architecture,fallback,queueIntervalMs:smoke?undefined:samples,frames:smoke?5:samples.length}
    },{mode,smoke})
    if (errors.length) throw Error(errors.join("\n"))
    console.log(JSON.stringify(result))
    await page.close()
  }
} finally { await browser.close() }
