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
 * Numeric pose channels are eased toward their targets with frame-rate
 * independent exponential smoothing, so switching from a walk to a sit blends
 * instead of snapping, whatever the frame rate.
 *
 * The things that make a character read as alive rather than animated:
 *   • blinking on an irregular 1.8–6 s schedule, sometimes a double blink,
 *   • small gaze saccades between fixed points, and eyes that follow the cursor
 *     when it is nearby,
 *   • a breathing squash that never stops, even mid-action.
 */

import type { PetAnimation } from '@shared/types'
import { neutralPose, type PetPose, type PetTraits } from './rig/types'

type NumericKey = {
  [K in keyof PetPose]: PetPose[K] extends number ? K : never
}[keyof PetPose]

const NUMERIC_KEYS: NumericKey[] = [
  'lift',
  'roll',
  'pitch',
  'squash',
  'lean',
  'headYaw',
  'headPitch',
  'headRoll',
  'armLeft',
  'armRight',
  'armLeftOut',
  'armRightOut',
  'legLeft',
  'legRight',
  'tailSway',
  'tailCurl',
  'earLeft',
  'earRight',
  'lookX',
  'lookY'
]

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
  private heading: { x: number; y: number } | null = null
  private side = 1
  private calm = false
  private reducedMotion = false

  private readonly pose: PetPose = neutralPose()
  private yaw = 0
  private spinStart = -1

  private nextBlinkAt = 0
  private blinkStart = -1
  private doubleBlink = false

  private nextSaccadeAt = 0
  private saccade = { x: 0, y: 0 }
  private pointer: { x: number; y: number; at: number } | null = null

  private nextEarTwitchAt = 0
  private earTwitchStart = -1
  private earTwitchLeft = true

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
    this.heading = heading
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
    if (animation === 'celebrate') this.spinStart = now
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

  /** Pointer position relative to the head, roughly −1..1; null when away. */
  setPointer(point: { x: number; y: number } | null, now: number): void {
    this.pointer = point ? { ...point, at: now } : null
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
      if (after === 'celebrate' && this.spinStart < now - 0.05) this.spinStart = now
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
    const s = Math.max(0, now - since)
    const target = this.target(animation, now, s)

    const rate = 1 - Math.exp(-dt * 16)
    for (const key of NUMERIC_KEYS) {
      this.pose[key] += (target[key] - this.pose[key]) * rate
    }
    this.pose.eyes = target.eyes
    this.pose.mouth = target.mouth
    this.pose.prop = target.prop
    // Eyelids are not smoothed: a blink is a fast, decisive event.
    this.pose.lid = target.lid

    // Facing turns more slowly than limbs move: a body has inertia.
    this.yaw += (target.yaw - this.yaw) * (1 - Math.exp(-dt * 7))
    let spin = 0
    if (this.spinStart >= 0) {
      const progress = (now - this.spinStart) / 0.9
      if (progress >= 1) this.spinStart = -1
      else spin = smoothstep(progress) * TAU
    }
    this.pose.yaw = this.yaw + (this.reducedMotion ? 0 : spin)
    return this.pose
  }

  /* ------------------------------------------------------------- targets */

  private target(animation: PetAnimation, t: number, s: number): PetPose {
    const p = neutralPose()
    const amp = this.reducedMotion ? 0.25 : this.calm ? 0.6 : 1
    const breathe = Math.sin(t * TAU * (this.calm ? 0.22 : 0.3))

    p.squash = 1 + 0.018 * breathe
    p.tailSway = 0.3 * Math.sin(t * 1.3) * amp
    p.tailCurl = 0.55
    p.headRoll = 0.035 * Math.sin(t * 0.7) * amp
    p.yaw = this.side * 0.24
    p.lid = this.traits.restingLid + (this.calm ? 0.12 : 0)

    this.applyGaze(p, t)
    this.applyEarTwitch(p, t)

    switch (animation) {
      case 'idle':
        break

      case 'sit':
        p.lift = -0.012
        p.squash = 0.95 + 0.012 * breathe
        p.legLeft = -0.85
        p.legRight = -0.85
        p.lean = -0.04
        p.tailCurl = 1.05
        p.headRoll = 0.1 * Math.sin(t * 0.45) * amp
        p.lid = Math.max(p.lid, 0.18)
        break

      case 'lookAround': {
        const sweep = Math.sin(s * 1.95)
        p.headYaw = 0.55 * sweep * amp
        p.headPitch = -0.05
        p.lookX = Math.sign(sweep) * Math.min(1, Math.abs(sweep) * 1.6)
        p.earLeft = -0.15
        p.earRight = -0.15
        break
      }

      case 'walk': {
        const phase = t * TAU * 2.1 * this.traits.cadence * (this.calm ? 0.8 : 1)
        const swing = Math.sin(phase)
        p.yaw = this.side * 1.0
        p.legLeft = 0.6 * swing * amp
        p.legRight = -0.6 * swing * amp
        p.armLeft = -0.4 * swing * amp
        p.armRight = 0.4 * swing * amp
        p.lift = 0.028 * Math.abs(swing) * amp
        p.roll = (this.traits.waddle + 0.03) * swing * amp
        p.squash = 1 + 0.025 * Math.cos(phase * 2) * amp
        p.lean = 0.08
        p.headPitch = -0.03
        p.tailSway = 0.5 * Math.sin(phase / 2) * amp
        p.tailCurl = 0.75
        p.lookX = this.side * 0.5
        break
      }

      case 'hop': {
        const period = 0.55 / this.traits.cadence
        const phase = (s % period) / period
        const air = Math.sin(Math.PI * phase)
        p.yaw = this.side * 1.0
        p.lift = 0.15 * air * amp
        p.squash = phase < 0.12 ? 0.86 : phase > 0.9 ? 0.9 : 1.06
        p.legLeft = -0.45 * air
        p.legRight = -0.45 * air
        p.armLeftOut = 0.55 * air * amp
        p.armRightOut = 0.55 * air * amp
        p.lean = 0.12
        p.tailCurl = 0.9
        p.lookX = this.side * 0.5
        break
      }

      case 'sleep':
        p.lift = -0.03
        p.squash = 0.88 + 0.03 * Math.sin(t * 1.6)
        p.pitch = 0.08
        p.headPitch = 0.35
        p.headRoll = 0.25
        p.legLeft = -0.9
        p.legRight = -0.9
        p.armLeft = 0.25
        p.armRight = 0.25
        p.tailCurl = 1.25
        p.tailSway = 0.08 * Math.sin(t * 0.8)
        p.eyes = 'closed'
        p.mouth = 'flat'
        p.yaw = this.side * 0.35
        p.lookX = 0
        p.lookY = 0
        break

      case 'wake': {
        const yawning = s < 0.9
        p.armLeft = yawning ? -2.5 : -0.3
        p.armRight = yawning ? -2.5 : -0.3
        p.armLeftOut = 0.3
        p.armRightOut = 0.3
        p.squash = yawning ? 1.08 : 1
        p.headPitch = yawning ? -0.2 : 0
        p.eyes = yawning ? 'closed' : 'open'
        p.mouth = yawning ? 'o' : 'smile'
        break
      }

      case 'happy': {
        const bounce = Math.abs(Math.sin(s * TAU * 1.6))
        p.lift = 0.06 * bounce * amp
        p.squash = 1 + 0.05 * bounce * amp
        p.armLeft = -2.2 * amp
        p.armRight = -2.2 * amp
        p.armLeftOut = 0.4 + 0.25 * Math.sin(s * 12)
        p.armRightOut = 0.4 - 0.25 * Math.sin(s * 12)
        p.tailSway = 0.7 * Math.sin(t * 9) * amp
        p.tailCurl = 1
        p.eyes = 'happy'
        p.mouth = 'open'
        break
      }

      case 'surprised': {
        const jump = s < 0.35 ? Math.sin((Math.PI * s) / 0.35) : 0
        p.lift = 0.12 * jump * amp
        p.squash = s < 0.35 ? 1.08 : 1
        p.armLeftOut = 0.7
        p.armRightOut = 0.7
        p.armLeft = -0.6
        p.armRight = -0.6
        p.earLeft = -0.35
        p.earRight = -0.35
        p.tailCurl = 1.3
        p.eyes = 'wide'
        p.mouth = 'o'
        p.lid = 0
        p.lookX = 0
        p.lookY = 0.2
        break
      }

      case 'stretch': {
        // Cyclical so a long eye-break reaction keeps breathing:
        // 2.2 s deep stretch, 1 s relaxed.
        const cycle = s % 3.2
        const depth = cycle < 2.2 ? smoothstep(cycle / 0.6) : 1 - smoothstep((cycle - 2.2) / 0.6)
        p.pitch = 0.32 * depth * amp
        p.lean = 0.22 * depth
        p.armLeft = -1.45 * depth
        p.armRight = -1.45 * depth
        p.headPitch = -0.45 * depth
        p.squash = 1 + 0.06 * depth
        p.tailCurl = 0.55 + 0.9 * depth
        p.eyes = depth > 0.4 ? 'closed' : 'open'
        p.mouth = depth > 0.4 ? 'o' : 'smile'
        break
      }

      case 'drink': {
        // Sip, lower the glass, smile, repeat.
        const cycle = s % 2.6
        const sipping = cycle < 1.1
        p.prop = 'glass'
        p.armRight = sipping ? -2.25 : -1.15
        p.armRightOut = sipping ? -0.25 : 0.05
        p.headPitch = sipping ? -0.28 : 0
        p.headYaw = sipping ? 0.12 : 0
        p.eyes = sipping ? 'closed' : 'happy'
        p.mouth = sipping ? 'flat' : 'smile'
        p.yaw = 0.15
        break
      }

      case 'celebrate': {
        const period = 0.5
        const phase = (s % period) / period
        const air = Math.sin(Math.PI * phase)
        p.lift = 0.14 * air * amp
        p.squash = phase < 0.1 ? 0.88 : 1.05
        p.armLeft = -2.6
        p.armRight = -2.6
        p.armLeftOut = 0.5 + 0.3 * Math.sin(s * 14)
        p.armRightOut = 0.5 - 0.3 * Math.sin(s * 14)
        p.legLeft = -0.35 * air
        p.legRight = -0.35 * air
        p.tailSway = 0.8 * Math.sin(t * 11) * amp
        p.tailCurl = 1.2
        p.eyes = 'happy'
        p.mouth = 'open'
        p.yaw = 0
        break
      }

      case 'wave':
        p.armRight = -2.5
        p.armRightOut = 0.5 + 0.38 * Math.sin(s * TAU * 2.1) * Math.max(amp, 0.5)
        p.headRoll = 0.14
        p.lean = -0.03
        p.eyes = 'happy'
        p.mouth = 'open'
        p.yaw = 0.1
        break

      case 'dragged':
        // Dangling: legs kick, arms out, a slight pendulum swing.
        p.squash = 1.07
        p.legLeft = 0.35 + 0.4 * Math.sin(t * 9) * amp
        p.legRight = 0.35 - 0.4 * Math.sin(t * 9) * amp
        p.armLeft = -0.7
        p.armRight = -0.7
        p.armLeftOut = 0.75
        p.armRightOut = 0.75
        p.roll = 0.12 * Math.sin(t * 3.2) * amp
        p.tailSway = 0.9 * Math.sin(t * 4)
        p.tailCurl = 0.3
        p.eyes = 'happy'
        p.mouth = 'open'
        p.yaw = 0
        break
    }

    this.applyBlink(p, t)
    return p
  }

  private applyGaze(p: PetPose, t: number): void {
    const pointerFresh = this.pointer && t - this.pointer.at < 1.5
    if (pointerFresh && this.pointer) {
      p.lookX = Math.max(-1, Math.min(1, this.pointer.x))
      p.lookY = Math.max(-1, Math.min(1, this.pointer.y))
      p.headYaw = 0.22 * p.lookX
      p.headPitch = -0.12 * p.lookY
      return
    }
    if (t >= this.nextSaccadeAt) {
      // Mostly look ahead; now and then glance somewhere else.
      this.saccade = Math.random() < 0.45 ? { x: 0, y: 0 } : { x: (Math.random() * 2 - 1) * 0.8, y: (Math.random() * 2 - 1) * 0.45 }
      this.nextSaccadeAt = t + 1.2 + Math.random() * 2.4
    }
    p.lookX = this.saccade.x
    p.lookY = this.saccade.y
  }

  private applyEarTwitch(p: PetPose, t: number): void {
    if (t >= this.nextEarTwitchAt) {
      this.earTwitchStart = t
      this.earTwitchLeft = Math.random() < 0.5
      this.nextEarTwitchAt = t + 4 + Math.random() * 9
    }
    const since = t - this.earTwitchStart
    if (since >= 0 && since < 0.25) {
      const flick = Math.sin((Math.PI * since) / 0.25) * 0.35
      if (this.earTwitchLeft) p.earLeft -= flick
      else p.earRight -= flick
    }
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
