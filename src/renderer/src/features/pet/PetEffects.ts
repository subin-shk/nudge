/**
 * Little floating marks that sell an emotion: Zzz while sleeping, yellow
 * excitement dashes when surprised or waving, sparkles and hearts when happy,
 * droplets while drinking.
 *
 * Sprites drawn once into small canvas textures — no image assets — and a
 * fixed-size pool, so a long celebration cannot grow memory.
 */

import { CanvasTexture, Object3D, Sprite, SpriteMaterial, SRGBColorSpace, Vector3, type Scene } from 'three'
import type { PetAnimation } from '@shared/types'

type Kind = 'z' | 'dash' | 'heart' | 'sparkle' | 'drop' | 'note'

interface Particle {
  sprite: Sprite
  /** Per-particle, so each one fades independently; textures are shared. */
  material: SpriteMaterial
  life: number
  age: number
  velocity: Vector3
  baseScale: number
  spin: number
  active: boolean
}

const POOL_SIZE = 18

function makeTexture(kind: Kind): CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 64
  const ctx = canvas.getContext('2d')!
  ctx.translate(32, 32)
  switch (kind) {
    case 'z':
      ctx.font = '800 46px "Segoe UI", system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.lineWidth = 6
      ctx.strokeStyle = '#ffffff'
      ctx.strokeText('Z', 0, 2)
      ctx.fillStyle = '#5b5fc7'
      ctx.fillText('Z', 0, 2)
      break
    case 'dash':
      ctx.fillStyle = '#ffc531'
      ctx.beginPath()
      ctx.roundRect(-8, -24, 16, 48, 8)
      ctx.fill()
      break
    case 'heart':
      ctx.fillStyle = '#ff6b8b'
      ctx.beginPath()
      ctx.moveTo(0, 22)
      ctx.bezierCurveTo(-34, -2, -18, -30, 0, -12)
      ctx.bezierCurveTo(18, -30, 34, -2, 0, 22)
      ctx.fill()
      break
    case 'sparkle':
      ctx.fillStyle = '#ffd23f'
      ctx.beginPath()
      for (let i = 0; i < 8; i++) {
        const radius = i % 2 === 0 ? 28 : 7
        const angle = (i / 8) * Math.PI * 2 - Math.PI / 2
        ctx.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius)
      }
      ctx.closePath()
      ctx.fill()
      break
    case 'note':
      ctx.font = '800 50px "Segoe UI Symbol", "Segoe UI", system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.lineWidth = 6
      ctx.strokeStyle = '#ffffff'
      ctx.strokeText('\u266A', 0, 2)
      ctx.fillStyle = '#8a5cf6'
      ctx.fillText('\u266A', 0, 2)
      break
    case 'drop':
      ctx.fillStyle = '#58b7ff'
      ctx.beginPath()
      ctx.moveTo(0, -26)
      ctx.bezierCurveTo(16, -4, 20, 8, 0, 24)
      ctx.bezierCurveTo(-20, 8, -16, -4, 0, -26)
      ctx.fill()
      break
  }
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  return texture
}

export class PetEffects {
  private readonly textures = new Map<Kind, CanvasTexture>()
  private readonly pool: Particle[] = []
  private readonly container = new Object3D()
  private readonly anchorWorld = new Vector3()
  private emitEvery = 0
  private emitKind: Kind | null = null
  private sinceEmit = 0

  constructor(scene: Scene) {
    scene.add(this.container)
    for (const kind of ['z', 'dash', 'heart', 'sparkle', 'drop', 'note'] as const) {
      this.textures.set(kind, makeTexture(kind))
    }
    for (let i = 0; i < POOL_SIZE; i++) {
      const material = new SpriteMaterial({ map: this.textures.get('sparkle'), transparent: true, depthWrite: false, depthTest: false })
      const sprite = new Sprite(material)
      sprite.visible = false
      sprite.renderOrder = 10
      this.container.add(sprite)
      this.pool.push({ sprite, material, life: 1, age: 0, velocity: new Vector3(), baseScale: 0.1, spin: 0, active: false })
    }
  }

  /** True while any particle is alive (the stage keeps full frame rate). */
  get busy(): boolean {
    return this.pool.some((particle) => particle.active)
  }

  /** React to the visible animation changing. */
  enter(animation: PetAnimation, anchor: Object3D, reducedMotion: boolean): void {
    this.emitKind = null
    if (reducedMotion) return
    switch (animation) {
      case 'surprised':
        this.burst('dash', anchor, 3)
        break
      case 'wave':
        this.burst('dash', anchor, 2)
        break
      case 'happy':
        this.burst('heart', anchor, 1)
        this.burst('sparkle', anchor, 2)
        break
      case 'celebrate':
        this.burst('sparkle', anchor, 5)
        this.emitKind = 'sparkle'
        this.emitEvery = 0.35
        break
      case 'sleep':
        this.emitKind = 'z'
        this.emitEvery = 1.3
        break
      case 'drink':
        this.emitKind = 'drop'
        this.emitEvery = 2.6
        break
      case 'wake':
        this.burst('dash', anchor, 2)
        break
      case 'dance':
        this.burst('note', anchor, 2)
        this.emitKind = 'note'
        this.emitEvery = 0.45
        break
      case 'pat':
        this.emitKind = 'heart'
        this.emitEvery = 0.7
        break
      case 'eat':
        this.emitKind = 'heart'
        this.emitEvery = 1.2
        break
      case 'play':
        this.burst('dash', anchor, 2)
        break
    }
    this.sinceEmit = this.emitEvery
  }

  private spawn(kind: Kind, anchor: Object3D, index: number, count: number): void {
    const particle = this.pool.find((candidate) => !candidate.active)
    if (!particle) return
    anchor.getWorldPosition(this.anchorWorld)
    const sprite = particle.sprite
    particle.material.map = this.textures.get(kind)!
    particle.material.opacity = 1
    particle.material.rotation = 0
    particle.active = true
    particle.age = 0
    sprite.visible = true

    if (kind === 'z') {
      sprite.position.copy(this.anchorWorld).add(new Vector3(0.12, 0.02, 0.1))
      particle.velocity.set(0.07, 0.14, 0)
      particle.life = 2.2
      particle.baseScale = 0.1 + Math.random() * 0.05
      particle.spin = 0.2
    } else if (kind === 'dash') {
      // Fanned out above and to the side of the head, like comic excitement marks.
      const angle = -0.9 + (index / Math.max(1, count - 1)) * 0.9
      const direction = new Vector3(Math.sin(angle + 0.6), Math.cos(angle + 0.6), 0)
      sprite.position.copy(this.anchorWorld).addScaledVector(direction, 0.16).add(new Vector3(0.14, -0.08, 0.1))
      particle.velocity.copy(direction).multiplyScalar(0.12)
      particle.life = 0.7
      particle.baseScale = 0.075
      particle.material.rotation = -(angle + 0.6)
      particle.spin = 0
    } else if (kind === 'drop') {
      sprite.position.copy(this.anchorWorld).add(new Vector3(0.18, -0.15, 0.15))
      particle.velocity.set(0.04, 0.12, 0)
      particle.life = 1.2
      particle.baseScale = 0.06
      particle.spin = 0
    } else {
      const spread = (Math.random() * 2 - 1) * 0.32
      sprite.position.copy(this.anchorWorld).add(new Vector3(spread, Math.random() * 0.1, 0.12))
      particle.velocity.set(spread * 0.4, 0.22 + Math.random() * 0.12, 0)
      particle.life = 1 + Math.random() * 0.4
      particle.baseScale = kind === 'heart' ? 0.09 : 0.06 + Math.random() * 0.04
      particle.spin = kind === 'sparkle' ? 2.5 : kind === 'note' ? (Math.random() < 0.5 ? -0.8 : 0.8) : 0
      if (kind === 'note') particle.baseScale = 0.1 + Math.random() * 0.03
    }
  }

  private burst(kind: Kind, anchor: Object3D, count: number): void {
    for (let i = 0; i < count; i++) this.spawn(kind, anchor, i, count)
  }

  update(dt: number, anchor: Object3D): void {
    if (this.emitKind) {
      this.sinceEmit += dt
      if (this.sinceEmit >= this.emitEvery) {
        this.sinceEmit = 0
        this.spawn(this.emitKind, anchor, 0, 1)
      }
    }
    for (const particle of this.pool) {
      if (!particle.active) continue
      particle.age += dt
      const progress = particle.age / particle.life
      if (progress >= 1) {
        particle.active = false
        particle.sprite.visible = false
        continue
      }
      particle.sprite.position.addScaledVector(particle.velocity, dt)
      // Pop in, drift, fade out.
      const grow = Math.min(1, progress * 6)
      const scale = particle.baseScale * (0.6 + 0.4 * grow) * (1 + progress * 0.3)
      particle.sprite.scale.set(scale, scale, 1)
      particle.material.opacity = progress < 0.7 ? 1 : 1 - (progress - 0.7) / 0.3
      particle.material.rotation += particle.spin * dt
    }
  }

  clear(): void {
    this.emitKind = null
    for (const particle of this.pool) {
      particle.active = false
      particle.sprite.visible = false
    }
  }

  dispose(): void {
    this.clear()
    for (const particle of this.pool) particle.material.dispose()
    for (const texture of this.textures.values()) texture.dispose()
    this.textures.clear()
    this.container.removeFromParent()
  }
}
