/**
 * The 3D desktop pet's window.
 *
 * Unlike the classic mascot's stationary strip, this is a *compact* window that
 * moves around the desktop: the pet roams in two dimensions and can be dragged
 * anywhere, and a full-screen transparent WebGL surface would make the GPU
 * composite the whole desktop every frame to draw a 130 px character.
 *
 * Moving a window costs an OS call, so movement is budgeted:
 *   • The motion loop runs only while the pet is actually travelling or being
 *     dragged — never while it idles, sits or sleeps.
 *   • A position is applied only when the *rounded* coordinate changes, so a
 *     slow walk does not issue redundant moves.
 *   • The renderer is told about state *changes* (walk started, arrived) — it
 *     is never sent per-frame positions over IPC.
 *
 * Window properties and why:
 *   transparent + frame:false     only the character is visible
 *   skipTaskbar                   no second Nudge button in the taskbar
 *   focusable:false               never steals keyboard focus from your work
 *   alwaysOnTop('pop-up-menu')    floats over apps, below the break overlay
 *   minimizable:false             independent of the dashboard: minimising or
 *                                 closing the main window leaves the pet alone
 *   backgroundThrottling:false    the window is never focused, so without this
 *                                 Chromium would throttle its animation loop
 *
 * Click-through follows the same approach as the classic mascot: the window
 * ignores the mouse but still receives forwarded `mousemove`, and the renderer
 * asks to become interactive only while the pointer is over the character.
 */

import { BrowserWindow, screen } from 'electron'
import type { WebContents } from 'electron'
import type { AppSettings, PetAnimation, PetCommand } from '@shared/types'
import { createLogger } from '../util/logger'
import { loadRendererEntry, preloadPath } from './rendererEntry'
import { PetBehavior, type PetActuator, type PetBehaviorConfig, type PetEnvironment } from '../pet/PetBehavior'
import {
  anchorPoint,
  clampToArea,
  defaultPosition,
  displayForPoint,
  lerpPoint,
  petWindowSize,
  travelProgress,
  type Point,
  type Rect,
  type Size
} from '../pet/petGeometry'

const log = createLogger('window:pet')

/** ~60 Hz — only while travelling or dragging. */
const MOTION_FRAME_MS = 16
/** A drag with no `dragEnd` (renderer crashed mid-drag) is abandoned after this. */
const DRAG_TIMEOUT_MS = 60_000
/** While interactive, how often to confirm the pointer is still over the window. */
const HOVER_GUARD_MS = 250
/** Restart a crashed renderer at most this many times per session. */
const MAX_RENDERER_RESTARTS = 3

export interface PetWindowHooks {
  /** The user dropped the pet somewhere: persist it. */
  onPositionCommitted(position: Point): void
}

interface Motion {
  from: Point
  to: Point
  startedAt: number
  durationMs: number
  timer: ReturnType<typeof setInterval>
}

interface Drag {
  /** Cursor position relative to the window's top-left at grab time. */
  grabOffset: Point
  timer: ReturnType<typeof setInterval>
  startedAt: number
}

export class PetWindow implements PetEnvironment, PetActuator {
  private window: BrowserWindow | null = null
  private behavior: PetBehavior | null = null
  private positionNow: Point = { x: 0, y: 0 }
  private size: Size = petWindowSize(130)
  private motion: Motion | null = null
  private drag: Drag | null = null
  private interactive = false
  private hoverGuard: ReturnType<typeof setInterval> | null = null
  private lastAnimate: Extract<PetCommand, { type: 'animate' }> | null = null
  private rendererRestarts = 0
  private focusActive = false

  constructor(
    private readonly getSettings: () => AppSettings,
    private readonly hooks: PetWindowHooks
  ) {}

  /* ------------------------------------------------------------ lifecycle */

  get(): BrowserWindow | null {
    return this.window && !this.window.isDestroyed() ? this.window : null
  }

  isAvailable(): boolean {
    return this.get() !== null
  }

  isOnScreen(): boolean {
    const window = this.get()
    return window !== null && window.isVisible()
  }

  /** True when an IPC call really came from the pet's own renderer. */
  isSender(sender: WebContents): boolean {
    const window = this.get()
    return window !== null && window.webContents.id === sender.id
  }

  /** Reconcile with `settings.pet.enabled`. */
  sync(): void {
    if (this.getSettings().pet.enabled) {
      if (!this.get()) this.create()
    } else {
      this.destroy()
    }
  }

  private create(): void {
    const settings = this.getSettings()
    this.size = petWindowSize(settings.pet.size)
    this.positionNow = this.initialPosition()

    const window = new BrowserWindow({
      ...this.positionNow,
      ...this.size,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      acceptFirstMouse: true,
      title: 'Nudge Pet',
      webPreferences: {
        preload: preloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
        spellcheck: false
      }
    })
    this.window = window

    window.setAlwaysOnTop(true, 'pop-up-menu')
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false })
    window.setIgnoreMouseEvents(true, { forward: true })
    this.interactive = false

    window.once('ready-to-show', () => {
      if (!window.isDestroyed()) window.showInactive()
    })

    // Fires on first load *and* on any reload, so a restarted renderer is
    // brought straight back to the current pose.
    window.webContents.on('did-finish-load', () => {
      this.pushConfig()
      if (this.lastAnimate) this.send(this.lastAnimate)
    })

    window.webContents.on('render-process-gone', (_event, details) => {
      log.warn('pet renderer gone', details)
      if (details.reason === 'clean-exit') return
      if (this.rendererRestarts >= MAX_RENDERER_RESTARTS) {
        log.error('pet renderer keeps crashing — leaving it off for this session')
        this.destroy()
        return
      }
      this.rendererRestarts++
      if (!window.isDestroyed()) window.webContents.reload()
    })

    window.on('closed', () => {
      this.stopLoops()
      this.window = null
      this.behavior = null
    })

    this.behavior = new PetBehavior(this, this, this.behaviorConfig())
    this.behavior.setFocus(this.focusActive, Date.now())
    this.behavior.start(Date.now())

    loadRendererEntry(window, 'pet').catch((error: unknown) => log.error('pet renderer failed to load', error))
    log.info('created', { ...this.positionNow, ...this.size })
  }

  destroy(): void {
    this.stopLoops()
    const window = this.get()
    if (window) {
      window.destroy()
      log.info('destroyed')
    }
    this.window = null
    this.behavior = null
    this.lastAnimate = null
  }

  private stopLoops(): void {
    if (this.motion) clearInterval(this.motion.timer)
    this.motion = null
    if (this.drag) clearInterval(this.drag.timer)
    this.drag = null
    if (this.hoverGuard) clearInterval(this.hoverGuard)
    this.hoverGuard = null
  }

  /* ------------------------------------------------------------ geometry */

  private displays(): Array<{ id: number; workArea: Rect }> {
    return screen.getAllDisplays().map((display) => ({ id: display.id, workArea: display.workArea }))
  }

  private initialPosition(): Point {
    const saved = this.getSettings().pet.position
    if (saved) {
      const display = displayForPoint(this.displays(), anchorPoint(saved, this.size))
      if (display) return clampToArea(saved, this.size, display.workArea)
    }
    return defaultPosition(screen.getPrimaryDisplay().workArea, this.size)
  }

  // PetEnvironment
  position(): Point {
    return { ...this.positionNow }
  }

  workArea(): Rect {
    const display = displayForPoint(this.displays(), anchorPoint(this.positionNow, this.size))
    return display?.workArea ?? screen.getPrimaryDisplay().workArea
  }

  windowSize(): Size {
    return { ...this.size }
  }

  /**
   * Apply a position. `setBounds` (not `setPosition`) re-asserts the size too:
   * on Windows a window dragged onto a monitor with a different scale factor can
   * otherwise come out resized.
   */
  private place(next: Point): void {
    const rounded = { x: Math.round(next.x), y: Math.round(next.y) }
    const changed = rounded.x !== Math.round(this.positionNow.x) || rounded.y !== Math.round(this.positionNow.y)
    this.positionNow = next
    if (!changed) return
    this.get()?.setBounds({ ...rounded, ...this.size })
  }

  /** Re-home after a monitor is added, removed or rescaled. */
  handleDisplayChange(): void {
    if (!this.get()) return
    this.halt()
    const clamped = clampToArea(this.positionNow, this.size, this.workArea())
    this.positionNow = clamped
    this.get()?.setBounds({ ...clamped, ...this.size })
    log.debug('re-anchored after display change', clamped)
  }

  /** Back to the default spot (bottom-right of the primary display). */
  resetPosition(): void {
    if (!this.get() || this.drag) return
    this.halt()
    const home = defaultPosition(screen.getPrimaryDisplay().workArea, this.size)
    this.positionNow = home
    this.get()?.setBounds({ ...home, ...this.size })
  }

  /* -------------------------------------------------------------- actuator */

  animate(animation: PetAnimation, heading: Point | null, calm: boolean): void {
    this.lastAnimate = { type: 'animate', animation, heading, calm }
    this.send(this.lastAnimate)
  }

  bubble(message: string | null, emoji: string | undefined, holdMs: number): void {
    this.send({ type: 'bubble', message, emoji, holdMs })
  }

  moveTo(target: Point, durationMs: number): void {
    this.halt()
    const from = this.position()
    const startedAt = Date.now()
    const timer = setInterval(() => {
      const progress = travelProgress(Date.now() - startedAt, durationMs)
      this.place(lerpPoint(from, target, progress))
      if (progress >= 1) {
        this.halt()
        this.behavior?.arrived(Date.now())
      }
    }, MOTION_FRAME_MS)
    this.motion = { from, to: target, startedAt, durationMs, timer }
  }

  halt(): void {
    if (!this.motion) return
    clearInterval(this.motion.timer)
    this.motion = null
  }

  /* --------------------------------------------------------- interaction */

  setInteractive(interactive: boolean): void {
    // A drag owns the pointer until it ends.
    if (this.drag && !interactive) return
    if (this.interactive === interactive) return
    this.interactive = interactive
    this.get()?.setIgnoreMouseEvents(!interactive, { forward: true })
    log.debug(interactive ? 'pointer over pet: interactive' : 'pointer left pet: click-through')

    if (interactive && !this.hoverGuard) {
      // Belt and braces: if the pointer leaves the window so fast that the
      // renderer never sees it go, do not leave a transparent rectangle
      // blocking clicks on whatever is underneath.
      this.hoverGuard = setInterval(() => this.checkHover(), HOVER_GUARD_MS)
    } else if (!interactive && this.hoverGuard) {
      clearInterval(this.hoverGuard)
      this.hoverGuard = null
    }
  }

  private checkHover(): void {
    const window = this.get()
    if (!window || this.drag) return
    const cursor = screen.getCursorScreenPoint()
    const bounds = window.getBounds()
    const inside =
      cursor.x >= bounds.x && cursor.x < bounds.x + bounds.width && cursor.y >= bounds.y && cursor.y < bounds.y + bounds.height
    if (!inside) {
      this.setInteractive(false)
      this.send({ type: 'interactive', value: false })
    }
  }

  dragStart(): void {
    const window = this.get()
    if (!window || this.drag) return
    this.halt()
    this.setInteractive(true)
    const cursor = screen.getCursorScreenPoint()
    const origin = this.position()
    const grabOffset = { x: cursor.x - origin.x, y: cursor.y - origin.y }
    const startedAt = Date.now()

    // The cursor is read in main rather than streamed from the renderer: a fast
    // flick can outrun the window, and the renderer only sees the pointer while
    // it is over its own (moving) surface.
    const timer = setInterval(() => {
      if (Date.now() - startedAt > DRAG_TIMEOUT_MS) {
        this.dragEnd()
        return
      }
      const point = screen.getCursorScreenPoint()
      this.place({ x: point.x - grabOffset.x, y: point.y - grabOffset.y })
    }, MOTION_FRAME_MS)

    this.drag = { grabOffset, timer, startedAt }
    this.behavior?.dragStart()
    log.debug('drag started', origin)
  }

  dragEnd(): void {
    if (!this.drag) return
    clearInterval(this.drag.timer)
    this.drag = null

    // Dropped half off a screen, or into the gap between two monitors: settle
    // on the nearest legal spot of the screen the pet's feet are closest to.
    const settled = clampToArea(this.positionNow, this.size, this.workArea())
    this.positionNow = settled
    this.get()?.setBounds({ ...settled, ...this.size })
    this.hooks.onPositionCommitted(settled)
    this.behavior?.dragEnd(Date.now())
    log.info('dropped', settled)
  }

  /* ----------------------------------------------------- behaviour events */

  tick(now: number, idleSeconds: number): void {
    this.behavior?.tick(now, idleSeconds)
  }

  setFocus(active: boolean): void {
    this.focusActive = active
    this.behavior?.setFocus(active, Date.now())
  }

  react(kind: string, message: string, emoji: string): void {
    this.behavior?.react(kind, message, emoji, Date.now())
  }

  dismiss(celebrate: boolean): void {
    this.behavior?.dismiss(celebrate, Date.now())
  }

  perform(animation: PetAnimation, message?: string): void {
    this.behavior?.perform(animation, Date.now(), message)
  }

  poke(message?: string): void {
    this.behavior?.poke(Date.now(), message)
  }

  /** True while a reminder is waiting on the pet — a click acknowledges it. */
  isAlerting(): boolean {
    return this.behavior?.currentMode === 'alert'
  }

  /* -------------------------------------------------------------- config */

  private behaviorConfig(): PetBehaviorConfig {
    const settings = this.getSettings()
    return {
      roaming: settings.pet.roaming,
      reducedMotion: settings.general.reducedMotion,
      sleepAfterSeconds: settings.pet.sleepAfterIdleMinutes * 60,
      size: settings.pet.size,
      speed: settings.pet.speed,
      hopBias: settings.pet.character === 'pip' ? 0.75 : settings.pet.character === 'bobo' ? 0.05 : 0.2,
      speechBubbles: settings.pet.speechBubbles
    }
  }

  /** Apply changed settings without recreating the window. */
  applySettings(): void {
    const window = this.get()
    if (!window) return
    const nextSize = petWindowSize(this.getSettings().pet.size)
    if (nextSize.width !== this.size.width || nextSize.height !== this.size.height) {
      this.halt()
      // Grow/shrink around the feet so the pet does not jump.
      const feet = anchorPoint(this.positionNow, this.size)
      this.size = nextSize
      const repositioned = clampToArea({ x: feet.x - nextSize.width / 2, y: feet.y + 4 - nextSize.height }, nextSize, this.workArea())
      this.positionNow = repositioned
      window.setBounds({ ...repositioned, ...nextSize })
    }
    this.behavior?.configure(this.behaviorConfig(), Date.now())
    this.pushConfig()
  }

  pushConfig(): void {
    const settings = this.getSettings()
    this.send({
      type: 'config',
      character: settings.pet.character,
      size: settings.pet.size,
      reducedMotion: settings.general.reducedMotion,
      speechBubbles: settings.pet.speechBubbles
    })
  }

  private send(command: PetCommand): void {
    const window = this.get()
    if (window && !window.webContents.isLoading()) window.webContents.send('pet:command', command)
  }
}
