/**
 * Entry point for the 3D desktop-pet window.
 *
 * Plain TypeScript, no React: the document is one canvas and one bubble, and
 * the frame loop belongs to Three.js. Everything here is input and wiring:
 *
 *   Click-through   The window ignores the mouse but receives forwarded
 *                   `mousemove`; we hit-test the character and ask main to
 *                   become interactive only while the pointer is on it, so
 *                   the transparent rest of the window never blocks the desktop.
 *   Click vs drag   A press becomes a drag only after the pointer travels past
 *                   a small threshold; a quick press-release is a click.
 *   Feedback        Clicks and grabs react locally on the same frame; main is
 *                   told afterwards and owns what happens next.
 */

import type { PetCommand } from '@shared/types'
import { PetStage } from './features/pet/PetStage'
import './features/pet/pet.css'

/** Screen pixels the pointer must travel before a press becomes a drag. */
const DRAG_THRESHOLD_PX = 6
/** A press held longer than this without moving is not a click. */
const CLICK_MAX_MS = 700

const api = window.nudge
const canvas = document.getElementById('pet-canvas') as HTMLCanvasElement
const bubble = document.getElementById('pet-bubble') as HTMLDivElement

function report(error: unknown): void {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  console.error('[pet]', error)
  void api.pet.reportError(message).catch(() => undefined)
}

let stage: PetStage | null = null
try {
  stage = new PetStage(canvas)
  stage.start()
} catch (error) {
  // Most likely WebGL is unavailable (GPU blocklisted, remote desktop, …).
  report(error)
}

window.addEventListener('error', (event) => report(event.error ?? event.message))
window.addEventListener('unhandledrejection', (event) => report(event.reason))

/* ------------------------------------------------------------- bubble */

let petSize = 130
let bubbleTimer: ReturnType<typeof setTimeout> | null = null

function hideBubble(): void {
  if (bubbleTimer) clearTimeout(bubbleTimer)
  bubbleTimer = null
  bubble.classList.remove('visible')
  // Let the fade finish before taking it out of the hit area.
  setTimeout(() => {
    if (!bubble.classList.contains('visible')) bubble.hidden = true
  }, 200)
}

function showBubble(message: string, emoji: string | undefined, holdMs: number): void {
  bubble.textContent = ''
  if (emoji) {
    const icon = document.createElement('span')
    icon.className = 'emoji'
    icon.textContent = emoji
    bubble.append(icon)
  }
  // textContent, never innerHTML: messages include user-written reminder text.
  bubble.append(document.createTextNode(message))
  bubble.hidden = false

  // Sit just above the head, but never above the top of the window.
  const aboveHead = petSize * 1.2
  const maxBottom = window.innerHeight - bubble.offsetHeight - 4
  bubble.style.bottom = `${Math.max(0, Math.min(aboveHead, maxBottom))}px`
  requestAnimationFrame(() => bubble.classList.add('visible'))

  if (bubbleTimer) clearTimeout(bubbleTimer)
  bubbleTimer = holdMs > 0 ? setTimeout(hideBubble, holdMs) : null
}

function onBubble(clientX: number, clientY: number): boolean {
  if (bubble.hidden) return false
  const rect = bubble.getBoundingClientRect()
  return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom
}

/* ---------------------------------------------------------- commands */

function handleCommand(command: PetCommand): void {
  switch (command.type) {
    case 'config':
      petSize = command.size
      stage?.configure(command)
      if (!command.speechBubbles) hideBubble()
      break
    case 'animate':
      stage?.setState(command.animation, command.heading, command.calm)
      break
    case 'bubble':
      if (command.message) showBubble(command.message, command.emoji, command.holdMs)
      else hideBubble()
      break
    case 'interactive':
      interactive = command.value
      canvas.classList.remove('grabbable')
      break
  }
}

const unsubscribe = api.on.petCommand(handleCommand)

/* --------------------------------------------------------------- input */

let interactive = false
let press: { screenX: number; screenY: number; at: number; pointerId: number } | null = null
let dragging = false

function setInteractive(next: boolean): void {
  if (next === interactive) return
  interactive = next
  canvas.classList.toggle('grabbable', next)
  void api.pet.setInteractive(next)
}

function isOnPet(clientX: number, clientY: number): boolean {
  return (stage?.hitTest(clientX, clientY) ?? false) || onBubble(clientX, clientY)
}

// `mousemove` (not pointermove) is what the OS forwards while click-through.
window.addEventListener('mousemove', (event) => {
  stage?.setPointer(event.clientX, event.clientY)
  if (press || dragging) return
  setInteractive(isOnPet(event.clientX, event.clientY))
})

document.addEventListener('mouseleave', () => {
  stage?.setPointer(null, null)
  if (!dragging && !press) setInteractive(false)
})

canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || !isOnPet(event.clientX, event.clientY)) return
  press = { screenX: event.screenX, screenY: event.screenY, at: performance.now(), pointerId: event.pointerId }
  canvas.setPointerCapture(event.pointerId)
})

canvas.addEventListener('pointermove', (event) => {
  if (!press || dragging) return
  // Screen coordinates: the window itself moves once dragging starts.
  const travelled = Math.hypot(event.screenX - press.screenX, event.screenY - press.screenY)
  if (travelled < DRAG_THRESHOLD_PX) return
  dragging = true
  canvas.classList.add('grabbing')
  stage?.hold('dragged')
  void api.pet.dragStart()
})

function endDrag(): void {
  if (!dragging) return
  dragging = false
  canvas.classList.remove('grabbing')
  stage?.release()
  void api.pet.dragEnd()
}

canvas.addEventListener('pointerup', (event) => {
  if (!press) return
  const wasClick = !dragging && performance.now() - press.at <= CLICK_MAX_MS
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
  press = null
  if (dragging) {
    endDrag()
  } else if (wasClick) {
    stage?.react('surprised', 750)
    void api.pet.poke()
  }
})

// Capture can be lost without a pointerup (e.g. the display changed mid-drag).
canvas.addEventListener('lostpointercapture', () => {
  press = null
  endDrag()
})

canvas.addEventListener('pointercancel', () => {
  press = null
  endDrag()
})

window.addEventListener('contextmenu', (event) => {
  event.preventDefault()
  if (isOnPet(event.clientX, event.clientY)) void api.pet.contextMenu()
})

/* ------------------------------------------------------------- cleanup */

window.addEventListener('beforeunload', () => {
  unsubscribe()
  if (bubbleTimer) clearTimeout(bubbleTimer)
  if (dragging) void api.pet.dragEnd()
  if (interactive) void api.pet.setInteractive(false)
  stage?.dispose()
  stage = null
})
