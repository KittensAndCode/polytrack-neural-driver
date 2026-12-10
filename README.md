# PolyTrack Neural Driver

A PolyModLoader mod for **PolyTrack 0.6.3** that evolves and runs a real
feed-forward neural-network driver. It reads the game's actual car physics and
track data, trains in a dedicated simulation worker, and can drive the player
car with the current champion.

There is no synthetic telemetry and no simulated progress: every fitness value
comes from a real physics episode or it is not recorded.

## Install

1. Host this repository publicly (GitHub Pages, a normal web server, etc.).
2. In PolyModLoader, add the repository's **root URL** as a mod URL.
3. Apply/reload PolyTrack. The manifest selects version `1.1.0` for `0.6.3`.
4. Press **F8** to show or hide the Neural Driver panel. The bind can be changed
   in PolyModLoader's keybind settings.

## Using the panel

- **Start** creates a fresh population and begins evaluating individuals.
- **Pause / Resume** stop between or during attempts. A paused attempt is
  cancelled and is never scored; resuming evaluates that individual again.
- **Stop** ends the run but keeps the best network.
- **Reset** clears the run (the saved champion is kept).
- **Save Best** writes the current best network to `localStorage`.
- **Load Saved** loads that network for live driving.
- **Enable AI / Disable AI** enables or disables live control of the player car.

Settings:

| Setting | Effect |
| --- | --- |
| Population | Number of networks in the next generation (4–200). |
| Mutation rate | Chance that each weight is mutated. |
| Mutation strength | Standard deviation scale of a mutation. |
| Elite count | Best networks copied unchanged into the next generation. |
| Hidden layers | Comma-separated layer sizes, e.g. `16,12`. |
| Activation | `tanh` or `relu` for hidden layers. |

Architecture changes take effect after **Reset**; population changes take
effect at the next generation. Training runs in a separate worker, so the game
thread and live race stay responsive.

## How it works

### Game integration

`polyMod.preInit()` runs before PolyTrack starts its game loop. It installs a
`Worker.prototype.postMessage` hook, so the mod captures the game's real
simulation worker `Init` and `CreateCar` messages. The `CreateCar` message with
`carRecording == null` is the player car and contains the real
`mountainVertices`, `mountainOffset`, and `trackData`.

For live driving, the mod sends real `ControlCar` messages to the captured
realtime worker. The game only sends controls when input changes, so the mod
also overrides any outgoing player control message while AI is active. When AI
is enabled and the race has not started, it sends the same `StartCar` message
the game sends on a human throttle press.

### Training worker

PML's `getSimURL()` is used to create a second simulation worker with the same
injected training mixin. It receives the captured `Init` and track data. Each
episode creates a real car with the game's `createCarModel` path, steps the real
physics 1 ms at a time, and deletes the car afterwards. Training cars never
enter the game's own car list, so they cannot disturb the live race.

The injected worker code decodes the same car-state buffer as the game: a
4-byte car id followed by the real state (frames, speed, flags, finish frames,
checkpoint index, position, quaternion, collisions, wheel
contacts/suspension/skid, steering, controls). The network makes a decision
every 10 ms; a 100 ms real throttle pulse lets initially random policies start
moving.

### Inputs and outputs

The network has 26 real inputs: speed, forward/lateral velocity, target
checkpoint vectors and angles, route progress, checkpoint fraction, car
up/forward tilt, wheel contact state, steering, started flag, episode time,
previous controls, and yaw change.

The four sigmoid outputs threshold at 0.5 and map to `up`, `right`, `down`,
`left`. Networks have a configurable number of hidden layers and weights are
flattened into a genome.

### Evolution and fitness

For every genome, one fresh episode is evaluated. Fitness rewards:

- route progress and collected checkpoints,
- finishing, with a bonus for a faster finish,
- low control churn,
- avoiding collisions and leaving the track,
- progress made early rather than at the end of the attempt.

Crashed or stuck attempts keep the forward progress they already made. Driving
in circles, sitting still, or merely surviving earns little or nothing.
Checkpoint index plus route projection prevents rewards for driving backwards
or around the start line.

After a generation, networks are ranked, elites are copied (and re-evaluated,
never reused with an old score), parents are chosen by tournament selection,
children are produced by uniform crossover, and weights are mutated. The best
network is validated and auto-saved to browser storage.

## Verified / not verified

Performed in this environment:

- Built `1.1.0/main.mod.js` from the source fragments and checked it with
  `node --check`.
- Injected the worker mixin into the real `simulation_worker.bundle.js` and
  checked the resulting script with `node --check`.
- Self-tests for the real 0.6.3 car-state byte layout, update-buffer decoding,
  network weight layout/forward pass, observation length, route progress, GA
  duplicate-score protection/elitism, and champion/settings validation
  (`node tools/verify.mjs`).

Not verified here because PolyTrack and a browser are unavailable:

- actual in-game loading and F8 bind behaviour,
- whether every custom track exposes enough checkpoint data,
- live physics/control feel and training quality after many generations,
- PML cache/offline loading in a real browser.

The status line always reflects the real state. If the simulation worker is not
injected, training reports a timeout/error instead of pretending to train.

## Faithful 0.6.3 internals used

Reverse-engineered from the shipped `main.bundle.js` and
`simulation_worker.bundle.js`:

- message enum: `Init=0`, `CreateCar=3`, `DeleteCar=4`, `StartCar=5`,
  `ControlCar=6`, `PauseCar=7`, `UpdateResult=10`;
- `Init` fields `version`, `isRealtime`, `trackParts`,
  `carCollisionShapeVertices`, `carMassOffset`;
- `CreateCar` fields `mountainVertices`, `mountainOffset`, `trackData`,
  `carId`, `carRecording`;
- car-state flags/optional finish frames, uint16 checkpoint index, float32
  position/quaternion, collision impulses, four optional 24-byte wheel contact
  records, suspension arrays, steering, and the control byte;
- worker TrackData `forEachPart`, `getStartTransform`, `numberOfParts`, and
  `partSize = 5`; checkpoint parts are grouped by `checkpointOrder`;
- `createCarModel`/`updateCarModel`/`deleteCarModel` wrappers and the
  `StartCar` requirement in the realtime loop.

## Limitations

- PolyTrack's worker TrackData does not expose a raycast or wall-query API to
  mods. Perception is therefore the upcoming checkpoint route plus the car's
  real physics state, not LIDAR-like wall sensing.
- Tracks need at least one checkpoint and a non-degenerate route. The mod
  reports an error for such tracks instead of inventing a route.
- The route assumes a loop returning to the start/finish transform, which is
  how PolyTrack race tracks are built.
- Training quality depends on population size, mutation settings, and time;
  a few generations are not a solved driver.

## Development

Source lives in `src/` as ordered fragments. Build the single self-contained
mod file with Node.js:

```sh
node tools/build.mjs
node tools/verify.mjs
```

`tools/build.mjs` concatenates the fragments into `1.1.0/main.mod.js` because
PolyModLoader may import cached mods from a `blob:` URL, where relative module
imports would fail. `tools/verify.mjs` performs the static checks listed above.

Main modules:

- `src/20-telemetry.js` — real car-state decoder
- `src/30-network.js` — feed-forward network and genomes
- `src/40-observation.js` — 26-input observation and route projection
- `src/50-worker-injection.js` — simulation-worker training mixin
- `src/60-game-bridge.js` — worker capture and live controls
- `src/70-trainer.js` — dedicated training worker lifecycle
- `src/80-ga.js` — genetic algorithm
- `src/90-persistence.js` — champion/settings storage
- `src/100-dashboard.js` — F8 panel
- `src/110-controller.js` — run/episode state machine
- `src/120-mod.js` — PolyMod entry point
