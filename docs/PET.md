# 3D desktop pet

A Three.js companion in its own window that roams the desktop and reacts to
Nudge's reminders. It sits alongside the classic SVG mascot ([MASCOT.md](MASCOT.md))
rather than replacing it; by default only the pet is on.

## Pieces

```
main                                              renderer (pet.html)
────                                              ───────────────────
AppController.tick (existing 1 Hz heartbeat)
  └─ WindowManager.petHeartbeat(now, idle, focus)
       └─ PetWindow ──implements──▶ PetEnvironment / PetActuator
            └─ PetBehavior  (pure, unit-tested)      pet.ts      input, bubble, IPC
                 decides: idle / walk / sit / …      PetStage    renderer, camera, loop, hit-test
            moves the window (only while walking)    PetAnimator state → PetPose, blink, gaze
            ── 'pet:command' (state changes only) ─▶ PetRig      pose → model (procedural today)
            ◀─ pet:setInteractive / poke / drag* ──  PetEffects  Zzz, !, hearts, sparkles
```

| File | Role |
|---|---|
| `src/main/pet/petGeometry.ts` | Window size, clamping to the work area, nearest display, roam targets, motion profile |
| `src/main/pet/PetBehavior.ts` | Behaviour state machine; no timers, no Electron |
| `src/main/windows/PetWindow.ts` | The BrowserWindow, motion/drag loops, click-through, display changes, crash recovery |
| `src/renderer/src/pet.ts` | Click-vs-drag, hover hit-testing, context menu, speech bubble |
| `src/renderer/src/features/pet/*` | Three.js stage, animator, effects, rig |

## Why a moving window

The classic mascot walks inside a fixed full-width strip. The pet moves in two
dimensions and can be dragged anywhere, and a full-screen transparent WebGL
surface would make the GPU composite the whole desktop every frame. So the
window is compact and moves itself, but only while travelling or being dragged
(~60 Hz). It moves only when the rounded position changes, and the renderer
never receives per-frame positions.

## Click-through

The window ignores the mouse (`setIgnoreMouseEvents(true, { forward: true })`)
but still gets `mousemove`. The renderer hit-tests an ellipse around the
character's projected bounds (plus the bubble) and asks main to become
interactive only while the pointer is on it. Main also checks every 250 ms,
only while interactive, that the cursor is still inside the window. That way
a fast flick can never leave a transparent rectangle blocking the desktop.

## Reminders

The pet sits behind the existing `MascotPort`. It never schedules anything:

| Event (existing) | Pet |
|---|---|
| Hydration reminder | drinks from a glass, bubble with the reminder text |
| Eye care / blink / stretch / stand-up | stretches (cyclical while the break lasts) |
| Reminder completed / break finished | celebrates |
| Focus session running | calm: sits or idles, no roaming, slower breathing |
| Focus phase complete, goal met, badge | celebrates ("Session done!") |
| Click while a reminder is pending | acknowledges it, same as the classic mascot |

Per-reminder "Let the mascot deliver it" applies to the pet too.

## Replacing the character with a GLB

Implement `PetRig` (`src/renderer/src/features/pet/rig/types.ts`) in a
`GlbPetRig`, either by mapping `PetPose` channels to bones or by cross-fading
`AnimationClip`s named after `PetAnimation` with an `AnimationMixer`. Then
construct it in `PetStage.swapRig`. Follow the rig conventions: feet at the
origin, +Y up, facing +Z, about 1 unit tall. Load the file with `GLTFLoader`
from a path under `resources/`, which is already packaged.

## Testing in isolation

`NUDGE_USER_DATA_DIR=<folder>` runs Nudge against a separate profile, with its
own single-instance lock, so a dev or packaged build can run beside an
installed copy without touching its data.
