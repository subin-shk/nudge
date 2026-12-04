/**
 * Objects the pet interacts with during hover actions:
 *   feed  a snack in front of it that loses a bite every `BITE_SECONDS`
 *         (fish for Mochi and Pip, a watermelon slice for Bobo);
 *   pat   a hand that pats the top of its head;
 *   play  a toy that bounces back and forth (cotton ball for Mochi,
 *         snowball for Pip, mandarin for Bobo).
 *
 * Drawn once into canvas textures (emoji where a good one exists, otherwise
 * painted), shown as unlit sprites so their colours match the artwork.
 */

import { CanvasTexture, Object3D, Sprite, SpriteMaterial, SRGBColorSpace, Vector3, type Scene } from 'three'
import type { PetAnimation } from '@shared/types'
import { biteIndex, BITES, patContact, playToy } from './activityTiming'
import type { PetSpecies } from './rig/SpritePetRig'

const EMOJI_FONT = '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif'
const SIZE = 128

function canvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const element = document.createElement('canvas')
  element.width = SIZE
  element.height = SIZE
  return { canvas: element, ctx: element.getContext('2d')! }
}

function texture(element: HTMLCanvasElement): CanvasTexture {
  const result = new CanvasTexture(element)
  result.colorSpace = SRGBColorSpace
  return result
}

function drawEmoji(ctx: CanvasRenderingContext2D, emoji: string, size = 100): void {
  ctx.font = `${size}px ${EMOJI_FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(emoji, SIZE / 2, SIZE / 2 + size * 0.06)
}

/** True if the emoji rendered in colour (not a monochrome "missing glyph" box). */
function emojiSupported(emoji: string): boolean {
  const { ctx } = canvas()
  drawEmoji(ctx, emoji, 64)
  const data = ctx.getImageData(0, 0, SIZE, SIZE).data
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! > 128 && Math.abs(data[i]! - data[i + 2]!) > 60) return true
  }
  return false
}

/** The snack with `bites` bites taken out of its right-hand side. */
function snackTexture(emoji: string, bites: number): CanvasTexture {
  const { canvas: element, ctx } = canvas()
  if (bites < BITES) {
    drawEmoji(ctx, emoji)
    ctx.globalCompositeOperation = 'destination-out'
    // Bites eat in from the side facing the pet (left), each a cluster of circles.
    for (let bite = 0; bite < bites; bite++) {
      const x = 22 + bite * 30
      for (const [dx, dy, r] of [
        [0, -14, 22],
        [6, 10, 22],
        [-6, 30, 16],
        [-4, -34, 14]
      ] as const) {
        ctx.beginPath()
        ctx.arc(x + dx, SIZE / 2 + dy, r, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  } else {
    // All gone: a few crumbs.
    ctx.fillStyle = '#d9a066'
    for (const [x, y, r] of [
      [52, 92, 5],
      [66, 98, 4],
      [78, 90, 5],
      [60, 84, 3]
    ] as const) {
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  return texture(element)
}

function cottonBall(): CanvasTexture {
  const { canvas: element, ctx } = canvas()
  // A fluffy puff: overlapping soft circles, a little shading underneath.
  const puffs: Array<[number, number, number]> = [
    [64, 64, 34],
    [40, 58, 22],
    [88, 58, 22],
    [52, 84, 22],
    [78, 86, 22],
    [62, 40, 22]
  ]
  for (const [x, y, r] of puffs) {
    const gradient = ctx.createRadialGradient(x - r * 0.3, y - r * 0.35, r * 0.1, x, y, r)
    gradient.addColorStop(0, '#ffffff')
    gradient.addColorStop(0.75, '#f3eefa')
    gradient.addColorStop(1, '#dcd3ea')
    ctx.fillStyle = gradient
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }
  // A loose strand, so it reads as cotton rather than a cloud.
  ctx.strokeStyle = '#e4dcef'
  ctx.lineWidth = 4
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(96, 92)
  ctx.quadraticCurveTo(112, 100, 108, 116)
  ctx.stroke()
  return texture(element)
}

function snowball(): CanvasTexture {
  const { canvas: element, ctx } = canvas()
  const gradient = ctx.createRadialGradient(50, 46, 6, 64, 64, 46)
  gradient.addColorStop(0, '#ffffff')
  gradient.addColorStop(0.7, '#e9f4ff')
  gradient.addColorStop(1, '#b9d6f2')
  ctx.fillStyle = gradient
  ctx.beginPath()
  ctx.arc(64, 64, 44, 0, Math.PI * 2)
  ctx.fill()
  // Packed-snow lumps on the rim.
  ctx.fillStyle = '#d6e9fb'
  for (const [x, y, r] of [
    [96, 78, 9],
    [34, 84, 8],
    [70, 104, 9]
  ] as const) {
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }
  return texture(element)
}

function emojiTexture(emoji: string, mirror = false): CanvasTexture {
  const { canvas: element, ctx } = canvas()
  if (mirror) {
    ctx.translate(SIZE, 0)
    ctx.scale(-1, 1)
  }
  drawEmoji(ctx, emoji)
  return texture(element)
}

interface Prop {
  sprite: Sprite
  material: SpriteMaterial
}

export class PetProps {
  private readonly container = new Object3D()
  private readonly prop: Prop
  private readonly cache = new Map<string, CanvasTexture>()
  private readonly anchorWorld = new Vector3()
  private animation: PetAnimation | null = null
  private species: PetSpecies = 'mochi'
  private startedAt = 0
  private shownBites = -1

  constructor(scene: Scene) {
    scene.add(this.container)
    const material = new SpriteMaterial({ transparent: true, depthWrite: false, depthTest: false, toneMapped: false })
    const sprite = new Sprite(material)
    sprite.visible = false
    // Above the pet's drawing (renderOrder 1), below effects (10).
    sprite.renderOrder = 5
    this.container.add(sprite)
    this.prop = { sprite, material }
  }

  setSpecies(species: PetSpecies): void {
    this.species = species
    this.clear()
  }

  /** Called when the visible animation changes. */
  enter(animation: PetAnimation, now: number): void {
    this.animation = animation === 'eat' || animation === 'pat' || animation === 'play' ? animation : null
    this.startedAt = now
    this.shownBites = -1
    this.prop.sprite.visible = false
    if (!this.animation) return
    this.prop.material.rotation = 0
    if (this.animation === 'pat') this.use('hand')
    else if (this.animation === 'play') this.use(`toy:${this.species}`)
  }

  get busy(): boolean {
    return this.animation !== null
  }

  private textureFor(key: string): CanvasTexture {
    let result = this.cache.get(key)
    if (result) return result
    if (key === 'hand') {
      result = emojiSupported('\u{1FAF3}') ? emojiTexture('\u{1FAF3}') : emojiTexture('✋')
    } else if (key === 'toy:mochi') {
      result = cottonBall()
    } else if (key === 'toy:pip') {
      result = snowball()
    } else if (key === 'toy:bobo') {
      result = emojiTexture('\u{1F34A}')
    } else {
      // snack:<species>:<bites>
      const [, species, bites] = key.split(':')
      result = snackTexture(species === 'bobo' ? '\u{1F349}' : '\u{1F41F}', Number(bites))
    }
    this.cache.set(key, result)
    return result
  }

  private use(key: string): void {
    this.prop.material.map = this.textureFor(key)
    this.prop.material.needsUpdate = true
  }

  update(now: number, headAnchor: Object3D, reducedMotion: boolean): void {
    if (!this.animation) return
    const s = Math.max(0, now - this.startedAt)
    const sprite = this.prop.sprite
    sprite.visible = true

    switch (this.animation) {
      case 'eat': {
        const bites = biteIndex(s)
        if (bites !== this.shownBites) {
          this.shownBites = bites
          this.use(`snack:${this.species}:${bites}`)
        }
        // On the ground in front of the pet, to the side it leans towards.
        sprite.position.set(0.4, 0.16, 0.3)
        sprite.scale.set(0.42, 0.42, 1)
        // Fish lie flat; the watermelon slice stands up.
        this.prop.material.rotation = this.species === 'bobo' ? 0 : 0.2
        break
      }
      case 'pat': {
        headAnchor.getWorldPosition(this.anchorWorld)
        const contact = reducedMotion ? 0.5 : patContact(s)
        // The hand comes down onto the side of the crown, clear of the speech
        // bubble, which sits centred above the head.
        sprite.position.set(this.anchorWorld.x + 0.2, this.anchorWorld.y + 0.12 - 0.16 * contact, 0.3)
        sprite.scale.set(0.48, 0.48, 1)
        this.prop.material.rotation = 0.25 - 0.15 * contact
        break
      }
      case 'play': {
        const toy = playToy(reducedMotion ? s * 0.4 : s)
        sprite.position.set(toy.x, toy.y + 0.05, 0.32)
        const scale = this.species === 'bobo' ? 0.23 : 0.21
        sprite.scale.set(scale, scale, 1)
        // Rolls as it travels.
        this.prop.material.rotation = -toy.x * 6
        break
      }
    }
  }

  clear(): void {
    this.animation = null
    this.prop.sprite.visible = false
  }

  dispose(): void {
    this.clear()
    this.prop.material.dispose()
    for (const cached of this.cache.values()) cached.dispose()
    this.cache.clear()
    this.container.removeFromParent()
  }
}
