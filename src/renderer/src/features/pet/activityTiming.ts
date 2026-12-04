/**
 * Timing shared by the animator (how the pet moves) and the props (where the
 * snack, toy or hand is), so the pet's pounce lines up with the ball and the
 * squash lines up with the pat. `s` is seconds since the activity started.
 */

/** Seconds per bite while eating; three bites finish the snack. */
export const BITE_SECONDS = 1.2
export const BITES = 3

/** Which bite is in progress (0-based), capped at the last one. */
export function biteIndex(s: number): number {
  return Math.min(BITES, Math.floor(s / BITE_SECONDS))
}

/** 0..1 within the current bite: the first ~40 % is the lunge, the rest chewing. */
export function biteProgress(s: number): number {
  return (s % BITE_SECONDS) / BITE_SECONDS
}

/** Seconds per pat. */
export const PAT_SECONDS = 0.7

/** How firmly the hand is pressing on the head right now: 0 = raised, 1 = touching. */
export function patContact(s: number): number {
  const phase = (s % PAT_SECONDS) / PAT_SECONDS
  // Down quickly, linger, lift slowly.
  return Math.max(0, Math.sin(Math.PI * Math.min(1, phase * 1.4)))
}

/** The toy's position relative to the pet's feet, in world units (1 = pet height). */
export function playToy(s: number): { x: number; y: number } {
  const swing = 1.6
  return {
    x: 0.58 * Math.sin(s * swing),
    // A bounce every half swing, lower as it rolls away from the pet.
    y: 0.04 + 0.16 * Math.abs(Math.sin(s * swing * 2))
  }
}

/** Seconds per dance beat. */
export const BEAT_SECONDS = 0.5
