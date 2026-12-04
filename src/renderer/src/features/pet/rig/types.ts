/**
 * The contract between the pet's *animation* and its *body*.
 *
 * `PetAnimator` turns "the pet is walking, facing right, calm" into a `PetPose`
 * every frame; a `PetRig` turns that pose into transforms on a model. Keeping
 * the two apart is what lets the character be replaced without touching
 * behaviour, input or the window:
 *
 *   • SpritePetRig (today) shows a drawing from the reference artwork per
 *     state and moves it with the pose's lift, squash, tilt and facing.
 *   • A GLB rig would implement the same interface, cross-fading the
 *     `AnimationClip` named after `animation` with an `AnimationMixer` and
 *     using the pose for facing and whole-body motion.
 *
 * Conventions (every rig must follow them):
 *   • `root` origin is at the centre of the feet, +Y up, facing +Z (camera).
 *   • Standing height is ~1 world unit; the stage scales the camera so 1 unit
 *     equals the user's chosen pet size in CSS pixels.
 */

import type { Object3D } from 'three'
import type { PetAnimation } from '@shared/types'

export type EyeMode = 'open' | 'wide' | 'happy' | 'closed'

/** One frame of body language. Angles in radians, distances in world units. */
export interface PetPose {
  /** Whole-body vertical offset (hops, jumps). */
  lift: number
  /** Facing: 0 = towards the viewer, +π/2 = towards screen-right. */
  yaw: number
  /** Whole-body roll (waddle, sway) and pitch (stretch). */
  roll: number
  pitch: number
  /** Squash & stretch: 1 = neutral, <1 squashed, >1 stretched. */
  squash: number
  /** Lean forward (+) / back (−). */
  lean: number
  /** Glancing one way or the other (look around, dance turns). */
  headYaw: number
  headRoll: number
  /** Walk cycle, −1..1: positive while the left foot is up. */
  step: number
  /** 0 = eyes fully open, 1 = fully shut (blink). */
  lid: number
  eyes: EyeMode
}

export interface PetRig {
  readonly root: Object3D
  /** A point just above the head, for effects (Zzz, sparkles) and props. */
  readonly headAnchor: Object3D
  readonly traits: PetTraits
  update(pose: PetPose, animation: PetAnimation, dt: number): void
  /** Release every GPU resource the rig created. */
  dispose(): void
}

/** Distinct gait: the penguin waddles quickly, the capybara plods. */
export interface PetTraits {
  /** Walk-cycle frequency multiplier. */
  cadence: number
  /** Extra side-to-side roll while walking. */
  waddle: number
}

export function neutralPose(): PetPose {
  return {
    lift: 0,
    yaw: 0,
    roll: 0,
    pitch: 0,
    squash: 1,
    lean: 0,
    headYaw: 0,
    headRoll: 0,
    step: 0,
    lid: 0,
    eyes: 'open'
  }
}
