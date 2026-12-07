# PolyTrack Neural Driver

A PolyModLoader mod scaffold for PolyTrack 0.6.3. It includes a small neural policy
network, genetic evolution, champion persistence, and an in-game status panel.

## Install

1. Host this repository publicly (GitHub is fine).
2. In PolyModLoader, add the repository's **root URL** as a mod URL.
3. Apply/reload PolyTrack.
4. Press **F8** to open the Neural Driver panel.

## Important status

This is the AI/training foundation, **not yet a self-driving release**. The mod
does not currently have a verified adapter to PolyTrack 0.6.3's vehicle physics
or simulation worker. The panel will say "Waiting for game telemetry hook" until
that adapter is connected. It intentionally does not invent sensor readings or
claim fake training results.

## Telemetry contract for the next integration step

The adapter should retrieve the mod instance and call:

```js
mod.reportFrame({
  state: [
    speed,          // normalized [-1, 1]
    headingError,   // normalized [-1, 1]
    lateralOffset,  // normalized [-1, 1]
    curveNow,       // normalized [-1, 1]
    curveNear,      // normalized [-1, 1]
    curveFar,       // normalized [-1, 1]
    grounded,       // -1 or +1
    progress        // normalized [-1, 1]
  ],
  progress: 0.0,    // [0, 1]
  distance: 0,
  elapsed: 0,       // milliseconds
  crashed: false,
  finished: false
});
```

The returned action is `{ steer: -1..1, throttle: 0..1, brake: 0..1 }`.
The adapter must apply those outputs through the game's actual control/physics
path, and must detect episode resets/crashes/finishes. Do not dispatch synthetic
keyboard events until the game's input path has been verified.

## Current architecture

- 8 input neurons
- 12 hidden neurons (tanh)
- 3 output neurons (steer, throttle, brake)
- Population: 36
- Elitism: 4
- Tournament selection, uniform crossover, Gaussian-like random mutation
- Best genome stored in localStorage

## Development notes

PML 0.6+ mod layout and the PolyMod/PolyTypes import follow the official
PolyModLoader quick-start documentation. The vehicle adapter still needs to be
reverse-engineered against the exact PolyTrack 0.6.3 build.
