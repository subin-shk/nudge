/**
 * Pure geometry for the desktop pet: window sizing, keeping it on screen,
 * choosing where to wander next, and the motion profile of a walk.
 *
 * No Electron import — every function is a total function of its inputs, which
 * is what lets the roaming rules be unit-tested without a display.
 *
 * Coordinates are Electron DIPs (device-independent pixels) throughout. Electron
 * maps them to physical pixels per display, so mixed-DPI setups need no maths
 * here beyond picking the right display's work area.
 */

export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export interface Rect extends Point, Size {}

export interface DisplayArea {
  id: number
  workArea: Rect
}

/** Margin kept between the pet window and the work-area edge. */
export const EDGE_MARGIN = 8

/**
 * The pet window's size for a given character height.
 *
 * The character stands at the bottom of the window; the space above it holds
 * the speech bubble, and the extra width lets a two-line bubble fit without the
 * window growing whenever the pet talks.
 */
export function petWindowSize(characterSize: number): Size {
  return {
    width: Math.round(Math.max(characterSize * 1.6, 210)),
    height: Math.round(characterSize + Math.max(70, characterSize * 0.55))
  }
}

export const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max)

/** Keep the whole pet window inside `area` (including the bubble headroom). */
export function clampToArea(position: Point, size: Size, area: Rect): Point {
  const minX = area.x + EDGE_MARGIN
  const minY = area.y + EDGE_MARGIN
  const maxX = area.x + area.width - size.width - EDGE_MARGIN
  // The bottom edge sits flush on the work area: the pet stands *on* the taskbar.
  const maxY = area.y + area.height - size.height
  return {
    // A window larger than the area pins to its top-left rather than oscillating.
    x: Math.round(maxX < minX ? minX : clamp(position.x, minX, maxX)),
    y: Math.round(maxY < minY ? minY : clamp(position.y, minY, maxY))
  }
}

/** First-run spot: bottom-right of the work area, standing on the taskbar. */
export function defaultPosition(area: Rect, size: Size): Point {
  return clampToArea(
    { x: area.x + area.width - size.width - 48, y: area.y + area.height - size.height },
    size,
    area
  )
}

function distanceToRect(point: Point, rect: Rect): number {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width))
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height))
  return Math.hypot(dx, dy)
}

/**
 * The display a point belongs to: the one containing it, otherwise the nearest.
 * "Nearest" matters after a monitor is unplugged — the pet should land on the
 * closest remaining screen, not jump to the primary one on the far side.
 */
export function displayForPoint<T extends DisplayArea>(displays: readonly T[], point: Point): T | null {
  let best: T | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (const display of displays) {
    const distance = distanceToRect(point, display.workArea)
    if (distance < bestDistance) {
      best = display
      bestDistance = distance
      if (distance === 0) break
    }
  }
  return best
}

/** Centre of the character's feet — the point that decides which screen it is on. */
export function anchorPoint(position: Point, size: Size): Point {
  return { x: position.x + size.width / 2, y: position.y + size.height - 4 }
}

/**
 * Where the pet stands to keep the mouse pointer company: just beside it, on
 * the side it is coming from, with the pointer at about head height. Never
 * under the pointer: the pet would swallow the click the user is about to make.
 */
export function followSpot(cursor: Point, current: Point, size: Size, characterSize: number, area: Rect): Point {
  const feet = anchorPoint(current, size)
  const side = cursor.x >= feet.x ? 1 : -1
  const feetX = cursor.x - side * characterSize * 0.85
  const feetY = cursor.y + characterSize * 0.55
  return clampToArea({ x: feetX - size.width / 2, y: feetY + 4 - size.height }, size, area)
}

/**
 * True when the pointer is already close enough that the pet need not move.
 * Wider than the distance `followSpot` leaves, so a pet that has arrived does
 * not set off again at the next twitch of the mouse.
 */
export function cursorIsNear(cursor: Point, current: Point, size: Size, characterSize: number): boolean {
  const feet = anchorPoint(current, size)
  return Math.hypot(cursor.x - feet.x, cursor.y - (feet.y - characterSize * 0.5)) < characterSize * 1.3
}

export type Random = () => number

/**
 * Choose the next place to wander to.
 *
 * Rules, all aimed at "a pet you notice a few times an hour":
 *   • Mostly short trips (80 px up to ~40 % of the screen width) — a pet that
 *     sprints across a 4K monitor every few seconds is a distraction.
 *   • Mostly along the bottom of the work area, where a pet sitting on the
 *     taskbar is least in the way; sometimes anywhere on the desktop.
 *   • Always a legal position for the whole window.
 */
export function pickRoamTarget(area: Rect, size: Size, current: Point, random: Random): Point {
  const floorY = area.y + area.height - size.height
  const minTrip = 80
  const maxTrip = Math.max(minTrip + 40, area.width * 0.4)

  for (let attempt = 0; attempt < 8; attempt++) {
    const distance = minTrip + random() * (maxTrip - minTrip)
    const direction = random() < 0.5 ? -1 : 1
    const onFloor = random() < 0.7
    const x = current.x + direction * distance
    const y = onFloor ? floorY : area.y + random() * Math.max(0, area.height - size.height)
    const candidate = clampToArea({ x, y }, size, area)
    if (Math.hypot(candidate.x - current.x, candidate.y - current.y) >= minTrip * 0.75) return candidate
  }

  // Cornered (tiny work area, or wedged against an edge): head for the far side.
  const midX = area.x + area.width / 2
  return clampToArea({ x: current.x < midX ? area.x + area.width : area.x, y: floorY }, size, area)
}

export interface TravelPlan {
  distance: number
  durationMs: number
  /** Unit vector of travel, or null for a zero-length trip. */
  heading: Point | null
}

export function planTravel(from: Point, to: Point, pixelsPerSecond: number): TravelPlan {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.hypot(dx, dy)
  if (distance < 0.5 || pixelsPerSecond <= 0) return { distance: 0, durationMs: 0, heading: null }
  return {
    distance,
    durationMs: Math.round((distance / pixelsPerSecond) * 1000),
    heading: { x: dx / distance, y: dy / distance }
  }
}

/**
 * Normalised progress (0..1) along a trip with a trapezoidal speed profile:
 * accelerate for `rampMs`, cruise, decelerate for `rampMs`. Linear motion starts
 * and stops like a sliding sticker; this reads as a creature with weight.
 */
export function travelProgress(elapsedMs: number, durationMs: number, rampMs = 280): number {
  if (durationMs <= 0 || elapsedMs >= durationMs) return 1
  if (elapsedMs <= 0) return 0
  const ramp = Math.min(rampMs, durationMs / 2)
  if (ramp <= 0) return elapsedMs / durationMs
  const v = 1 / (durationMs - ramp)
  if (elapsedMs < ramp) return (0.5 * v * elapsedMs * elapsedMs) / ramp
  if (elapsedMs <= durationMs - ramp) return 0.5 * v * ramp + v * (elapsedMs - ramp)
  const remaining = durationMs - elapsedMs
  return 1 - (0.5 * v * remaining * remaining) / ramp
}

export function lerpPoint(from: Point, to: Point, t: number): Point {
  return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }
}

/** Walking pace in DIP/s. Scales with size so a large pet does not appear to crawl. */
export function walkSpeed(characterSize: number, multiplier: number): number {
  return 58 * multiplier * (characterSize / 130)
}
