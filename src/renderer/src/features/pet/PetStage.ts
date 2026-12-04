/**
 * The pet's Three.js stage: renderer, camera, lights, contact shadow, the frame
 * loop, and screen-space hit-testing.
 *
 * Transparency: the WebGL canvas clears to fully transparent (alpha 0) and the
 * window itself is transparent, so only the character and its soft shadow ever
 * reach the desktop — there is no rectangle behind it.
 *
 * Framing: the camera is placed so that 1 world unit is exactly the user's
 * chosen pet size in CSS pixels at the pet's feet, with the feet near the bottom
 * edge of the window and the headroom above left for the speech bubble.
 *
 * Budget: a few thousand triangles, no shadow maps (a gradient blob does the
 * job), pixel ratio capped at 2, and ~24 fps while the pet is asleep or sitting
 * still. The loop stops entirely while the document is hidden.
 */

import {
  ACESFilmicToneMapping,
  Box3,
  CanvasTexture,
  DirectionalLight,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer
} from 'three'
import type { PetAnimation, PetCommand } from '@shared/types'
import { PetAnimator } from './PetAnimator'
import { PetEffects } from './PetEffects'
import { ProceduralPetRig, type PetSpecies } from './rig/ProceduralPetRig'
import type { PetRig } from './rig/types'

const FOV_DEGREES = 22
/** Slight top-down view: reads as 3D and makes the ground shadow visible. */
const CAMERA_PITCH = 0.16
/** World units visible below the feet (room for the shadow and hop squash). */
const FOOT_MARGIN = 0.07
const RESTFUL_FRAME_SECONDS = 1 / 24

const SPECIES: readonly PetSpecies[] = ['mochi', 'pip', 'bobo']

export interface ScreenRect {
  left: number
  top: number
  right: number
  bottom: number
}

function shadowTexture(): CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 128
  const ctx = canvas.getContext('2d')!
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  gradient.addColorStop(0, 'rgba(40, 30, 70, 0.42)')
  gradient.addColorStop(0.55, 'rgba(40, 30, 70, 0.18)')
  gradient.addColorStop(1, 'rgba(40, 30, 70, 0)')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 128, 128)
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  return texture
}

export class PetStage {
  private readonly renderer: WebGLRenderer
  private readonly scene = new Scene()
  private readonly camera = new PerspectiveCamera(FOV_DEGREES, 1, 0.1, 50)
  private readonly animator: PetAnimator
  private readonly effects: PetEffects
  private readonly shadow: Mesh<PlaneGeometry, MeshBasicMaterial>
  private rig: PetRig
  private species: PetSpecies = 'mochi'
  private size = 130
  private reducedMotion = false

  private frame = 0
  private running = false
  private lastTime = 0
  private sinceRender = 0
  private contextLost = false

  private readonly box = new Box3()
  private readonly corner = new Vector3()
  private hitRect: ScreenRect | null = null
  private hitRectFrame = -1
  private frameCount = 0

  private readonly onVisibility = (): void => {
    if (document.hidden) this.stop()
    else this.start()
  }

  private readonly onResize = (): void => this.layout()

  private readonly onContextLost = (event: Event): void => {
    // Tell the browser we intend to recover; Three re-uploads on restore.
    event.preventDefault()
    this.contextLost = true
    this.stop()
  }

  private readonly onContextRestored = (): void => {
    this.contextLost = false
    this.layout()
    this.start()
  }

  constructor(private readonly canvas: HTMLCanvasElement) {
    // Throws if WebGL is unavailable; the caller reports that to main.
    this.renderer = new WebGLRenderer({
      canvas,
      alpha: true,
      premultipliedAlpha: true,
      antialias: true,
      powerPreference: 'low-power'
    })
    this.renderer.setClearColor(0x000000, 0)
    this.renderer.outputColorSpace = SRGBColorSpace
    this.renderer.toneMapping = ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.08

    this.scene.add(new HemisphereLight('#fff6ee', '#cdbcff', 1.5))
    const key = new DirectionalLight('#fff1de', 2.1)
    key.position.set(-1.6, 2.6, 3)
    const rim = new DirectionalLight('#d6e4ff', 1.4)
    rim.position.set(2.2, 1.6, -2.6)
    const fill = new DirectionalLight('#ffe6f0', 0.55)
    fill.position.set(2, 0.4, 2)
    this.scene.add(key, rim, fill)

    this.shadow = new Mesh(
      new PlaneGeometry(1, 1),
      new MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false })
    )
    this.shadow.rotation.x = -Math.PI / 2
    this.shadow.position.y = 0.002
    this.shadow.scale.set(0.8, 0.55, 1)
    this.scene.add(this.shadow)

    this.rig = new ProceduralPetRig(this.species)
    this.scene.add(this.rig.root)
    this.animator = new PetAnimator(this.rig.traits)
    this.effects = new PetEffects(this.scene)
    this.animator.onChange((animation) => this.effects.enter(animation, this.rig.headAnchor, this.reducedMotion))

    canvas.addEventListener('webglcontextlost', this.onContextLost)
    canvas.addEventListener('webglcontextrestored', this.onContextRestored)
    window.addEventListener('resize', this.onResize)
    document.addEventListener('visibilitychange', this.onVisibility)
    this.layout()
  }

  /* ----------------------------------------------------------- commands */

  configure(config: Extract<PetCommand, { type: 'config' }>): void {
    this.reducedMotion = config.reducedMotion
    this.animator.configure({ reducedMotion: config.reducedMotion })
    if (config.size !== this.size) {
      this.size = config.size
      this.layout()
    }
    const species = (SPECIES as readonly string[]).includes(config.character) ? (config.character as PetSpecies) : 'mochi'
    if (species !== this.species) this.swapRig(species)
  }

  private swapRig(species: PetSpecies): void {
    this.rig.dispose()
    this.effects.clear()
    this.species = species
    this.rig = new ProceduralPetRig(species)
    this.scene.add(this.rig.root)
    this.animator.setTraits(this.rig.traits)
  }

  setState(animation: PetAnimation, heading: { x: number; y: number } | null, calm: boolean): void {
    this.animator.setState(animation, heading, calm, this.now())
  }

  /** Local, instant reaction (click feedback) for `durationMs`. */
  react(animation: PetAnimation, durationMs: number): void {
    this.animator.play(animation, durationMs, this.now())
  }

  hold(animation: PetAnimation): void {
    this.animator.hold(animation, this.now())
  }

  release(): void {
    this.animator.release(this.now())
  }

  /** Pointer in client px, or null when it left. Drives the eyes. */
  setPointer(clientX: number | null, clientY: number | null): void {
    if (clientX === null || clientY === null) {
      this.animator.setPointer(null, this.now())
      return
    }
    const head = this.projectedHead()
    if (!head) return
    const reach = this.size * 0.9
    this.animator.setPointer({ x: (clientX - head.x) / reach, y: (head.y - clientY) / reach }, this.now())
  }

  /* ------------------------------------------------------------- layout */

  private now(): number {
    return performance.now() / 1000
  }

  private layout(): void {
    const width = Math.max(1, window.innerWidth)
    const height = Math.max(1, window.innerHeight)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.setSize(width, height, false)

    const unitsHigh = height / this.size
    const halfFov = (FOV_DEGREES * Math.PI) / 360
    const distance = unitsHigh / 2 / Math.tan(halfFov)
    const centerY = unitsHigh / 2 - FOOT_MARGIN
    this.camera.aspect = width / height
    this.camera.position.set(0, centerY + Math.sin(CAMERA_PITCH) * distance, Math.cos(CAMERA_PITCH) * distance)
    this.camera.lookAt(0, centerY, 0)
    this.camera.updateProjectionMatrix()
  }

  /* ---------------------------------------------------------------- loop */

  start(): void {
    if (this.running || this.contextLost || document.hidden) return
    this.running = true
    this.lastTime = performance.now()
    this.frame = requestAnimationFrame(this.loop)
  }

  stop(): void {
    this.running = false
    cancelAnimationFrame(this.frame)
  }

  private readonly loop = (timestamp: number): void => {
    if (!this.running) return
    this.frame = requestAnimationFrame(this.loop)
    // Clamp: after a stall, animate forward rather than teleport.
    const dt = Math.min((timestamp - this.lastTime) / 1000, 0.05)
    this.lastTime = timestamp
    const now = timestamp / 1000

    this.sinceRender += dt
    if (this.animator.isRestful(now) && !this.effects.busy && this.sinceRender < RESTFUL_FRAME_SECONDS) return
    const step = this.sinceRender
    this.sinceRender = 0

    const pose = this.animator.update(now, step)
    this.rig.update(pose, this.animator.current(now), step)
    this.effects.update(step, this.rig.headAnchor)

    // The shadow shrinks and fades as the pet leaves the ground.
    const lift = Math.max(0, pose.lift)
    const shrink = 1 - Math.min(lift * 2.5, 0.45)
    this.shadow.scale.set(0.8 * shrink, 0.55 * shrink, 1)
    this.shadow.material.opacity = 1 - Math.min(lift * 3, 0.6)

    this.renderer.render(this.scene, this.camera)
    this.frameCount++
  }

  /* ----------------------------------------------------------- hit test */

  private projectedHead(): { x: number; y: number } | null {
    const anchor = this.rig.headAnchor
    anchor.getWorldPosition(this.corner)
    this.corner.y -= 0.22
    this.corner.project(this.camera)
    return {
      x: ((this.corner.x + 1) / 2) * window.innerWidth,
      y: ((1 - this.corner.y) / 2) * window.innerHeight
    }
  }

  /** Screen-space bounds of the character, recomputed at most once a frame. */
  characterRect(): ScreenRect | null {
    if (this.hitRectFrame === this.frameCount && this.hitRect) return this.hitRect
    this.box.setFromObject(this.rig.root)
    if (this.box.isEmpty()) return null
    const rect: ScreenRect = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
    const { min, max } = this.box
    for (let i = 0; i < 8; i++) {
      this.corner.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).project(this.camera)
      const x = ((this.corner.x + 1) / 2) * window.innerWidth
      const y = ((1 - this.corner.y) / 2) * window.innerHeight
      rect.left = Math.min(rect.left, x)
      rect.right = Math.max(rect.right, x)
      rect.top = Math.min(rect.top, y)
      rect.bottom = Math.max(rect.bottom, y)
    }
    this.hitRect = rect
    this.hitRectFrame = this.frameCount
    return rect
  }

  /**
   * Is this client point on the pet? An ellipse inscribed in the projected
   * bounds: generous enough to grab easily, tight enough that the transparent
   * corners of the window never swallow a click meant for the desktop.
   */
  hitTest(clientX: number, clientY: number): boolean {
    const rect = this.characterRect()
    if (!rect) return false
    const cx = (rect.left + rect.right) / 2
    const cy = (rect.top + rect.bottom) / 2
    const rx = ((rect.right - rect.left) / 2) * 1.02
    const ry = ((rect.bottom - rect.top) / 2) * 1.02
    if (rx <= 0 || ry <= 0) return false
    const nx = (clientX - cx) / rx
    const ny = (clientY - cy) / ry
    return nx * nx + ny * ny <= 1
  }

  /** Top of the head in client px — the speech bubble sits just above it. */
  headTop(): number {
    return this.characterRect()?.top ?? window.innerHeight - this.size
  }

  /* ------------------------------------------------------------- cleanup */

  dispose(): void {
    this.stop()
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost)
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored)
    window.removeEventListener('resize', this.onResize)
    document.removeEventListener('visibilitychange', this.onVisibility)
    this.effects.dispose()
    this.rig.dispose()
    this.shadow.geometry.dispose()
    this.shadow.material.map?.dispose()
    this.shadow.material.dispose()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
  }
}
