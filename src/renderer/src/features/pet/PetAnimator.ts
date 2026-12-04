/**
 * Procedural body language: turns "what the pet is doing" into a `PetPose`
 * every frame.
 *
 * Two sources of state:
 *   • `setState` — the authoritative animation from main's behaviour brain.
 *   • `play` / `hold` — short local reactions the renderer starts itself the
 *     instant the user clicks or grabs the pet, so feedback never waits for an
 *     IPC round trip. When a local reaction ends, the authoritative state shows
 *     again.
 *
 * Numeric channels are eased toward their targets with frame-rate independent
 * exponential smoothing, so switching from a walk to a sit blends instead of
 * snapping. Blinks come on an irregular 1.8–6 s schedule, sometimes doubled,
 * and a breathing squash never stops, even mid-action.
 */

import type { PetAnimation } from '@shared/types'
import { neutralPose, type PetPose, type PetTraits } from './rig/types'
import { BEAT_SECONDS, biteIndex, biteProgress, BITES, patContact, playToy } from './activityTiming'

type NumericKey = {
  [K in keyof PetPose]: PetPose[K] extends number ? K : never
}[keyof PetPose]

const SMOOTHED: NumericKey[] = ['lift', 'roll', 'pitch', 'squash', 'lean', 'headYaw', 'headRoll', 'step']

/** Poses during which the pet barely moves — the stage can render less often. */
const RESTFUL: ReadonlySet<PetAnimation> = new Set<PetAnimation>(['sleep', 'sit'])

const TAU = Math.PI * 2

const smoothstep = (x: number): number => {
  const t = Math.min(Math.max(x, 0), 1)
  return t * t * (3 - 2 * t)
}

export class PetAnimator {
  private base: PetAnimation = 'idle'
  private baseSince = 0
  private override: { animation: PetAnimation; since: number; until: number } | null = null
  private side = 1
  private calm = false
  private reducedMotion = false

  private readonly pose: PetPose = neutralPose()
  private yaw = 0

  private nextBlinkAt = 0
  private blinkStart = -1
  private doubleBlink = false

  private changedAt = 0
  private changeListener: ((animation: PetAnimation) => void) | null = null

  constructor(private traits: PetTraits) {}

  setTraits(traits: PetTraits): void {
    this.traits = traits
  }

  configure(options: { reducedMotion: boolean }): void {
    this.reducedMotion = options.reducedMotion
  }

  /** Effects hook: called whenever the *visible* animation changes. */
  onChange(listener: (animation: PetAnimation) => void): void {
    this.changeListener = listener
  }

  setState(animation: PetAnimation, heading: { x: number; y: number } | null, calm: boolean, now: number): void {
    const before = this.current(now)
    if (animation !== this.base) this.baseSince = now
    this.base = animation
    this.calm = calm
    if (heading && Math.abs(heading.x) > 0.15) this.side = heading.x > 0 ? 1 : -1
    if (this.override?.animation === 'dragged' && animation !== 'dragged') {
      // Main has taken over after a drop — the local hold is finished.
      this.override = null
    }
    this.notifyIfChanged(before, now)
  }

  /** A short local reaction. */
  play(animation: PetAnimation, durationMs: number, now: number): void {
    const before = this.current(now)
    this.override = { animation, since: now, until: now + durationMs / 1000 }
    this.notifyIfChanged(before, now, true)
  }

  /** A local reaction held until `release` (dragging). */
  hold(animation: PetAnimation, now: number): void {
    this.play(animation, 60 * 60_000, now)
  }

  release(now: number): void {
    const before = this.current(now)
    this.override = null
    this.notifyIfChanged(before, now)
  }

  current(now: number): PetAnimation {
    if (this.override && now < this.override.until) return this.override.animation
    return this.base
  }

  /** True while little is moving, so the stage may lower its frame rate. */
  isRestful(now: number): boolean {
    return RESTFUL.has(this.current(now)) && now - this.changedAt > 1
  }

  private notifyIfChanged(before: PetAnimation, now: number, force = false): void {
    const after = this.current(now)
    if (after !== before || force) {
      this.changedAt = now
      this.changeListener?.(after)
    }
  }

  /** Advance to time `now` (seconds) and return the pose to render. */
  update(now: number, dt: number): PetPose {
    if (this.override && now >= this.override.until) {
      const finished = this.override.animation
      this.override = null
      if (finished !== this.base) {
        this.changedAt = now
        this.changeListener?.(this.base)
      }
    }

    const animation = this.current(now)
    const since = this.override && animation === this.override.animation ? this.override.since : this.baseSince
    const target = this.target(animation, now, Math.max(0, now - since))

    const rate = 1 - Math.exp(-dt * 16)
    for (const key of SMOOTHED) {
      this.pose[key] += (target[key] - this.pose[key]) * rate
    }
    this.pose.eyes = target.eyes
    // Eyelids are not smoothed: a blink is a fast, decisive event.
    this.pose.lid = target.lid

    // Facing turns more slowly than the body moves: it has inertia.
    this.yaw += (target.yaw - this.yaw) * (1 - Math.exp(-dt * 7))
    this.pose.yaw = this.yaw
    return this.pose
  }

  /* ------------------------------------------------------------- targets */

  private target(animation: PetAnimation, t: number, s: number): PetPose {
    const p = neutralPose()
    const amp = this.reducedMotion ? 0.25 : this.calm ? 0.6 : 1
    const breathe = Math.sin(t * TAU * (this.calm ? 0.22 : 0.3))

    p.squash = 1 + 0.018 * breathe
    p.headRoll = 0.035 * Math.sin(t * 0.7) * amp
    p.yaw = this.side * 0.24
    p.lid = this.calm ? 0.12 : 0

    switch (animation) {
      case 'idle':
        break

      case 'sit':
        p.lift = -0.012
        p.squash = 0.95 + 0.012 * breathe
        p.lean = -0.04
        p.headRoll = 0.1 * Math.sin(t * 0.45) * amp
        p.lid = Math.max(p.lid, 0.18)
        break

      case 'lookAround':
        p.headYaw = 0.55 * Math.sin(s * 1.95) * amp
        break

      case 'walk': {
        const swing = Math.sin(t * TAU * 2.1 * this.traits.cadence * (this.calm ? 0.8 : 1))
        p.yaw = this.side * 1.0
        p.step = swing * amp
        p.lift = 0.028 * Math.abs(swing) * amp
        p.roll = (this.traits.waddle + 0.03) * swing * amp
        p.squash = 1 + 0.025 * (1 - 2 * swing * swing) * amp
        p.lean = 0.08
        break
      }

      case 'hop': {
        const period = 0.55 / this.traits.cadence
        const phase = (s % period) / period
        p.yaw = this.side * 1.0
        p.lift = 0.15 * Math.sin(Math.PI * phase) * amp
        p.squash = phase < 0.12 ? 0.86 : phase > 0.9 ? 0.9 : 1.06
        p.lean = 0.12
        break
      }

      case 'sleep':
        p.lift = -0.03
        p.squash = 0.88 + 0.03 * Math.sin(t * 1.6)
        p.pitch = 0.08
        p.headRoll = 0.25
        p.eyes = 'closed'
        p.yaw = this.side * 0.35
        break

      case 'wake': {
        const yawning = s < 0.9
        p.squash = yawning ? 1.08 : 1
        p.eyes = yawning ? 'closed' : 'open'
        break
      }

      case 'happy': {
        const bounce = Math.abs(Math.sin(s * TAU * 1.6))
        p.lift = 0.06 * bounce * amp
        p.squash = 1 + 0.05 * bounce * amp
        p.eyes = 'happy'
        break
      }

      case 'surprised': {
        const jump = s < 0.35 ? Math.sin((Math.PI * s) / 0.35) : 0
        p.lift = 0.12 * jump * amp
        p.squash = s < 0.35 ? 1.08 : 1
        p.eyes = 'wide'
        p.lid = 0
        break
      }

      case 'stretch': {
        // Cyclical so a long eye-break reaction keeps breathing:
        // 2.2 s deep stretch, 1 s relaxed.
        const cycle = s % 3.2
        const depth = cycle < 2.2 ? smoothstep(cycle / 0.6) : 1 - smoothstep((cycle - 2.2) / 0.6)
        p.pitch = 0.32 * depth * amp
        p.lean = 0.22 * depth
        p.squash = 1 + 0.06 * depth
        p.eyes = depth > 0.4 ? 'closed' : 'open'
        break
      }

      case 'drink':
        // Sip with eyes shut, lower, smile, repeat.
        p.eyes = s % 2.6 < 1.1 ? 'closed' : 'happy'
        p.yaw = 0.15
        break

      case 'celebrate': {
        const phase = (s % 0.5) / 0.5
        p.lift = 0.14 * Math.sin(Math.PI * phase) * amp
        p.squash = phase < 0.1 ? 0.88 : 1.05
        p.eyes = 'happy'
        p.yaw = 0
        break
      }

      case 'wave':
        p.headRoll = 0.14
        p.lean = -0.03
        p.eyes = 'happy'
        p.yaw = 0.1
        break

      case 'dragged':
        // Dangling: a slight pendulum swing.
        p.squash = 1.07
        p.roll = 0.12 * Math.sin(t * 3.2) * amp
        p.eyes = 'happy'
        p.yaw = 0
        break

      case 'eat': {
        // Lean over the snack (in front, to the right), take a bite, chew.
        p.yaw = 0.6
        if (biteIndex(s) >= BITES) {
          p.eyes = 'happy'
          p.lean = -0.04
          p.squash = 1.02 + 0.015 * breathe
          break
        }
        const progress = biteProgress(s)
        const lunge = progress < 0.4 ? Math.sin((Math.PI * progress) / 0.4) : 0
        p.lean = 0.12 + 0.3 * lunge * amp
        p.pitch = 0.1 * lunge
        if (progress >= 0.4) {
          p.squash = 1 + 0.035 * Math.sin(s * 22) * amp
          p.eyes = 'closed'
        }
        break
      }

      case 'dance': {
        const beat = s / BEAT_SECONDS
        const bounce = Math.abs(Math.sin(Math.PI * beat))
        p.lift = 0.09 * bounce * amp
        p.squash = bounce < 0.25 ? 0.92 : 1.04
        p.roll = 0.2 * Math.sin((Math.PI * beat) / 2) * amp
        // Face one way for two beats, then the other: the drawing flips with it.
        p.headYaw = 0.45 * (Math.floor(beat / 2) % 2 === 0 ? 1 : -1)
        p.headRoll = 0.1 * Math.sin(Math.PI * beat)
        p.eyes = 'happy'
        p.yaw = 0
        break
      }

      case 'pat': {
        const contact = patContact(s)
        p.squash = 1 - 0.07 * contact * amp
        p.lift = -0.006 * contact
        p.headRoll = 0.08 * Math.sin(s * 2.2)
        p.lean = -0.03
        p.eyes = 'happy'
        p.yaw = 0
        break
      }

      case 'play': {
        // Face the toy and pounce whenever it rolls past.
        const toy = playToy(this.reducedMotion ? s * 0.4 : s)
        const near = Math.max(0, 1 - Math.abs(toy.x) / 0.25)
        p.yaw = toy.x >= 0 ? 1 : -1
        p.lift = 0.08 * near * near * amp
        p.squash = near > 0.6 ? 1.05 : 1 - 0.04 * (1 - near)
        p.lean = 0.12 + 0.1 * (1 - near)
        p.eyes = 'wide'
        p.lid = 0
        break
      }
    }

    this.applyBlink(p, t)
    return p
  }

  private applyBlink(p: PetPose, t: number): void {
    if (p.eyes !== 'open') return
    if (this.nextBlinkAt === 0) this.nextBlinkAt = t + 1 + Math.random() * 2
    if (t >= this.nextBlinkAt && this.blinkStart < 0) {
      this.blinkStart = t
      this.doubleBlink = Math.random() < 0.2
    }
    if (this.blinkStart < 0) return
    const duration = 0.14
    const since = t - this.blinkStart
    const total = this.doubleBlink ? duration * 2.4 : duration
    if (since >= total) {
      this.blinkStart = -1
      this.nextBlinkAt = t + 1.8 + Math.random() * 4.2
      return
    }
    const local = this.doubleBlink && since > duration * 1.4 ? since - duration * 1.4 : since
    const closure = local < duration ? Math.sin((Math.PI * local) / duration) : 0
    p.lid = Math.max(p.lid, closure)
  }
}
