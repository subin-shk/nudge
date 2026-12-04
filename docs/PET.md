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
            moves the window (only while walking)    PetAnimator state → PetPose, blinks
            ── 'pet:command' (state changes only) ─▶ PetRig      pose → drawing (SpritePetRig)
            ◀─ pet:setInteractive / poke / drag* ──  PetEffects  Zzz, !, hearts, ♪
            ◀─ pet:action ───────────────────────── PetProps    snack, toy, patting hand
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

## Hover actions

Hovering the pet pops up four action bubbles above its head. They count as part
of the pet for click-through, and fade about 0.9 s after the pointer leaves
both the pet and the bubbles. The speech bubble steps aside while they are up.
Clicking one sends `pet:action`; main checks it against `PET_ACTIONS`, holds the
pet still for the action (`ACTIVITIES` in `PetBehavior.ts`), and has the pet say
a line for its character.

| Action | Animation | Props (`PetProps.ts`) |
|---|---|---|
| Feed | `eat`: lean in, three bites, chewing, hearts | fish (Mochi, Pip) / watermelon (Bobo), losing a bite each time |
| Dance | `dance`: bounce, sway, turn every two beats, ♪ notes | none |
| Pat | `pat`: squash under each pat, contented eyes, hearts | a palm-down hand (✋ if the emoji font lacks 🫳) |
| Play | `play`: watches the toy and pounces as it rolls past | cotton ball (Mochi), snowball (Pip), mandarin (Bobo) |

`activityTiming.ts` holds the timing the animator and the props share, so
pounces meet the ball and squashes meet the hand.

## Following the pointer

With **Follow the mouse** on (Settings, or the pet's right-click menu; on by
default), the pet walks over to the pointer and stands beside it, never under
it, so it does not swallow your clicks. It replaces roaming while on.

- `PetWindow` polls the cursor every 120 ms. That is one OS call, and only
  while following is enabled.
- When the cursor is more than about 1.3 pet heights away and
  `PetBehavior.canFollow()` allows it, a 60 Hz chase retargets to the cursor
  every frame. It ramps up from a standstill and slows into the last few
  pixels. Far behind, the pet breaks into hops; Pip always hops.
- The renderer hears only about changes of facing or gait.
- It does not chase:
  - while a reminder is pending, during a drag, or during an action the user
    asked for;
  - during a focus session (it stays calm) or with reduced motion;
  - while the pointer is on the pet.
- The pet's own pastimes (sit, look around, stretch, wave) are interrupted.
- The target is clamped to the work area of the display the cursor is on, so
  the pet crosses monitors with the pointer.

## Walking without a walking drawing

Mochi has a walking drawing. Pip and Bobo are drawn in one pose, so
`SpritePetRig` makes them toddle. The quad is subdivided, and while walking
the body rocks onto one foot, pivoting on it. The bottom of the drawing under
the other foot lifts and swings toward the direction of travel. A real walking
drawing for either character would replace this: add it to the frames and map
`walk` to it, as Mochi's are.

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
