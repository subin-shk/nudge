/**
 * Desktop-pet geometry: the rules that keep the pet on screen and make its
 * movement read as a creature rather than a sliding sticker.
 */

import { describe, expect, it } from 'vitest'
import {
  anchorPoint,
  clampToArea,
  cursorIsNear,
  defaultPosition,
  displayForPoint,
  EDGE_MARGIN,
  followSpot,
  petWindowSize,
  pickRoamTarget,
  planTravel,
  travelProgress
} from '@main/pet/petGeometry'

/** A 1080p monitor with a 48 px taskbar at the bottom. */
const AREA = { x: 0, y: 0, width: 1920, height: 1032 }
const SIZE = petWindowSize(130)

function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

function insideArea(point: { x: number; y: number }, area = AREA): boolean {
  return (
    point.x >= area.x + EDGE_MARGIN - 0.5 &&
    point.y >= area.y + EDGE_MARGIN - 0.5 &&
    point.x + SIZE.width <= area.x + area.width - EDGE_MARGIN + 0.5 &&
    point.y + SIZE.height <= area.y + area.height + 0.5
  )
}

describe('petWindowSize', () => {
  it('leaves headroom above the character for the speech bubble', () => {
    const size = petWindowSize(130)
    expect(size.height).toBeGreaterThanOrEqual(130 + 70)
    expect(size.width).toBeGreaterThanOrEqual(210)
  })

  it('grows with the character', () => {
    expect(petWindowSize(240).width).toBeGreaterThan(petWindowSize(100).width)
    expect(petWindowSize(240).height).toBeGreaterThan(petWindowSize(100).height)
  })
})

describe('clampToArea', () => {
  it('pulls an off-screen position back into the work area', () => {
    expect(insideArea(clampToArea({ x: -500, y: -500 }, SIZE, AREA))).toBe(true)
    expect(insideArea(clampToArea({ x: 5000, y: 5000 }, SIZE, AREA))).toBe(true)
  })

  it('lets the pet stand flush on the taskbar', () => {
    const position = clampToArea({ x: 400, y: 5000 }, SIZE, AREA)
    expect(position.y + SIZE.height).toBe(AREA.y + AREA.height)
  })

  it('respects work areas with a non-zero origin (secondary monitors)', () => {
    const right = { x: 1920, y: -200, width: 2560, height: 1400 }
    const position = clampToArea({ x: 0, y: 0 }, SIZE, right)
    expect(position.x).toBeGreaterThanOrEqual(right.x)
    expect(insideArea(position, right)).toBe(true)
  })

  it('does not oscillate when the window is larger than the area', () => {
    const tiny = { x: 0, y: 0, width: 100, height: 100 }
    expect(clampToArea({ x: 50, y: 50 }, SIZE, tiny)).toEqual({ x: EDGE_MARGIN, y: EDGE_MARGIN })
  })

  it('returns whole pixels', () => {
    const position = clampToArea({ x: 100.4, y: 200.6 }, SIZE, AREA)
    expect(Number.isInteger(position.x) && Number.isInteger(position.y)).toBe(true)
  })
})

describe('defaultPosition', () => {
  it('starts bottom-right, standing on the taskbar', () => {
    const position = defaultPosition(AREA, SIZE)
    expect(position.x).toBeGreaterThan(AREA.width / 2)
    expect(position.y + SIZE.height).toBe(AREA.height)
  })
})

describe('displayForPoint', () => {
  const displays = [
    { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1032 } },
    { id: 2, workArea: { x: 1920, y: 0, width: 1920, height: 1032 } }
  ]

  it('picks the display containing the point', () => {
    expect(displayForPoint(displays, { x: 2500, y: 500 })?.id).toBe(2)
    expect(displayForPoint(displays, { x: 10, y: 10 })?.id).toBe(1)
  })

  it('falls back to the nearest display after a monitor is unplugged', () => {
    // The pet was on a third monitor to the right that no longer exists.
    expect(displayForPoint(displays, { x: 5000, y: 300 })?.id).toBe(2)
    expect(displayForPoint(displays, { x: -3000, y: 300 })?.id).toBe(1)
  })

  it('returns null with no displays', () => {
    expect(displayForPoint([], { x: 0, y: 0 })).toBeNull()
  })

  it('anchors on the feet, not the window corner', () => {
    const anchor = anchorPoint({ x: 1800, y: 800 }, SIZE)
    expect(anchor.x).toBe(1800 + SIZE.width / 2)
    expect(anchor.y).toBeGreaterThan(800 + SIZE.height / 2)
  })
})

describe('pickRoamTarget', () => {
  it('always returns a legal, worthwhile destination', () => {
    const random = seeded(42)
    let position = defaultPosition(AREA, SIZE)
    for (let trip = 0; trip < 500; trip++) {
      const target = pickRoamTarget(AREA, SIZE, position, random)
      expect(insideArea(target)).toBe(true)
      expect(Math.hypot(target.x - position.x, target.y - position.y)).toBeGreaterThan(40)
      position = target
    }
  })

  it('keeps trips short relative to the screen', () => {
    const random = seeded(7)
    const start = { x: 900, y: AREA.height - SIZE.height }
    for (let trip = 0; trip < 200; trip++) {
      const target = pickRoamTarget(AREA, SIZE, start, random)
      expect(Math.abs(target.x - start.x)).toBeLessThanOrEqual(AREA.width * 0.4 + 1)
    }
  })

  it('mostly walks along the bottom of the screen', () => {
    const random = seeded(99)
    const floor = AREA.height - SIZE.height
    let onFloor = 0
    for (let trip = 0; trip < 400; trip++) {
      if (pickRoamTarget(AREA, SIZE, { x: 900, y: floor }, random).y === floor) onFloor++
    }
    expect(onFloor / 400).toBeGreaterThan(0.55)
  })

  it('escapes a corner', () => {
    const corner = clampToArea({ x: 0, y: 5000 }, SIZE, AREA)
    const target = pickRoamTarget(AREA, SIZE, corner, () => 0)
    expect(target.x).toBeGreaterThan(corner.x)
  })
})

describe('planTravel / travelProgress', () => {
  it('derives duration and heading from distance and speed', () => {
    const plan = planTravel({ x: 0, y: 0 }, { x: 300, y: 0 }, 60)
    expect(plan.durationMs).toBe(5000)
    expect(plan.heading).toEqual({ x: 1, y: 0 })
  })

  it('treats a zero-length trip as no trip', () => {
    expect(planTravel({ x: 5, y: 5 }, { x: 5, y: 5 }, 60)).toEqual({ distance: 0, durationMs: 0, heading: null })
  })

  it('starts at 0, ends at 1, and never goes backwards', () => {
    expect(travelProgress(0, 3000)).toBe(0)
    expect(travelProgress(3000, 3000)).toBe(1)
    expect(travelProgress(9999, 3000)).toBe(1)
    let previous = 0
    for (let ms = 0; ms <= 3000; ms += 10) {
      const progress = travelProgress(ms, 3000)
      expect(progress).toBeGreaterThanOrEqual(previous - 1e-9)
      previous = progress
    }
  })

  it('eases in and out instead of moving linearly', () => {
    // During the ramp the pet covers less ground than linear motion would.
    expect(travelProgress(100, 3000)).toBeLessThan(100 / 3000)
    expect(travelProgress(2900, 3000)).toBeGreaterThan(2900 / 3000)
    // And is continuous at the ramp boundaries.
    expect(Math.abs(travelProgress(280, 3000) - travelProgress(281, 3000))).toBeLessThan(0.001)
  })

  it('handles trips shorter than two ramps', () => {
    expect(travelProgress(100, 200)).toBeCloseTo(0.5, 5)
  })
})

describe('following the pointer', () => {
  const size = petWindowSize(130)
  const start = { x: 200, y: AREA.height - size.height }

  it('stands beside the pointer, on the side it comes from, never under it', () => {
    const cursor = { x: 1200, y: 500 }
    const spot = followSpot(cursor, start, size, 130, AREA)
    const feet = anchorPoint(spot, size)
    expect(feet.x).toBeLessThan(cursor.x)
    expect(cursor.x - feet.x).toBeGreaterThan(80)
    // Arriving there counts as near, so it does not set off again.
    expect(cursorIsNear(cursor, spot, size, 130)).toBe(true)

    const fromRight = followSpot({ x: 100, y: 500 }, { x: 1500, y: 500 }, size, 130, AREA)
    expect(anchorPoint(fromRight, size).x).toBeGreaterThan(100)
  })

  it('stays on screen when the pointer is at an edge', () => {
    for (const cursor of [
      { x: 0, y: 0 },
      { x: AREA.width, y: AREA.height },
      { x: AREA.width / 2, y: AREA.height + 40 }
    ]) {
      const spot = followSpot(cursor, start, size, 130, AREA)
      expect(clampToArea(spot, size, AREA)).toEqual(spot)
    }
  })

  it('does not move for a pointer already close by', () => {
    const feet = anchorPoint(start, size)
    expect(cursorIsNear({ x: feet.x + 60, y: feet.y - 80 }, start, size, 130)).toBe(true)
    expect(cursorIsNear({ x: feet.x + 600, y: feet.y - 80 }, start, size, 130)).toBe(false)
  })
})
