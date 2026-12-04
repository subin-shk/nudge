/**
 * The contract between the pet's *animation* and its *body*.
 *
 * `PetAnimator` turns "the pet is walking, facing right, calm" into a `PetPose`
 * every frame. A `PetRig` turns that pose into transforms on a model. Keeping
 * the two apart is what lets the procedural character be replaced by a rigged
 * GLB later without touching behaviour, input or the window:
 *
 *   • ProceduralPetRig (today) maps each pose channel onto joints of a model
 *     built from primitives.
 *   • A GLB rig would implement the same interface — either by mapping pose
 *     channels onto named bones, or by ignoring most of the pose and
 *     cross-fading the `AnimationClip` named after `animation` with an
 *     `AnimationMixer`, using the pose only for gaze and facing.
 *
 * Conventions (both rigs must follow them):
 *   • `root` origin is at the centre of the feet, +Y up, facing +Z (camera).
 *   • Standing height is ~1 world unit; the stage scales the camera so 1 unit
 *     equals the user's chosen pet size in CSS pixels.
 */

import type { Object3D } from 'three'
import type { PetAnimation } from '@shared/types'

export type EyeMode = 'open' | 'wide' | 'happy' | 'closed'
export type MouthMode = 'smile' | 'open' | 'o' | 'flat'
export type PropMode = 'none' | 'glass'

/** One frame of body language. Angles in radians, distances in world units. */
export interface PetPose {
  /** Whole-body vertical offset (hops, jumps). */
  lift: number
  /** Facing: 0 = towards the viewer, +π/2 = towards screen-right. */
  yaw: number
  /** Whole-body roll (waddle) and pitch (stretch, lean). */
  roll: number
  pitch: number
  /** Torso squash & stretch: 1 = neutral, <1 squashed, >1 stretched. */
  squash: number
  /** Torso lean forward (+) / back (−) about the hips. */
  lean: number
  headYaw: number
  headPitch: number
  headRoll: number
  /** Arm swing about the shoulder: negative raises the arm forward/up. */
  armLeft: number
  armRight: number
  /** Arm spread away from the body (side raise). */
  armLeftOut: number
  armRightOut: number
  /** Leg swing about the hip. */
  legLeft: number
  legRight: number
  /** Tail side-to-side and how far it curls up. */
  tailSway: number
  tailCurl: number
  /** Ear twitch. */
  earLeft: number
  earRight: number
  /** 0 = eyes fully open, 1 = fully shut (blink / drowsy lids). */
  lid: number
  /** Gaze offset, −1..1 on each axis. */
  lookX: number
  lookY: number
  eyes: EyeMode
  mouth: MouthMode
  prop: PropMode
}

export interface PetRig {
  readonly root: Object3D
  /** A point just above the head, for effects (Zzz, sparkles) and the bubble. */
  readonly headAnchor: Object3D
  /** Distinct gait: the penguin waddles, the capybara plods. */
  readonly traits: PetTraits
  update(pose: PetPose, animation: PetAnimation, dt: number): void
  /** Release every GPU resource the rig created. */
  dispose(): void
}

export interface PetTraits {
  /** Walk-cycle frequency multiplier. */
  cadence: number
  /** Extra side-to-side roll while walking (penguin waddle). */
  waddle: number
  /** Resting eyelid — the capybara is permanently content. */
  restingLid: number
  /** Has a tail worth swishing. */
  tail: boolean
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
    headPitch: 0,
    headRoll: 0,
    armLeft: 0,
    armRight: 0,
    armLeftOut: 0,
    armRightOut: 0,
    legLeft: 0,
    legRight: 0,
    tailSway: 0,
    tailCurl: 0.5,
    earLeft: 0,
    earRight: 0,
    lid: 0,
    lookX: 0,
    lookY: 0,
    eyes: 'open',
    mouth: 'smile',
    prop: 'none'
  }
}
