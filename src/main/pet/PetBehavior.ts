/**
 * The desktop pet's behaviour brain.
 *
 * Main owns the clock (see docs/ARCHITECTURE.md), so the pet's decisions are
 * driven by the app's existing 1 Hz heartbeat plus discrete events — a reminder
 * fired, the user clicked, a drag ended, a walk arrived. There is no timer in
 * here at all, which keeps the brain deterministic and unit-testable with a fake
 * clock and a seeded random source.
 *
 * The brain decides *what* the pet is doing; it speaks to the outside world
 * through two narrow ports:
 *
 *   PetEnvironment — where am I, and how much room is there?
 *   PetActuator    — play this animation, walk there, say this.
 *
 * `PetWindow` implements both over Electron. The renderer only ever hears about
 * state *changes*, never per-frame updates.
 *
 *            ┌────── decide() every 3–9 s (8–16 s while focusing) ──────┐
 *            ▼                                                          │
 *   ┌──────┐   walk/hop 42%   ┌────────┐  arrived   ┌──────┐            │
 *   │ idle │─────────────────▶│ moving │───────────▶│ idle │────────────┘
 *   └──────┘   lookAround,    └────────┘            └──────┘
 *      │       sit, stretch,
 *      │       wave (timed actions)
 *      │ user idle ≥ sleepAfter          reminder ─▶ alert (holds, no roaming)
 *      ▼                                 dismiss  ─▶ celebrate ─▶ idle
 *   ┌───────┐  user back  ┌──────┐       drag     ─▶ dragged ─▶ happy ─▶ idle
 *   │ sleep │────────────▶│ wake │
 *   └───────┘             └──────┘
 *
 * Following the pointer (when enabled) replaces wandering: the window watches
 * the cursor and, when it is far away and `canFollow()` says the pet is free,
 * starts a chase (`startFollow`) that ends in `arrived` like any trip.
 */

import type { PetAction, PetAnimation } from '@shared/types'
import {
  pickRoamTarget,
  planTravel,
  walkSpeed,
  type Point,
  type Random,
  type Rect,
  type Size
} from './petGeometry'

export interface PetEnvironment {
  position(): Point
  workArea(): Rect
  windowSize(): Size
}

export type Gait = 'walk' | 'hop'

export interface PetActuator {
  animate(animation: PetAnimation, heading: Point | null, calm: boolean): void
  /** Travel to `target` over `durationMs`; call `PetBehavior.arrived` when done. */
  moveTo(target: Point, durationMs: number): void
  /** Stop any travel in progress, where it is. */
  halt(): void
  /** `null` hides the bubble. */
  bubble(message: string | null, emoji: string | undefined, holdMs: number): void
}

export interface PetBehaviorConfig {
  roaming: boolean
  reducedMotion: boolean
  sleepAfterSeconds: number
  /** Character height in DIP — movement speed scales with it. */
  size: number
  speed: number
  /** 0..1 — how often a trip is hopped rather than walked (the penguin hops). */
  hopBias: number
  speechBubbles: boolean
  /** Follow the mouse pointer (the window drives the chase; the brain says when). */
  follow: boolean
}

export type PetMode = 'idle' | 'action' | 'moving' | 'alert' | 'sleeping' | 'dragging'

/** How long a reminder keeps the pet attentive if nobody responds. */
export const ALERT_HOLD_MS = 2 * 60_000
/** Grace period after a drop before the pet wanders off from where it was put. */
const AFTER_DROP_DELAY_MS: [number, number] = [12_000, 22_000]
const NORMAL_DELAY_MS: [number, number] = [3_000, 9_000]
const CALM_DELAY_MS: [number, number] = [8_000, 16_000]
/** User input within this many seconds counts as "back at the keyboard". */
const WAKE_IDLE_SECONDS = 3

type ActionChoice = 'walk' | 'lookAround' | 'sit' | 'stretch' | 'wave' | 'idle'

/** What each hover action looks like, and for how long it holds the pet still. */
export const ACTIVITIES: Record<PetAction, { animation: PetAnimation; durationMs: number }> = {
  feed: { animation: 'eat', durationMs: 4300 },
  dance: { animation: 'dance', durationMs: 4200 },
  pat: { animation: 'pat', durationMs: 3000 },
  play: { animation: 'play', durationMs: 6000 }
}

/** Map a reminder kind to the reaction that reads as that reminder. */
export function reactionFor(kind: string): PetAnimation {
  switch (kind) {
    case 'water':
      return 'drink'
    case 'eyeCare':
    case 'blink':
    case 'stretch':
    case 'standUp':
      return 'stretch'
    case 'greeting':
      return 'wave'
    default:
      return 'surprised'
  }
}

export class PetBehavior {
  private mode: PetMode = 'idle'
  private animation: PetAnimation = 'idle'
  /** When a timed action / alert / move safety window ends (epoch ms). */
  private until = 0
  private nextDecisionAt = 0
  private focusActive = false
  private lastIdleSeconds = 0
  private started = false
  /** The current move is a chase after the pointer, not a roam trip. */
  private following = false
  /** The current timed action is a pastime the pet chose itself, so the pointer may interrupt it. */
  private interruptible = false

  constructor(
    private readonly env: PetEnvironment,
    private readonly actuator: PetActuator,
    private config: PetBehaviorConfig,
    private readonly random: Random = Math.random
  ) {}

  /* --------------------------------------------------------------- queries */

  get currentMode(): PetMode {
    return this.mode
  }

  get currentAnimation(): PetAnimation {
    return this.animation
  }

  get calm(): boolean {
    return this.focusActive
  }

  get isFollowing(): boolean {
    return this.mode === 'moving' && this.following
  }

  /**
   * May the pet set off after the pointer now? Only when it is free: not
   * delivering a reminder, being dragged, doing something the user asked for,
   * asleep, or keeping still for a focus session.
   */
  canFollow(): boolean {
    if (!this.started || !this.config.follow || this.config.reducedMotion || this.focusActive) return false
    if (this.mode === 'idle') return true
    if (this.mode === 'action') return this.interruptible
    return this.mode === 'moving' && !this.following
  }

  /** The window has started chasing the pointer. */
  startFollow(heading: Point | null, gait: Gait): void {
    if (!this.canFollow()) return
    if (this.mode === 'moving') this.actuator.halt()
    this.mode = 'moving'
    this.following = true
    // No safety deadline: the window drives the chase and ends it with `arrived`.
    this.until = Number.POSITIVE_INFINITY
    this.play(gait, heading)
  }

  /** Mid-chase change of direction or gait. */
  followHeading(heading: Point | null, gait: Gait): void {
    if (!this.isFollowing) return
    this.play(gait, heading)
  }

  /* ------------------------------------------------------------- lifecycle */

  start(now: number): void {
    this.started = true
    this.toIdle(now, this.delay(NORMAL_DELAY_MS))
  }

  configure(config: PetBehaviorConfig, now: number): void {
    const roamingTurnedOff = (this.following ? !config.follow : this.config.roaming && !config.roaming)
    const motionReduced = !this.config.reducedMotion && config.reducedMotion
    this.config = config
    if ((roamingTurnedOff || motionReduced) && this.mode === 'moving') {
      this.actuator.halt()
      this.toIdle(now, this.delay(NORMAL_DELAY_MS))
    }
  }

  /** The 1 Hz heartbeat. */
  tick(now: number, idleSeconds: number): void {
    if (!this.started) return
    const wasIdleFor = this.lastIdleSeconds
    this.lastIdleSeconds = idleSeconds
    if (this.mode === 'dragging') return

    if (this.mode === 'sleeping') {
      if (idleSeconds < WAKE_IDLE_SECONDS || idleSeconds < wasIdleFor) this.wake(now)
      return
    }

    // A pending reminder keeps the pet awake: it is waiting for you.
    if (this.mode !== 'alert' && idleSeconds >= this.config.sleepAfterSeconds) {
      this.sleep()
      return
    }

    if ((this.mode === 'action' || this.mode === 'alert' || this.mode === 'moving') && now >= this.until) {
      if (this.mode === 'moving') this.actuator.halt()
      if (this.mode === 'alert') this.actuator.bubble(null, undefined, 0)
      this.toIdle(now, this.delay(this.focusActive ? CALM_DELAY_MS : NORMAL_DELAY_MS))
      return
    }

    if (this.mode === 'idle' && now >= this.nextDecisionAt) this.decide(now)
  }

  /** The window finished the trip it was sent on. */
  arrived(now: number): void {
    if (this.mode !== 'moving') return
    // Reached the pointer: keep it company for a moment before doing anything else.
    if (this.following) this.nextDecisionAt = Math.max(this.nextDecisionAt, now + this.delay(NORMAL_DELAY_MS))
    this.toIdle(now, this.delay(this.focusActive ? CALM_DELAY_MS : NORMAL_DELAY_MS))
  }

  setFocus(active: boolean, now: number): void {
    if (this.focusActive === active) return
    this.focusActive = active
    if (active && this.mode === 'moving') {
      // Focus started: stop where you are and settle down quietly.
      this.actuator.halt()
      this.toIdle(now, this.delay(CALM_DELAY_MS))
      return
    }
    // Re-send the current pose so the renderer switches calm mode on/off.
    this.actuator.animate(this.animation, null, this.focusActive)
  }

  /* -------------------------------------------------------------- reactions */

  /** A reminder fired: react in character and hold until it is dealt with. */
  react(kind: string, message: string, emoji: string, now: number): void {
    if (this.mode === 'dragging') return
    if (this.mode === 'moving') this.actuator.halt()
    this.mode = 'alert'
    this.following = false
    this.until = now + ALERT_HOLD_MS
    this.play(reactionFor(kind))
    if (this.config.speechBubbles) this.actuator.bubble(message, emoji, ALERT_HOLD_MS)
  }

  /** The pending reminder was handled (completed, skipped, break finished). */
  dismiss(celebrate: boolean, now: number): void {
    if (this.mode === 'dragging') return
    this.actuator.bubble(null, undefined, 0)
    if (this.mode === 'sleeping' && !celebrate) return
    if (celebrate) {
      this.startAction('celebrate', now, 2600)
    } else if (this.mode === 'alert') {
      this.toIdle(now, this.delay(NORMAL_DELAY_MS))
    }
  }

  /** A one-off flourish: focus done, goal met, achievement unlocked. */
  perform(animation: PetAnimation, now: number, message?: string): void {
    if (this.mode === 'dragging' || this.mode === 'alert') return
    if (this.mode === 'moving') this.actuator.halt()
    this.startAction(animation, now, animation === 'celebrate' ? 2600 : 2000)
    if (message && this.config.speechBubbles) this.actuator.bubble(message, undefined, 4000)
  }

  /** The user clicked the pet and there was nothing pending to acknowledge. */
  poke(now: number, message?: string): void {
    if (this.mode === 'dragging') return
    if (this.mode === 'moving') this.actuator.halt()
    if (this.mode === 'alert') return // the click is handled as an acknowledgement upstream
    this.startAction(this.mode === 'sleeping' ? 'wake' : 'happy', now, 1800)
    if (message && this.config.speechBubbles) this.actuator.bubble(message, undefined, 3500)
  }

  /**
   * The user chose a hover action. It wakes a sleeping pet, stops a walk, and
   * takes precedence over a pending reminder's pose (the reminder itself stays
   * pending in the engine; only the pose changes).
   */
  activity(action: PetAction, now: number, message?: string): void {
    if (this.mode === 'dragging') return
    const activity = ACTIVITIES[action]
    if (!activity) return
    if (this.mode === 'moving') this.actuator.halt()
    this.startAction(activity.animation, now, activity.durationMs)
    if (message && this.config.speechBubbles) this.actuator.bubble(message, undefined, activity.durationMs)
  }

  dragStart(): void {
    if (this.mode === 'moving') this.actuator.halt()
    this.mode = 'dragging'
    this.following = false
    this.play('dragged')
  }

  dragEnd(now: number): void {
    if (this.mode !== 'dragging') return
    this.startAction('happy', now, 1300)
    // Whoever put it there probably wants it there for a moment.
    this.nextDecisionAt = this.until + this.delay(AFTER_DROP_DELAY_MS)
  }

  /* -------------------------------------------------------------- internals */

  private play(animation: PetAnimation, heading: Point | null = null): void {
    this.animation = animation
    this.actuator.animate(animation, heading, this.focusActive)
  }

  private startAction(animation: PetAnimation, now: number, durationMs: number, interruptible = false): void {
    this.mode = 'action'
    this.following = false
    this.interruptible = interruptible
    this.until = now + durationMs
    this.nextDecisionAt = this.until + this.delay(NORMAL_DELAY_MS)
    this.play(animation)
  }

  private toIdle(now: number, delayMs: number): void {
    this.mode = 'idle'
    this.following = false
    // Keep a later decision time if one was set on purpose (the post-drop grace).
    this.nextDecisionAt = Math.max(now + delayMs, this.nextDecisionAt)
    this.play(this.focusActive ? 'sit' : 'idle')
  }

  private sleep(): void {
    if (this.mode === 'moving') this.actuator.halt()
    this.actuator.bubble(null, undefined, 0)
    this.mode = 'sleeping'
    this.following = false
    this.play('sleep')
  }

  private wake(now: number): void {
    this.startAction('wake', now, 1500)
  }

  private delay([min, max]: [number, number]): number {
    return Math.round(min + this.random() * (max - min))
  }

  private canRoam(): boolean {
    // Following replaces wandering: a pet keeping you company does not wander off.
    return this.config.roaming && !this.config.follow && !this.config.reducedMotion && !this.focusActive
  }

  private choose(): ActionChoice {
    const weights: Array<[ActionChoice, number]> = this.focusActive
      ? // Calm: no travel, no flourishes — present but out of the way.
        [
          ['idle', 50],
          ['sit', 30],
          ['lookAround', 20]
        ]
      : [
          ['walk', this.canRoam() ? 42 : 0],
          ['lookAround', 18],
          ['sit', 14],
          ['stretch', this.config.reducedMotion ? 0 : 7],
          ['wave', this.config.reducedMotion ? 0 : 4],
          ['idle', 15]
        ]
    const total = weights.reduce((sum, [, weight]) => sum + weight, 0)
    let roll = this.random() * total
    for (const [choice, weight] of weights) {
      if (weight <= 0) continue
      roll -= weight
      if (roll < 0) return choice
    }
    return 'idle'
  }

  private decide(now: number): void {
    const choice = this.choose()
    switch (choice) {
      case 'walk':
        this.travel(now)
        return
      case 'lookAround':
        this.startAction('lookAround', now, 3200, true)
        return
      case 'sit':
        this.startAction('sit', now, Math.round(6000 + this.random() * 8000), true)
        return
      case 'stretch':
        this.startAction('stretch', now, 2600, true)
        return
      case 'wave':
        this.startAction('wave', now, 2000, true)
        return
      default:
        this.toIdle(now, this.delay(this.focusActive ? CALM_DELAY_MS : NORMAL_DELAY_MS))
    }
  }

  private travel(now: number): void {
    const size = this.env.windowSize()
    const from = this.env.position()
    const target = pickRoamTarget(this.env.workArea(), size, from, this.random)
    const hop = this.random() < this.config.hopBias || Math.hypot(target.x - from.x, target.y - from.y) < 130
    const speed = walkSpeed(this.config.size, this.config.speed) * (hop ? 1.5 : 1)
    const plan = planTravel(from, target, speed)
    if (plan.durationMs === 0) {
      this.toIdle(now, this.delay(NORMAL_DELAY_MS))
      return
    }
    this.mode = 'moving'
    // Safety net: if `arrived` is never reported, the heartbeat ends the trip.
    this.until = now + plan.durationMs + 2000
    this.play(hop ? 'hop' : 'walk', plan.heading)
    this.actuator.moveTo(target, plan.durationMs)
  }
}
