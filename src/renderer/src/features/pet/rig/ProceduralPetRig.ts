/**
 * A plush-toy pet built entirely from primitives — no asset files.
 *
 * Every character shares one joint skeleton (root → body → head, arms, legs,
 * tail chain, ears, eyes, mouth) so `PetAnimator` drives them all identically;
 * a species is just a different set of meshes hung on the same joints.
 *
 * Look: chunky chibi proportions (head ≈ 55 % of the height), velvety
 * `MeshPhysicalMaterial` sheen for a soft plush surface, glossy eyes with two
 * catchlights each, blush, and a signature accessory per character.
 *
 * Geometry is shared: one unit sphere, one capsule, one cone, scaled per part.
 * The whole pet is a few thousand triangles and a handful of materials.
 */

import {
  CapsuleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Object3D,
  SphereGeometry,
  TorusGeometry,
  type BufferGeometry,
  type Material
} from 'three'
import type { PetPose, PetRig, PetTraits } from './types'

export type PetSpecies = 'mochi' | 'pip' | 'bobo'

type Vec3 = [number, number, number]

/** Builder that remembers every GPU resource it hands out, for disposal. */
class Parts {
  readonly geometries = new Set<BufferGeometry>()
  readonly materials = new Set<Material>()

  readonly sphereGeo = this.geo(new SphereGeometry(1, 40, 28))
  readonly capsuleGeo = this.geo(new CapsuleGeometry(1, 1, 8, 20))
  readonly coneGeo = this.geo(new ConeGeometry(1, 1, 28, 1))
  readonly whiskerGeo = this.geo(new CylinderGeometry(1, 1, 1, 6))
  readonly arcGeo = this.geo(new TorusGeometry(1, 0.22, 8, 24, Math.PI))

  geo<T extends BufferGeometry>(geometry: T): T {
    this.geometries.add(geometry)
    return geometry
  }

  /** Soft, velvety surface — sheen gives the fuzzy rim of a plush toy. */
  plush(color: string, sheen = '#ffffff'): MeshPhysicalMaterial {
    const material = new MeshPhysicalMaterial({
      color: new Color(color),
      roughness: 0.78,
      metalness: 0,
      sheen: 1,
      sheenRoughness: 0.45,
      sheenColor: new Color(sheen)
    })
    this.materials.add(material)
    return material
  }

  glossy(color: string, roughness = 0.18): MeshStandardMaterial {
    const material = new MeshStandardMaterial({ color: new Color(color), roughness, metalness: 0.05 })
    this.materials.add(material)
    return material
  }

  flat(color: string, opacity = 1): MeshBasicMaterial {
    const material = new MeshBasicMaterial({ color: new Color(color), transparent: opacity < 1, opacity, depthWrite: opacity >= 1 })
    this.materials.add(material)
    return material
  }

  mesh(geometry: BufferGeometry, material: Material, parent: Object3D, position: Vec3, scale: Vec3, rotation: Vec3 = [0, 0, 0]): Mesh {
    const mesh = new Mesh(geometry, material)
    mesh.position.set(...position)
    mesh.scale.set(...scale)
    mesh.rotation.set(...rotation)
    parent.add(mesh)
    return mesh
  }

  sphere(material: Material, parent: Object3D, position: Vec3, scale: Vec3, rotation?: Vec3): Mesh {
    return this.mesh(this.sphereGeo, material, parent, position, scale, rotation)
  }

  group(parent: Object3D, position: Vec3 = [0, 0, 0], name?: string): Group {
    const group = new Group()
    group.position.set(...position)
    if (name) group.name = name
    parent.add(group)
    return group
  }
}

interface Eye {
  /** Moves with gaze. */
  gaze: Group
  ball: Mesh
  baseScaleY: number
  happyArc: Mesh
  closedArc: Mesh
}

interface Joints {
  body: Group
  head: Group
  armLeft: Group
  armRight: Group
  legLeft: Group
  legRight: Group
  earLeft: Group | null
  earRight: Group | null
  tail: Group[]
  eyes: Eye[]
  smile: Group
  mouthOpen: Mesh
  glass: Group
}

/** Shared face pieces: glossy eyes with catchlights, arcs for happy/closed. */
function buildEye(parts: Parts, head: Object3D, position: Vec3, size: number, iris: string, arcColor: string): Eye {
  const socket = parts.group(head, position)
  const gaze = parts.group(socket)
  const ballMaterial = parts.glossy(iris, 0.12)
  const ball = parts.sphere(ballMaterial, gaze, [0, 0, 0], [size * 0.9, size, size * 0.5])
  const shine = parts.flat('#ffffff')
  parts.sphere(shine, ball, [0.32, 0.38, 0.75], [0.3, 0.27, 0.25])
  parts.sphere(shine, ball, [-0.28, -0.32, 0.8], [0.13, 0.12, 0.12])

  const arcMaterial = parts.flat(arcColor)
  // Torus arc spans 0..π, i.e. an "∩": the squinting happy eye (^ ^).
  const happyArc = parts.mesh(parts.arcGeo, arcMaterial, socket, [0, -size * 0.25, 0.01], [size * 0.75, size * 0.75, size * 0.4])
  // Flipped to "∪": peacefully closed.
  const closedArc = parts.mesh(
    parts.arcGeo,
    arcMaterial,
    socket,
    [0, size * 0.25, 0.01],
    [size * 0.75, size * 0.6, size * 0.4],
    [0, 0, Math.PI]
  )
  happyArc.visible = false
  closedArc.visible = false
  return { gaze, ball, baseScaleY: size, happyArc, closedArc }
}

function buildSmile(parts: Parts, head: Object3D, position: Vec3, color: string, width = 0.024): Group {
  const smile = parts.group(head, position)
  const material = parts.flat(color)
  // Two small "∪" arcs side by side: the cat-like ω mouth.
  parts.mesh(parts.arcGeo, material, smile, [-width, 0, 0], [width, width * 0.9, 0.01], [0, 0, Math.PI])
  parts.mesh(parts.arcGeo, material, smile, [width, 0, 0], [width, width * 0.9, 0.01], [0, 0, Math.PI])
  return smile
}

function buildGlass(parts: Parts, hand: Object3D): Group {
  const glass = parts.group(hand, [0, -0.13, 0.07])
  const water = parts.glossy('#7cc8ff', 0.05)
  water.transparent = true
  water.opacity = 0.75
  const cup = parts.glossy('#e8f6ff', 0.02)
  cup.transparent = true
  cup.opacity = 0.45
  parts.mesh(parts.whiskerGeo, cup, glass, [0, 0, 0], [0.045, 0.1, 0.045])
  parts.mesh(parts.whiskerGeo, water, glass, [0, -0.012, 0], [0.04, 0.07, 0.04])
  glass.visible = false
  return glass
}

/* ------------------------------------------------------------------ Mochi */

function buildMochi(parts: Parts, root: Group): Joints {
  const fur = parts.plush('#f4a24c', '#ffe2b8')
  const furDark = parts.plush('#e0812f', '#ffcc8a')
  const cream = parts.plush('#fff4e4', '#ffffff')
  const pink = parts.plush('#f6a9ad', '#ffe0e0')
  const nose = parts.glossy('#f08a96', 0.35)
  const blush = parts.flat('#ff9aa8', 0.55)
  const collar = parts.plush('#d8343a', '#ff9a9a')
  const gold = parts.glossy('#f2c14e', 0.25)
  gold.metalness = 0.6
  const whisker = parts.flat('#b8875e')

  // Legs (on the root so they stay planted while the torso squashes).
  const legLeft = parts.group(root, [-0.1, 0.1, 0.04])
  const legRight = parts.group(root, [0.1, 0.1, 0.04])
  for (const leg of [legLeft, legRight]) {
    parts.mesh(parts.capsuleGeo, fur, leg, [0, -0.03, 0], [0.06, 0.05, 0.06])
    parts.sphere(cream, leg, [0, -0.075, 0.035], [0.072, 0.045, 0.085])
  }

  const body = parts.group(root, [0, 0, 0], 'body')
  parts.sphere(fur, body, [0, 0.26, 0], [0.25, 0.25, 0.23])
  parts.sphere(cream, body, [0, 0.22, 0.13], [0.17, 0.18, 0.12])

  // Tail: a chain of segments so it can curl and swish smoothly.
  const tail: Group[] = []
  let parent: Object3D = parts.group(body, [0, 0.12, -0.19])
  for (let index = 0; index < 6; index++) {
    const segment = parts.group(parent, index === 0 ? [0, 0, 0] : [0, 0.07, 0])
    const tip = index >= 4
    parts.mesh(parts.capsuleGeo, tip ? furDark : fur, segment, [0, 0.035, 0], [0.042 - index * 0.002, 0.045, 0.042 - index * 0.002])
    tail.push(segment)
    parent = segment
  }

  const armLeft = parts.group(body, [-0.16, 0.36, 0.1])
  const armRight = parts.group(body, [0.16, 0.36, 0.1])
  for (const arm of [armLeft, armRight]) {
    parts.mesh(parts.capsuleGeo, fur, arm, [0, -0.07, 0.02], [0.05, 0.08, 0.05])
    parts.sphere(cream, arm, [0, -0.13, 0.03], [0.056, 0.048, 0.058])
  }

  // Collar + bell sit at the neck.
  parts.mesh(parts.arcGeo, collar, body, [0, 0.47, 0], [0.18, 0.15, 0.1], [Math.PI / 2, 0, 0])
  parts.mesh(parts.arcGeo, collar, body, [0, 0.47, 0], [0.18, 0.15, 0.1], [Math.PI / 2, 0, Math.PI])
  parts.sphere(gold, body, [0, 0.42, 0.17], [0.036, 0.036, 0.036])

  const head = parts.group(body, [0, 0.48, 0.02], 'head')
  parts.sphere(fur, head, [0, 0.2, 0], [0.33, 0.28, 0.29])
  parts.sphere(cream, head, [0, 0.1, 0.17], [0.2, 0.14, 0.14])
  // Forehead stripes.
  parts.sphere(furDark, head, [0, 0.4, 0.14], [0.022, 0.06, 0.03], [-0.5, 0, 0])
  parts.sphere(furDark, head, [-0.075, 0.38, 0.14], [0.018, 0.05, 0.03], [-0.5, 0, 0.35])
  parts.sphere(furDark, head, [0.075, 0.38, 0.14], [0.018, 0.05, 0.03], [-0.5, 0, -0.35])

  const ears: Group[] = []
  for (const side of [-1, 1]) {
    const ear = parts.group(head, [side * 0.18, 0.37, -0.02])
    ear.rotation.z = -side * 0.32
    parts.mesh(parts.coneGeo, fur, ear, [0, 0.08, 0], [0.105, 0.18, 0.075])
    parts.mesh(parts.coneGeo, pink, ear, [0, 0.065, 0.03], [0.065, 0.12, 0.03])
    ears.push(ear)
  }

  const eyes = [
    buildEye(parts, head, [-0.125, 0.21, 0.245], 0.068, '#3a2216', '#4a2a1a'),
    buildEye(parts, head, [0.125, 0.21, 0.245], 0.068, '#3a2216', '#4a2a1a')
  ]
  parts.sphere(nose, head, [0, 0.14, 0.31], [0.026, 0.018, 0.016])
  parts.sphere(blush, head, [-0.2, 0.12, 0.21], [0.052, 0.03, 0.02], [0, -0.6, 0])
  parts.sphere(blush, head, [0.2, 0.12, 0.21], [0.052, 0.03, 0.02], [0, 0.6, 0])
  for (const side of [-1, 1]) {
    for (const tilt of [-0.12, 0.1]) {
      parts.mesh(parts.whiskerGeo, whisker, head, [side * 0.29, 0.12 + tilt * 0.25, 0.17], [0.0035, 0.13, 0.0035], [0, 0, side * (Math.PI / 2 + tilt)])
    }
  }

  const smile = buildSmile(parts, head, [0, 0.112, 0.305], '#7a3b2a')
  const mouthOpen = parts.sphere(parts.glossy('#b8434f', 0.5), head, [0, 0.09, 0.3], [0.032, 0.03, 0.012])

  return {
    body,
    head,
    armLeft,
    armRight,
    legLeft,
    legRight,
    earLeft: ears[0]!,
    earRight: ears[1]!,
    tail,
    eyes,
    smile,
    mouthOpen,
    glass: buildGlass(parts, armRight)
  }
}

/* -------------------------------------------------------------------- Pip */

function buildPip(parts: Parts, root: Group): Joints {
  const navy = parts.plush('#33406e', '#8fa0e0')
  const white = parts.plush('#fbf9f4', '#ffffff')
  const orange = parts.plush('#f7a531', '#ffd88a')
  const beak = parts.glossy('#f6a531', 0.35)
  const blush = parts.flat('#ff9aa8', 0.55)

  const legLeft = parts.group(root, [-0.1, 0.05, 0.06])
  const legRight = parts.group(root, [0.1, 0.05, 0.06])
  for (const leg of [legLeft, legRight]) parts.sphere(orange, leg, [0, -0.025, 0.04], [0.085, 0.035, 0.105])

  const body = parts.group(root, [0, 0, 0], 'body')
  parts.sphere(navy, body, [0, 0.29, 0], [0.3, 0.3, 0.27])
  parts.sphere(white, body, [0, 0.27, 0.11], [0.22, 0.24, 0.17])

  const tailRoot = parts.group(body, [0, 0.08, -0.25])
  parts.sphere(navy, tailRoot, [0, 0, -0.02], [0.08, 0.04, 0.07], [0.5, 0, 0])

  // Flippers hang from the shoulders and flap for waves and celebrations.
  const armLeft = parts.group(body, [-0.27, 0.4, 0])
  const armRight = parts.group(body, [0.27, 0.4, 0])
  armLeft.rotation.z = 0
  for (const [arm, side] of [
    [armLeft, -1],
    [armRight, 1]
  ] as const) {
    parts.sphere(navy, arm, [side * 0.03, -0.12, 0], [0.05, 0.15, 0.1], [0, 0, side * 0.25])
  }

  const head = parts.group(body, [0, 0.47, 0.01], 'head')
  parts.sphere(navy, head, [0, 0.2, 0], [0.31, 0.28, 0.29])
  // Heart-shaped face mask: two lobes around the eyes and a lower centre.
  parts.sphere(white, head, [-0.09, 0.2, 0.14], [0.15, 0.16, 0.15])
  parts.sphere(white, head, [0.09, 0.2, 0.14], [0.15, 0.16, 0.15])
  parts.sphere(white, head, [0, 0.11, 0.15], [0.17, 0.12, 0.14])
  // Tuft.
  parts.sphere(navy, head, [0, 0.49, 0], [0.05, 0.06, 0.05], [0, 0, 0.2])
  parts.sphere(navy, head, [0.05, 0.48, -0.03], [0.035, 0.05, 0.035], [0, 0, -0.5])

  const eyes = [
    buildEye(parts, head, [-0.1, 0.21, 0.27], 0.058, '#141a2e', '#141a2e'),
    buildEye(parts, head, [0.1, 0.21, 0.27], 0.058, '#141a2e', '#141a2e')
  ]
  parts.mesh(parts.coneGeo, beak, head, [0, 0.13, 0.31], [0.045, 0.08, 0.03], [Math.PI / 2, 0, 0])
  parts.sphere(blush, head, [-0.19, 0.12, 0.22], [0.05, 0.03, 0.02], [0, -0.6, 0])
  parts.sphere(blush, head, [0.19, 0.12, 0.22], [0.05, 0.03, 0.02], [0, 0.6, 0])

  const smile = parts.group(head, [0, 0.09, 0.3])
  const mouthOpen = parts.sphere(parts.glossy('#b8434f', 0.5), head, [0, 0.1, 0.295], [0.03, 0.022, 0.01])

  return {
    body,
    head,
    armLeft,
    armRight,
    legLeft,
    legRight,
    earLeft: null,
    earRight: null,
    tail: [tailRoot],
    eyes,
    smile,
    mouthOpen,
    glass: buildGlass(parts, armRight)
  }
}

/* ------------------------------------------------------------------- Bobo */

function buildBobo(parts: Parts, root: Group): Joints {
  const fur = parts.plush('#c98a52', '#f2c89a')
  const dark = parts.plush('#7c4f2e', '#c08a60')
  const muzzle = parts.plush('#93633d', '#d2a27a')
  const orange = parts.plush('#f59a2c', '#ffd39a')
  const leaf = parts.plush('#5fa64a', '#bfe7a8')
  const blush = parts.flat('#ff9aa0', 0.45)

  const legLeft = parts.group(root, [-0.15, 0.08, 0.1])
  const legRight = parts.group(root, [0.15, 0.08, 0.1])
  for (const leg of [legLeft, legRight]) parts.sphere(dark, leg, [0, -0.035, 0.03], [0.075, 0.055, 0.085])

  const body = parts.group(root, [0, 0, 0], 'body')
  parts.sphere(fur, body, [0, 0.29, -0.02], [0.35, 0.3, 0.3])

  const armLeft = parts.group(body, [-0.2, 0.3, 0.16])
  const armRight = parts.group(body, [0.2, 0.3, 0.16])
  for (const arm of [armLeft, armRight]) parts.mesh(parts.capsuleGeo, dark, arm, [0, -0.06, 0.02], [0.05, 0.06, 0.05])

  const head = parts.group(body, [0, 0.45, 0.03], 'head')
  parts.sphere(fur, head, [0, 0.2, 0], [0.31, 0.26, 0.28])
  parts.sphere(muzzle, head, [0, 0.13, 0.19], [0.18, 0.13, 0.12])
  parts.sphere(dark, head, [-0.04, 0.17, 0.3], [0.014, 0.02, 0.01], [0, 0, 0.4])
  parts.sphere(dark, head, [0.04, 0.17, 0.3], [0.014, 0.02, 0.01], [0, 0, -0.4])

  const ears: Group[] = []
  for (const side of [-1, 1]) {
    const ear = parts.group(head, [side * 0.22, 0.38, -0.03])
    parts.sphere(dark, ear, [0, 0.02, 0], [0.06, 0.05, 0.035])
    ears.push(ear)
  }

  // The signature mandarin, balanced with total serenity.
  const fruit = parts.group(head, [0, 0.47, 0.01])
  parts.sphere(orange, fruit, [0, 0.06, 0], [0.09, 0.075, 0.09])
  parts.mesh(parts.whiskerGeo, dark, fruit, [0, 0.14, 0], [0.008, 0.025, 0.008])
  parts.sphere(leaf, fruit, [0.035, 0.145, 0], [0.05, 0.012, 0.025], [0, 0.3, 0.35])

  const eyes = [
    buildEye(parts, head, [-0.15, 0.25, 0.225], 0.042, '#2a1a10', '#2a1a10'),
    buildEye(parts, head, [0.15, 0.25, 0.225], 0.042, '#2a1a10', '#2a1a10')
  ]
  parts.sphere(blush, head, [-0.21, 0.16, 0.19], [0.05, 0.03, 0.02], [0, -0.7, 0])
  parts.sphere(blush, head, [0.21, 0.16, 0.19], [0.05, 0.03, 0.02], [0, 0.7, 0])
  const smile = buildSmile(parts, head, [0, 0.085, 0.305], '#4e2c18', 0.02)
  const mouthOpen = parts.sphere(parts.glossy('#8e3a3a', 0.5), head, [0, 0.07, 0.3], [0.028, 0.024, 0.01])

  return {
    body,
    head,
    armLeft,
    armRight,
    legLeft,
    legRight,
    earLeft: ears[0]!,
    earRight: ears[1]!,
    tail: [],
    eyes,
    smile,
    mouthOpen,
    glass: buildGlass(parts, armRight)
  }
}

const TRAITS: Record<PetSpecies, PetTraits> = {
  mochi: { cadence: 1, waddle: 0.02, restingLid: 0, tail: true },
  pip: { cadence: 1.25, waddle: 0.12, restingLid: 0, tail: false },
  bobo: { cadence: 0.75, waddle: 0.03, restingLid: 0.42, tail: false }
}

const HEAD_TOP: Record<PetSpecies, number> = { mochi: 1.02, pip: 1.02, bobo: 1.08 }

export class ProceduralPetRig implements PetRig {
  readonly root = new Group()
  readonly headAnchor = new Object3D()
  readonly traits: PetTraits
  private readonly parts = new Parts()
  private readonly joints: Joints

  constructor(species: PetSpecies) {
    this.root.name = `pet:${species}`
    const builders: Record<PetSpecies, (parts: Parts, root: Group) => Joints> = { mochi: buildMochi, pip: buildPip, bobo: buildBobo }
    this.joints = builders[species](this.parts, this.root)
    this.traits = TRAITS[species]
    // Anchor rides on the head so effects follow head bobs and tilts.
    this.joints.head.add(this.headAnchor)
    this.headAnchor.position.set(0, HEAD_TOP[species] - 0.48, 0)
  }

  update(pose: PetPose): void {
    const j = this.joints
    this.root.position.y = pose.lift
    this.root.rotation.set(pose.pitch, pose.yaw, pose.roll)

    // Volume-preserving squash: taller means thinner.
    const widen = 1 / Math.sqrt(Math.max(pose.squash, 0.5))
    j.body.scale.set(widen, pose.squash, widen)
    j.body.rotation.x = pose.lean

    j.head.rotation.set(pose.headPitch, pose.headYaw, pose.headRoll)
    j.armLeft.rotation.set(pose.armLeft, 0, -pose.armLeftOut)
    j.armRight.rotation.set(pose.armRight, 0, pose.armRightOut)
    j.legLeft.rotation.x = pose.legLeft
    j.legRight.rotation.x = pose.legRight
    if (j.earLeft) j.earLeft.rotation.x = pose.earLeft
    if (j.earRight) j.earRight.rotation.x = pose.earRight

    // Tail chain: the base lifts, each further segment adds curl and sway.
    j.tail.forEach((segment, index) => {
      if (index === 0) {
        segment.rotation.set(-0.9 - pose.tailCurl * 0.3, pose.tailSway * 0.6, 0)
      } else {
        segment.rotation.set(-pose.tailCurl * 0.32, 0, pose.tailSway * 0.25 * (index / j.tail.length))
      }
    })

    for (const eye of j.eyes) {
      const open = pose.eyes === 'open' || pose.eyes === 'wide'
      eye.ball.visible = open
      eye.happyArc.visible = pose.eyes === 'happy'
      eye.closedArc.visible = pose.eyes === 'closed'
      if (open) {
        const wide = pose.eyes === 'wide' ? 1.18 : 1
        const lid = Math.min(Math.max(pose.lid, 0), 0.92)
        eye.ball.scale.set(eye.baseScaleY * 0.9 * wide, eye.baseScaleY * wide * (1 - lid), eye.baseScaleY * 0.5)
        eye.gaze.position.set(pose.lookX * 0.016, pose.lookY * 0.012 - lid * eye.baseScaleY * 0.25, 0)
      }
    }

    j.smile.visible = pose.mouth === 'smile'
    j.mouthOpen.visible = pose.mouth === 'open' || pose.mouth === 'o'
    if (j.mouthOpen.visible) j.mouthOpen.scale.y = pose.mouth === 'o' ? 0.035 : 0.026
    j.glass.visible = pose.prop === 'glass'
  }

  dispose(): void {
    for (const geometry of this.parts.geometries) geometry.dispose()
    for (const material of this.parts.materials) material.dispose()
    this.parts.geometries.clear()
    this.parts.materials.clear()
    this.root.removeFromParent()
  }
}
