/**
 * The desktop pet's behaviour brain, driven with a fake clock, a seeded random
 * source and a recording actuator — no Electron, no window.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import type { PetAnimation } from '@shared/types'
import {
  ACTIVITIES,
  ALERT_HOLD_MS,
  PetBehavior,
  reactionFor,
  type PetActuator,
  type PetBehaviorConfig,
  type PetEnvironment
} from '@main/pet/PetBehavior'
import { petWindowSize, type Point } from '@main/pet/petGeometry'

const AREA = { x: 0, y: 0, width: 1920, height: 1032 }

class FakeWorld implements PetEnvironment, PetActuator {
  pos: Point = { x: 1500, y: 800 }
  animations: Array<{ animation: PetAnimation; heading: Point | null; calm: boolean }> = []
  moves: Array<{ target: Point; durationMs: number }> = []
  halts = 0
  bubbles: Array<string | null> = []

  position(): Point {
    return this.pos
  }
  workArea(): typeof AREA {
    return AREA
  }
  windowSize(): { width: number; height: number } {
    return petWindowSize(130)
  }
  animate(animation: PetAnimation, heading: Point | null, calm: boolean): void {
    this.animations.push({ animation, heading, calm })
  }
  moveTo(target: Point, durationMs: number): void {
    this.moves.push({ target, durationMs })
  }
  halt(): void {
    this.halts++
  }
  bubble(message: string | null): void {
    this.bubbles.push(message)
  }
  get last(): PetAnimation | undefined {
    return this.animations[this.animations.length - 1]?.animation
  }
}

function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

const CONFIG: PetBehaviorConfig = {
  roaming: true,
  reducedMotion: false,
  sleepAfterSeconds: 300,
  size: 130,
  speed: 1,
  hopBias: 0.2,
  speechBubbles: true,
  follow: false
}

let world: FakeWorld
let now: number

function make(config: Partial<PetBehaviorConfig> = {}, seed = 1): PetBehavior {
  const behavior = new PetBehavior(world, world, { ...CONFIG, ...config }, seeded(seed))
  behavior.start(now)
  return behavior
}

/** Advance the fake 1 Hz heartbeat; trips "arrive" one second after they start. */
function run(behavior: PetBehavior, seconds: number, idleSeconds = 0): void {
  for (let i = 0; i < seconds; i++) {
    now += 1000
    const movesBefore = world.moves.length
    behavior.tick(now, idleSeconds)
    if (behavior.currentMode === 'moving' && world.moves.length === movesBefore && movesBefore > 0) {
      world.pos = world.moves[movesBefore - 1]!.target
      behavior.arrived(now)
    }
  }
}

function untilMoving(behavior: PetBehavior): void {
  for (let guard = 0; guard < 600 && behavior.currentMode !== 'moving'; guard++) {
    now += 1000
    behavior.tick(now, 0)
  }
  expect(behavior.currentMode).toBe('moving')
}

beforeEach(() => {
  world = new FakeWorld()
  now = 1_000_000
})

describe('PetBehavior — autonomous life', () => {
  it('starts idle and takes no action immediately', () => {
    const behavior = make()
    expect(behavior.currentMode).toBe('idle')
    expect(world.last).toBe('idle')
    expect(world.moves).toHaveLength(0)
  })

  it('wanders, with pauses and a variety of idle behaviour', () => {
    const behavior = make()
    run(behavior, 600)
    const kinds = new Set(world.animations.map((entry) => entry.animation))
    expect(world.moves.length).toBeGreaterThan(3)
    expect(kinds.has('lookAround') || kinds.has('sit')).toBe(true)
    // Pauses: far fewer trips than heartbeats.
    expect(world.moves.length).toBeLessThan(120)
  })

  it('faces the direction it travels', () => {
    const behavior = make()
    run(behavior, 300)
    const travels = world.animations.filter((entry) => entry.animation === 'walk' || entry.animation === 'hop')
    expect(travels.length).toBeGreaterThan(0)
    for (const travel of travels) expect(travel.heading).not.toBeNull()
  })

  it('never roams when roaming is disabled', () => {
    const behavior = make({ roaming: false })
    run(behavior, 600)
    expect(world.moves).toHaveLength(0)
    expect(world.animations.length).toBeGreaterThan(5)
  })

  it('never roams with reduced motion', () => {
    const behavior = make({ reducedMotion: true })
    run(behavior, 600)
    expect(world.moves).toHaveLength(0)
  })

  it('stops a walk in progress when roaming is switched off', () => {
    const behavior = make({}, 3)
    untilMoving(behavior)
    behavior.configure({ ...CONFIG, roaming: false }, now)
    expect(world.halts).toBeGreaterThan(0)
    expect(behavior.currentMode).toBe('idle')
  })

  it('ends a trip on its own if arrival is never reported', () => {
    const behavior = make({}, 3)
    untilMoving(behavior)
    const move = world.moves[world.moves.length - 1]!
    now += move.durationMs + 3000
    behavior.tick(now, 0)
    expect(behavior.currentMode).toBe('idle')
  })
})

describe('PetBehavior — sleep', () => {
  it('falls asleep when the user is away, and wakes when they return', () => {
    const behavior = make({ sleepAfterSeconds: 60 })
    run(behavior, 5, 61)
    expect(behavior.currentMode).toBe('sleeping')
    expect(world.last).toBe('sleep')
    run(behavior, 1, 0)
    expect(world.last).toBe('wake')
  })

  it('does not sleep while a reminder is waiting', () => {
    const behavior = make({ sleepAfterSeconds: 60 })
    behavior.react('water', 'Drink!', '💧', now)
    run(behavior, 30, 600)
    expect(behavior.currentMode).toBe('alert')
  })
})

describe('PetBehavior — focus', () => {
  it('stays calm and stationary during a focus session', () => {
    const behavior = make()
    behavior.setFocus(true, now)
    run(behavior, 900)
    expect(world.moves).toHaveLength(0)
    const animations = new Set(world.animations.slice(1).map((entry) => entry.animation))
    for (const animation of animations) expect(['idle', 'sit', 'lookAround']).toContain(animation)
    expect(world.animations[world.animations.length - 1]!.calm).toBe(true)
  })

  it('halts a walk when focus starts', () => {
    const behavior = make({}, 3)
    untilMoving(behavior)
    behavior.setFocus(true, now)
    expect(world.halts).toBeGreaterThan(0)
    expect(behavior.currentMode).toBe('idle')
  })
})

describe('PetBehavior — reminders and reactions', () => {
  it('maps reminders to fitting reactions', () => {
    expect(reactionFor('water')).toBe('drink')
    expect(reactionFor('eyeCare')).toBe('stretch')
    expect(reactionFor('stretch')).toBe('stretch')
    expect(reactionFor('somePluginKind')).toBe('surprised')
  })

  it('drinks and speaks for a hydration reminder, holding until dismissed', () => {
    const behavior = make()
    behavior.react('water', 'Time for water', '💧', now)
    expect(world.last).toBe('drink')
    expect(world.bubbles).toContain('Time for water')
    run(behavior, 60)
    expect(behavior.currentMode).toBe('alert')
    expect(world.moves).toHaveLength(0)
  })

  it('stretches for an eye break and celebrates when it is completed', () => {
    const behavior = make()
    behavior.react('eyeCare', 'Look away', '👀', now)
    expect(world.last).toBe('stretch')
    behavior.dismiss(true, now)
    expect(world.last).toBe('celebrate')
    expect(world.bubbles[world.bubbles.length - 1]).toBeNull()
  })

  it('gives up waiting after the alert hold', () => {
    const behavior = make()
    behavior.react('water', 'Time for water', '💧', now)
    run(behavior, ALERT_HOLD_MS / 1000 + 2)
    expect(behavior.currentMode).not.toBe('alert')
  })

  it('celebrates a finished focus session with a message', () => {
    const behavior = make()
    behavior.perform('celebrate', now, 'Session done!')
    expect(world.last).toBe('celebrate')
    expect(world.bubbles).toContain('Session done!')
  })

  it('respects the speech-bubble setting', () => {
    const behavior = make({ speechBubbles: false })
    behavior.react('water', 'Time for water', '💧', now)
    behavior.dismiss(false, now)
    behavior.poke(now, 'Hi!')
    expect(world.bubbles.filter((message) => message !== null)).toHaveLength(0)
  })

  it('reacts happily to a click, and wakes up if asleep', () => {
    const behavior = make({ sleepAfterSeconds: 10 })
    behavior.poke(now, 'Hi!')
    expect(world.last).toBe('happy')
    run(behavior, 20, 20)
    expect(behavior.currentMode).toBe('sleeping')
    behavior.poke(now)
    expect(world.last).toBe('wake')
  })
})

describe('PetBehavior — dragging', () => {
  it('dangles while dragged, lands happily, then lingers where it was put', () => {
    const behavior = make()
    behavior.dragStart()
    expect(world.last).toBe('dragged')
    run(behavior, 30, 0)
    expect(behavior.currentMode).toBe('dragging')
    expect(world.moves).toHaveLength(0)

    behavior.dragEnd(now)
    expect(world.last).toBe('happy')
    // No wandering off for at least the post-drop grace period.
    run(behavior, 12, 0)
    expect(world.moves).toHaveLength(0)
  })

  it('ignores reminder reactions mid-drag rather than fighting the user', () => {
    const behavior = make()
    behavior.dragStart()
    behavior.react('water', 'Time for water', '💧', now)
    expect(behavior.currentMode).toBe('dragging')
  })
})

describe('PetBehavior — hover actions', () => {
  it('plays each action, says its line, holds still, then goes back to idle', () => {
    for (const [action, { animation, durationMs }] of Object.entries(ACTIVITIES)) {
      const behavior = make()
      world.bubbles = []
      behavior.activity(action as keyof typeof ACTIVITIES, now, 'line')
      expect(world.last).toBe(animation)
      expect(world.bubbles).toContain('line')
      run(behavior, Math.floor(durationMs / 1000) - 1)
      expect(world.last).toBe(animation)
      run(behavior, 2)
      expect(behavior.currentMode).not.toBe('action')
    }
  })

  it('stops a walk to do it', () => {
    const behavior = make()
    untilMoving(behavior)
    const halts = world.halts
    behavior.activity('dance', now)
    expect(world.halts).toBe(halts + 1)
    expect(world.last).toBe('dance')
  })

  it('wakes a sleeping pet', () => {
    const behavior = make({ sleepAfterSeconds: 10 })
    run(behavior, 20, 20)
    expect(behavior.currentMode).toBe('sleeping')
    behavior.activity('feed', now)
    expect(world.last).toBe('eat')
  })

  it('is ignored mid-drag', () => {
    const behavior = make()
    behavior.dragStart()
    behavior.activity('play', now)
    expect(world.last).toBe('dragged')
  })
})

describe('PetBehavior — following the pointer', () => {
  it('never wanders on its own while following is on', () => {
    const behavior = make({ follow: true })
    run(behavior, 600)
    expect(world.moves).toHaveLength(0)
  })

  it('chases when free and settles when it arrives', () => {
    const behavior = make({ follow: true })
    expect(behavior.canFollow()).toBe(true)
    behavior.startFollow({ x: 1, y: 0 }, 'walk')
    expect(behavior.isFollowing).toBe(true)
    expect(world.last).toBe('walk')
    // Retargeting mid-chase does not start a second chase.
    expect(behavior.canFollow()).toBe(false)
    behavior.followHeading({ x: -1, y: 0 }, 'hop')
    expect(world.animations.at(-1)).toMatchObject({ animation: 'hop', heading: { x: -1, y: 0 } })
    // The heartbeat never cuts a chase short.
    run(behavior, 30)
    expect(behavior.isFollowing).toBe(true)
    behavior.arrived(now)
    expect(behavior.currentMode).toBe('idle')
  })

  it('does not follow when off, while focusing, or with reduced motion', () => {
    expect(make({ follow: false }).canFollow()).toBe(false)
    expect(make({ follow: true, reducedMotion: true }).canFollow()).toBe(false)
    const focusing = make({ follow: true })
    focusing.setFocus(true, now)
    expect(focusing.canFollow()).toBe(false)
  })

  it('leaves reminders and requested actions alone, but interrupts its own pastimes', () => {
    const alerted = make({ follow: true })
    alerted.react('water', 'Drink', '💧', now)
    expect(alerted.canFollow()).toBe(false)

    const busy = make({ follow: true })
    busy.activity('pat', now)
    expect(busy.canFollow()).toBe(false)

    const pastime = make({ follow: true })
    for (let guard = 0; guard < 300 && pastime.currentMode !== 'action'; guard++) run(pastime, 1)
    expect(pastime.currentMode).toBe('action')
    expect(pastime.canFollow()).toBe(true)
  })

  it('a reminder stops the chase', () => {
    const behavior = make({ follow: true })
    behavior.startFollow({ x: 1, y: 0 }, 'walk')
    const halts = world.halts
    behavior.react('water', 'Drink', '💧', now)
    expect(world.halts).toBe(halts + 1)
    expect(behavior.isFollowing).toBe(false)
  })

  it('stops chasing when following is switched off', () => {
    const behavior = make({ follow: true })
    behavior.startFollow({ x: 1, y: 0 }, 'walk')
    behavior.configure({ ...CONFIG, follow: false }, now)
    expect(behavior.isFollowing).toBe(false)
    expect(behavior.currentMode).toBe('idle')
  })
})
