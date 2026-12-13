// Static verification for the parts of the mod that can be checked outside
// PolyTrack: injected worker syntax, the real car-state layout, the network,
// route progress, and the genetic algorithm. This does not prove in-game
// behaviour; it catches the mistakes that would stop the mod from loading.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const temp = await mkdtemp(path.join(tmpdir(), "ptnd-verify-"));
const node = process.execPath;

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

const injectionSource = await readFile(path.join(root, "src", "50-worker-injection.js"), "utf8");
const marker = "const WORKER_CASE = `";
const markerIndex = injectionSource.indexOf(marker);
assert(markerIndex !== -1, "WORKER_CASE template not found");
const templateStart = markerIndex + marker.length;
const templateEnd = injectionSource.indexOf("`;", templateStart);
assert(templateEnd !== -1, "WORKER_CASE template is not terminated");
const workerCase = injectionSource.slice(templateStart, templateEnd);
assert(!workerCase.includes("${"), "WORKER_CASE must not use template interpolation");

// Extract the injected worker logic so the same code that runs in the game's
// simulation worker can be tested against the main-thread implementation.
const logicStart = workerCase.indexOf("function ptndClamp");
const logicEnd = workerCase.indexOf("async function ptndEvaluate", logicStart);
assert(logicStart !== -1 && logicEnd !== -1, "Injected worker logic block not found");
const workerLogicSource = workerCase.slice(logicStart, logicEnd);

const workerBundle = await readFile(path.join(root, "simulation_worker.bundle.js"), "utf8");
const token = "const r = i.data;";
const occurrences = workerBundle.split(token).length - 1;
assert(occurrences === 1, `Expected exactly one worker injection token, found ${occurrences}`);
const injectedWorker = workerBundle.replace(token, token + workerCase);
const injectedPath = path.join(temp, "worker-injected.js");
await writeFile(injectedPath, injectedWorker);
execFileSync(node, ["--check", injectedPath], { stdio: "pipe" });
console.log("PASS injected worker bundle parses");

const built = await readFile(path.join(root, "1.1.2", "main.mod.js"), "utf8");
assert(
    built.includes(
        'import { PolyMod, MixinType } from "https://cdn.polymodloader.com/pml/PolyModLoader/0.6.3/PolyTypes.js";',
    ),
    "Built mod has the wrong PolyTypes import URL",
);
assert(built.includes("export const polyMod = new NeuralDriverMod();"), "Built mod does not export polyMod");
assert((built.match(/^\s*import\s/mg) || []).length === 1, "Built mod must have exactly one import");
execFileSync(node, ["--check", path.join(root, "1.1.2", "main.mod.js")], { stdio: "pipe" });
console.log("PASS built mod parses and has one valid import");

// The worker queues messages until its async startup finishes, but the game's
// realtime Init handler starts a loop that reads a `let` declared later in
// startup. Sending Init before the worker is ready therefore throws a TDZ
// error. The trainer must PING first and only send Init from the PONG path.
const trainerSource = await readFile(path.join(root, "src", "70-trainer.js"), "utf8");
const configureBody = trainerSource.slice(
    trainerSource.indexOf("    configure(capture) {"),
    trainerSource.indexOf("    sendInitialConfiguration() {"),
);
assert(
    configureBody.includes("messageType: MSG.PING") &&
        !configureBody.includes("postMessage({ ...capture.init"),
    "Training worker Init must wait for the PONG readiness handshake",
);
assert(
    trainerSource.includes("this.sendInitialConfiguration();"),
    "PONG handler must send the initial worker configuration",
);
console.log("PASS training worker waits for startup before sending Init");

const fragments = [];
for (const name of [
    "00-constants.js",
    "10-util.js",
    "20-telemetry.js",
    "30-network.js",
    "40-observation.js",
    "80-ga.js",
    "90-persistence.js",
]) {
    fragments.push(await readFile(path.join(root, "src", name), "utf8"));
}

const tests = String.raw`
function assert(condition, message) {
    if (!condition) throw new Error(message);
}
function close(a, b, tolerance = 1e-4) {
    return Math.abs(a - b) <= tolerance;
}

// ---- 0.6.3 car-state layout (module 3899 in main.bundle.js) ----
const stateBytes = new Uint8Array(167);
const stateView = new DataView(stateBytes.buffer);
let o = 0;
stateBytes[o++] = 0xd2; stateBytes[o++] = 0x04; stateBytes[o++] = 0; // 1234 ms
stateView.setFloat32(o, 42.5, true); o += 4;
stateBytes[o++] = 1 | 2 | 4 | 8 | 32; // started, finished, respawn, contacts 0+2
stateBytes[o++] = 0xd0; stateBytes[o++] = 0x07; stateBytes[o++] = 0; // finish 2000
stateView.setUint16(o, 3, true); o += 2;
for (const value of [1, 2, 3]) { stateView.setFloat32(o, value, true); o += 4; }
for (const value of [0, 0, 0, 1]) { stateView.setFloat32(o, value, true); o += 4; }
stateBytes[o++] = 2;
for (const value of [5, -2]) { stateView.setFloat32(o, value, true); o += 4; }
for (let wheel = 0; wheel < 2; wheel++) {
    for (let value = 0; value < 6; value++) { stateView.setFloat32(o, wheel * 10 + value, true); o += 4; }
}
for (let array = 0; array < 4; array++) {
    for (let value = 0; value < 4; value++) { stateView.setFloat32(o, array * 4 + value + 1, true); o += 4; }
}
stateView.setFloat32(o, 0.25, true); o += 4;
stateBytes[o++] = 32 | 1 | 8;
assert(o === 167, "Synthetic state length mismatch: " + o);
const decoded = decodeCarState(stateBytes);
assert(decoded.numberOfBytes === 167, "Decoder byte count mismatch");
assert(decoded.frames === 1234, "frames");
assert(close(decoded.speedKmh, 42.5), "speed");
assert(decoded.hasStarted && decoded.finishFrames === 2000 && decoded.hasCheckpointToRespawnAt, "flags");
assert(decoded.nextCheckpointIndex === 3, "checkpoint index");
assert(decoded.position.x === 1 && decoded.position.y === 2 && decoded.position.z === 3, "position");
assert(decoded.quaternion.w === 1, "quaternion");
assert(decoded.collisionImpulses.length === 2 && decoded.collisionImpulses[1] === -2, "collisions");
assert(decoded.wheelContact[0] && !decoded.wheelContact[1] && decoded.wheelContact[2] && !decoded.wheelContact[3], "contacts");
assert(decoded.wheelContact[2].position.x === 10, "wheel contact position");
assert(decoded.wheelSuspensionLength[3] === 4, "suspension");
assert(decoded.wheelSuspensionVelocity[3] === 8, "suspension velocity");
assert(decoded.wheelDeltaRotation[3] === 12, "wheel rotation");
assert(decoded.wheelSkidInfo[3] === 16, "skid");
assert(close(decoded.steering, 0.25), "steering");
assert(decoded.brakeLightEnabled && decoded.controls.up && decoded.controls.left && !decoded.controls.right, "controls");

// The injected worker decoder must skip the 4-byte car id that
// updateCarModel writes in front of the state. Xo() in the real worker reads
// the finish flag at byte 11, which is only the flags byte with this prefix.
const prefixedState = new Uint8Array(4 + stateBytes.length);
new DataView(prefixedState.buffer).setUint32(0, 424242, true);
prefixedState.set(stateBytes, 4);
const workerDecoded = ptndDecode(prefixedState.buffer);
assert(workerDecoded.frames === 1234, "worker decoder frames");
assert(close(workerDecoded.speedKmh, 42.5), "worker decoder speed");
assert(workerDecoded.finishFrames === 2000, "worker decoder finish");
assert(workerDecoded.nextCheckpointIndex === 3, "worker decoder checkpoint");
assert(workerDecoded.position.x === 1 && workerDecoded.position.z === 3, "worker decoder position");
assert(workerDecoded.quaternion.w === 1, "worker decoder quaternion");
assert(workerDecoded.collisionImpulses.length === 2, "worker decoder collisions");
assert(workerDecoded.wheelContact[0] && workerDecoded.wheelContact[2], "worker decoder contacts");
assert(close(workerDecoded.steering, 0.25), "worker decoder steering");
assert(workerDecoded.controls.left && !workerDecoded.controls.right, "worker decoder controls");

const updateBytes = new Uint8Array(4 + stateBytes.length);
new DataView(updateBytes.buffer).setUint32(0, 77, true);
updateBytes.set(stateBytes, 4);
const update = decodeUpdateBuffer(updateBytes.buffer);
assert(update.carId === 77 && update.state.frames === 1234, "update buffer");

// ---- network ----
const arch = normalizeArchitecture({ hidden: [4, 3], activation: "tanh" });
const genome = makeGenome(arch);
assert(genome.weights.length === 139, "weight count: " + genome.weights.length);
assert(genome.weights.every(Number.isFinite), "finite weights");
const outputs = forwardNetwork(genome.weights, arch, new Array(26).fill(0.25));
assert(outputs.length === 4 && outputs.every((value) => value >= 0 && value <= 1), "network outputs");
assert(genomeWeightCount({ inputs: 26, hidden: [4, 3], outputs: 4 }) === 139, "weight helper");

// ---- route progress and observation ----
const trackInfo = {
    route: [{ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }, { x: 100, y: 0, z: 100 }],
    cum: [0, 100, 200],
    totalLength: 200,
    totalCheckpoints: 1,
};
const atStart = routeProgress({ nextCheckpointIndex: 0, position: { x: 50, y: 0, z: 0 }, finishFrames: null }, trackInfo);
assert(close(atStart.ratio, 0.25) && close(atStart.meters, 50), "route progress");
const onLast = routeProgress({ nextCheckpointIndex: 1, position: { x: 100, y: 0, z: 50 }, finishFrames: null }, trackInfo);
assert(close(onLast.ratio, 0.75), "second segment progress");
const finished = routeProgress({ nextCheckpointIndex: 1, position: { x: 0, y: 0, z: 0 }, finishFrames: 1234 }, trackInfo);
assert(finished.ratio === 1, "finish progress");

const fakeState = {
    frames: 500,
    speedKmh: 50,
    hasStarted: true,
    finishFrames: null,
    nextCheckpointIndex: 0,
    position: { x: 50, y: 0, z: 0 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 },
    wheelContact: [null, null, null, null],
    steering: 0.1,
};
const observation = buildObservation(fakeState, null, trackInfo, 20000, 500, null, null, getForwardBasis(fakeState));
assert(observation.length === 26, "observation length");
assert(observation.every(Number.isFinite), "observation finite");
assert(observation[20] === 500 / 20000, "frame feature");

// ---- injected worker logic must match the main thread ----
// Fake TrackData with a start part, two checkpoint parts sharing order 0 (wide
// checkpoint), and one part with order 1. Callback order matches the real
// TrackData.forEachPart signature.
const workerTrack = {
    forEachPart(callback) {
        callback(0, 0, 0, 1, 0, 0, 0, null, 0);
        callback(20, 0, 0, 2, 0, 0, 0, 0, null);
        callback(22, 0, 0, 3, 0, 0, 0, 0, null);
        callback(20, 0, 20, 4, 0, 0, 0, 1, null);
    },
    getStartTransform() {
        return {
            position: { x: 0, y: 0, z: 0 },
            quaternion: { x: 0, y: 0, z: 0, w: 1 },
        };
    },
};
const builtTrack = ptndBuildTrack(workerTrack);
assert(builtTrack.totalCheckpoints === 2, "worker track checkpoints");
assert(builtTrack.checkpoints[0].x === 105, "worker checkpoint centroid");
assert(builtTrack.route.length === 4, "worker route length");
assert(builtTrack.cum.length === 4 && builtTrack.totalLength > 200, "worker route length");

const routeState = { nextCheckpointIndex: 1, position: { x: 102.5, y: 0, z: 50 }, finishFrames: null };
const mainProgress = routeProgress(routeState, builtTrack);
const workerProgress = ptndRouteProgress(routeState, builtTrack);
assert(close(mainProgress.ratio, workerProgress.ratio) && close(mainProgress.meters, workerProgress.meters), "worker route progress");

const forwardInput = new Array(26).fill(0).map(() => Math.random() * 2 - 1);
const mainForward = forwardNetwork(genome.weights, arch, forwardInput);
const workerForward = ptndForward(genome.weights, arch, forwardInput);
assert(mainForward.length === workerForward.length && mainForward.every((value, i) => close(value, workerForward[i], 1e-12)), "worker forward pass");

const previousState = {
    ...fakeState,
    frames: 450,
    position: { x: 45, y: 0, z: 0 },
};
const previousControls = { up: true, right: false, down: false, left: false };
const previousForward = { x: 0, z: 1 };
const mainObservation = buildObservation(
    fakeState,
    previousState,
    builtTrack,
    20000,
    500,
    previousControls,
    previousForward,
    getForwardBasis(fakeState),
);
const workerObservation = ptndObserve(
    fakeState,
    previousState,
    builtTrack,
    20000,
    500,
    previousControls,
    previousForward,
    ptndBasis(fakeState),
);
assert(
    mainObservation.length === workerObservation.length
        && mainObservation.every((value, i) => close(value, workerObservation[i], 1e-12)),
    "worker observation matches main thread",
);

// ---- genetic algorithm ----
const ga = new GeneticAlgorithm(arch, 4, 1);
assert(ga.size() === 4, "population size");
assert(ga.recordResult(0, { fitness: 12, progressRatio: 0.2, frames: 100 }) === true, "first score accepted");
assert(ga.recordResult(0, { fitness: 999 }) === false, "duplicate score rejected");
assert(ga.advance({ ...DEFAULT_CONFIG, populationSize: 4 }) === false && ga.currentIndex() === 1, "advance individual");
ga.recordResult(1, { fitness: 20, progressRatio: 0.4, frames: 100 });
ga.advance({ ...DEFAULT_CONFIG, populationSize: 4 });
ga.recordResult(2, { fitness: 30, progressRatio: 0.6, frames: 100 });
ga.advance({ ...DEFAULT_CONFIG, populationSize: 4 });
ga.recordResult(3, { fitness: 40, progressRatio: 0.8, frames: 100 });
const evolved = ga.advance({ ...DEFAULT_CONFIG, populationSize: 4, eliteCount: 1 });
assert(evolved === true && ga.generation === 2 && ga.size() === 4, "generation advance");
assert(ga.lastStats.best === 40, "generation best");

// ---- persistence validation ----
const snapshot = snapshotGenome({ weights: genome.weights, fitness: 40, result: { progressRatio: 0.8 } }, arch, 1, "track", {});
const validation = validateChampion(snapshot);
assert(validation.champion && validation.champion.weights.length === 139, "champion validation");
const settings = sanitizeSettings({ populationSize: 9999, mutationRate: -1, mutationStrength: 9, eliteCount: 9999, hidden: "8, 4" });
assert(settings.populationSize === 200 && settings.mutationRate === 0 && settings.eliteCount === 200, "settings clamp");
assert(settings.hidden.join(",") === "8,4", "hidden parsing");
assert(sanitizeSettings({ hidden: "0" }).hidden.join(",") === DEFAULT_CONFIG.hidden.join(","), "invalid hidden fallback");

console.log("PASS telemetry, network, observation, GA, persistence checks");
`;

const selfTestPath = path.join(temp, "selftest.mjs");
await writeFile(selfTestPath, fragments.join("\n") + "\n" + workerLogicSource + "\n" + tests);
const output = execFileSync(node, [selfTestPath], { encoding: "utf8" });
process.stdout.write(output);
console.log("PASS all static self-tests");
