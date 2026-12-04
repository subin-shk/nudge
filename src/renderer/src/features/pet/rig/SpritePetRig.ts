/**
 * The pet drawn from the reference artwork.
 *
 * Each pose is a transparent PNG cut from the design sheet
 * (scripts/extract-pet-sprites.py), shown on a camera-facing quad. The quad's
 * material is unlit and not tone-mapped, so the art's colours reach the screen
 * exactly as painted.
 *
 * Life comes from two layers:
 *   • which drawing is shown — chosen from the current `PetAnimation`, with the
 *     closed-eye drawing swapped in for blinks and happy/closed eyes;
 *   • how the drawing moves — lift, squash & stretch, roll and lean from
 *     `PetPose`, plus mirroring to face the direction of travel.
 *
 * Characters drawn in a single pose (Pip, Bobo) have no walking drawing, so
 * they *toddle*: the body rocks onto one foot while the bottom of the drawing
 * under the other foot lifts and steps forward, by deforming a subdivided quad.
 */

import {
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PlaneGeometry,
  SRGBColorSpace,
  TextureLoader,
  type Texture
} from 'three'
import type { PetAnimation } from '@shared/types'
import type { PetPose, PetRig, PetTraits } from './types'

import mochiSit from '../sprites/mochi-sit.png'
import mochiBlink from '../sprites/mochi-blink.png'
import mochiWalk from '../sprites/mochi-walk.png'
import mochiHappy from '../sprites/mochi-happy.png'
import mochiSleep from '../sprites/mochi-sleep.png'
import mochiStretch from '../sprites/mochi-stretch.png'
import mochiHold from '../sprites/mochi-hold.png'
import mochiRelease from '../sprites/mochi-release.png'
import pip from '../sprites/pip.png'
import bobo from '../sprites/bobo.png'

export type PetSpecies = 'mochi' | 'pip' | 'bobo'

interface Frame {
  url: string
  /** Displayed height in world units (1 = the pet's size setting). */
  height: number
  /** Width / height of the image. */
  aspect: number
  /** Which way the drawing faces: 1 = right, −1 = left, 0 = the viewer. */
  facing: -1 | 0 | 1
}

/**
 * Heights keep poses consistent with each other: frames cut from the same
 * panel of the sheet keep their relative sizes (a sleeping curl is lower than
 * a sitting pose), measured against that panel's sitting pose.
 */
const MOCHI: Record<string, Frame> = {
  sit: { url: mochiSit, height: 1, aspect: 797 / 844, facing: 0 },
  blink: { url: mochiBlink, height: 1, aspect: 347 / 452, facing: 0 },
  walk: { url: mochiWalk, height: 0.96, aspect: 440 / 435, facing: 1 },
  happy: { url: mochiHappy, height: 1.06, aspect: 332 / 481, facing: 0 },
  sleep: { url: mochiSleep, height: 0.62, aspect: 420 / 276, facing: -1 },
  stretch: { url: mochiStretch, height: 0.96, aspect: 390 / 432, facing: -1 },
  hold: { url: mochiHold, height: 1, aspect: 455 / 507, facing: 0 },
  release: { url: mochiRelease, height: 1, aspect: 428 / 503, facing: 0 }
}

/** Which drawing shows for each state. */
const MOCHI_POSES: Record<PetAnimation, keyof typeof MOCHI> = {
  idle: 'sit',
  sit: 'sit',
  lookAround: 'sit',
  walk: 'walk',
  hop: 'walk',
  sleep: 'sleep',
  wake: 'blink',
  happy: 'happy',
  surprised: 'release',
  stretch: 'stretch',
  drink: 'blink',
  celebrate: 'happy',
  wave: 'happy',
  dragged: 'hold',
  eat: 'blink',
  dance: 'happy',
  pat: 'blink',
  play: 'walk'
}

const SINGLE: Record<'pip' | 'bobo', Frame> = {
  pip: { url: pip, height: 1, aspect: 778 / 865, facing: 0 },
  bobo: { url: bobo, height: 1.05, aspect: 635 / 867, facing: 0 }
}

const TRAITS: Record<PetSpecies, PetTraits> = {
  mochi: { cadence: 1, waddle: 0.03 },
  pip: { cadence: 1.25, waddle: 0.1 },
  bobo: { cadence: 0.75, waddle: 0.04 }
}

const TODDLE_COLUMNS = 8
const TODDLE_ROWS = 12
/** The feet: the bottom of the drawing moves as a block up to here (fraction of height)… */
const FOOT_TOP = 0.14
/** …and the leg above blends back to rest by here. */
const LEG_TOP = 0.36

const smooth = (edge0: number, edge1: number, x: number): number => {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1)
  return t * t * (3 - 2 * t)
}

export class SpritePetRig implements PetRig {
  readonly root = new Group()
  readonly headAnchor = new Object3D()
  readonly traits: PetTraits

  private readonly frames: Record<string, Frame>
  private readonly poses: Partial<Record<PetAnimation, string>>
  private readonly textures = new Map<string, Texture>()
  // Subdivided so the feet can be lifted independently (the toddle).
  private readonly geometry = new PlaneGeometry(1, 1, TODDLE_COLUMNS, TODDLE_ROWS).translate(0, 0.5, 0)
  private readonly restPositions = Float32Array.from(this.geometry.attributes.position!.array)
  private deformed = false
  // DoubleSide: mirroring (negative scale) turns the quad's back to the camera.
  private readonly material = new MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false, side: DoubleSide })
  /** Squash pivots at the feet; mirroring flips around the centre line. */
  private readonly body = new Group()
  private readonly quad = new Mesh(this.geometry, this.material)
  private current = ''
  private flip = 1
  private disposed = false

  constructor(species: PetSpecies) {
    this.root.name = `pet:${species}`
    this.traits = TRAITS[species]
    if (species === 'mochi') {
      this.frames = MOCHI
      this.poses = MOCHI_POSES
    } else {
      this.frames = { only: SINGLE[species] }
      this.poses = {}
    }
    this.root.add(this.body)
    this.body.add(this.quad)
    this.body.add(this.headAnchor)
    this.quad.visible = false
    this.quad.renderOrder = 1

    const loader = new TextureLoader()
    for (const [name, frame] of Object.entries(this.frames)) {
      loader.load(frame.url, (texture) => {
        if (this.disposed) {
          texture.dispose()
          return
        }
        texture.colorSpace = SRGBColorSpace
        texture.anisotropy = 4
        this.textures.set(name, texture)
        // Show the default pose as soon as it is ready.
        if (!this.current && (name === 'sit' || name === 'only')) this.show(name)
      })
    }
  }

  private show(name: string): void {
    const texture = this.textures.get(name)
    const frame = this.frames[name]
    if (!texture || !frame) return
    this.current = name
    this.material.map = texture
    this.material.needsUpdate = true
    this.quad.scale.set(frame.height * frame.aspect, frame.height, 1)
    this.quad.visible = true
    // Effects (Zzz, sparkles) spawn just above the drawing's head.
    this.headAnchor.position.set(0, frame.height * 0.92, 0)
  }

  private frameFor(pose: PetPose, animation: PetAnimation): string {
    if (this.frames['only']) return 'only'
    let name = this.poses[animation] ?? 'sit'
    // Blinks, and happy/closed eyes on the sitting pose, use the closed-eye drawing.
    if (name === 'sit' && (pose.lid > 0.55 || pose.eyes === 'happy' || pose.eyes === 'closed')) name = 'blink'
    return this.textures.has(name) ? name : this.current || name
  }

  update(pose: PetPose, animation: PetAnimation): void {
    const name = this.frameFor(pose, animation)
    if (name !== this.current) this.show(name)
    const frame = this.frames[this.current]
    if (!frame) return

    // Face the direction of travel: mirror a drawing that faces the other way.
    // Yaw from the animator says where the pet wants to face (±1 rad walking).
    if (frame.facing !== 0 && Math.abs(pose.yaw) > 0.3) {
      const wanted = pose.yaw > 0 ? 1 : -1
      this.flip = wanted === frame.facing ? 1 : -1
    } else if (frame.facing === 0) {
      // Looking around and dancing: turn one way, then the other.
      // Playing: a front-facing drawing mirrors to follow the toy.
      if (animation === 'lookAround' || animation === 'dance') this.flip = pose.headYaw < -0.25 ? -1 : 1
      else if (animation === 'play') this.flip = pose.yaw < -0.3 ? -1 : 1
      else this.flip = 1
    }

    const squash = Math.max(0.6, pose.squash)
    const widen = 1 / Math.sqrt(squash)
    this.body.scale.set(widen * this.flip, squash, 1)
    // A flat drawing cannot pitch or yaw; lean and pitch read as a forward tilt.
    const tilt = -(pose.lean + pose.pitch * 0.5) * 0.35 * this.flip + pose.headRoll * 0.4

    if (this.frames['only'] && animation === 'walk') {
      this.toddle(pose, frame, tilt)
      return
    }
    this.restFeet()
    this.root.position.set(0, pose.lift, 0)
    this.root.rotation.set(0, 0, pose.roll + tilt)
  }

  /** Walking for a drawing with no walking pose. */
  private toddle(pose: PetPose, frame: Frame, tilt: number): void {
    const step = Math.max(-1, Math.min(1, pose.step))
    const direction = pose.yaw >= 0 ? 1 : -1
    // Rock onto the planted foot: tilt away from the lifted one, pivoting on
    // the planted foot so it stays on the ground.
    const rock = -(0.08 + this.traits.waddle * 0.6) * step
    const pivot = (step >= 0 ? 1 : -1) * frame.height * frame.aspect * 0.3
    this.root.rotation.set(0, 0, rock + tilt)
    this.root.position.set(pivot * (1 - Math.cos(rock)), pose.lift - pivot * Math.sin(rock), 0)

    // Lift the free foot and swing it towards the direction of travel.
    const liftLeft = Math.max(0, step) * 0.1
    const liftRight = Math.max(0, -step) * 0.1
    const positions = this.geometry.attributes.position!
    const array = positions.array as Float32Array
    const rest = this.restPositions
    for (let i = 0; i < array.length; i += 3) {
      const x = rest[i]!
      const y = rest[i + 1]!
      const footWeight = 1 - smooth(FOOT_TOP, LEG_TOP, y)
      if (footWeight <= 0) {
        array[i] = x
        array[i + 1] = y
        continue
      }
      // Which foot this part of the drawing belongs to (x is −0.5..0.5).
      const left = smooth(0.12, -0.18, x)
      const right = smooth(-0.12, 0.18, x)
      const lift = footWeight * (left * liftLeft + right * liftRight)
      array[i] = x + lift * direction * 0.55 * this.flip
      array[i + 1] = y + lift
    }
    positions.needsUpdate = true
    this.deformed = true
  }

  private restFeet(): void {
    if (!this.deformed) return
    const positions = this.geometry.attributes.position!
    ;(positions.array as Float32Array).set(this.restPositions)
    positions.needsUpdate = true
    this.deformed = false
  }

  dispose(): void {
    this.disposed = true
    for (const texture of this.textures.values()) texture.dispose()
    this.textures.clear()
    this.geometry.dispose()
    this.material.dispose()
    this.root.removeFromParent()
  }
}
