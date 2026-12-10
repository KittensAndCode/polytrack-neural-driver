// This string is injected by PolyModLoader immediately after the simulation
// worker's `const r = i.data;` line, i.e. inside the message handler but before
// the game's own switch. Private 91xx messages are handled here and return;
// every 0..10 game message falls through to the untouched game switch.
// The code can use the real 0.6.3 internals:
//   s(...)  createCarModel wrapper
//   n(...)  updateCarModel wrapper (one 1 ms physics step)
//   t       WASM exports
//   Ko      worker TrackData class
//   R       worker Vector3 class
// Keep this code self-contained: it cannot see variables from the mod.
const WORKER_CASE = `
function ptndState() {
  var st = self.__ptnd;
  if (!st) {
    st = self.__ptnd = {
      ready: false,
      busy: false,
      cancelRequestId: -1,
      nextCarId: 1000000,
      track: null,
      start: null,
      route: [],
      cum: [],
      totalCheckpoints: 0,
      totalLength: 0,
      minY: -1000000,
      maxY: 1000000,
      mountainVertices: null,
      mountainOffset: { x: 0, y: 0, z: 0 },
      trackKey: "",
      lastProgressAt: 0
    };
  }
  return st;
}
function ptndError(req, type, error) {
  postMessage({
    messageType: 9113,
    type: type,
    requestId: req && req.requestId,
    error: String(error && error.message ? error.message : error)
  });
}
function ptndClamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
function ptndWeightCount(arch) {
  var count = 0;
  var fanIn = arch.inputs;
  var sizes = arch.hidden.concat([arch.outputs]);
  for (var layer = 0; layer < sizes.length; layer++) {
    var fanOut = sizes[layer];
    count += fanOut * (fanIn + 1);
    fanIn = fanOut;
  }
  return count;
}
function ptndForward(weights, arch, input) {
  var current = input;
  var offset = 0;
  var sizes = arch.hidden.concat([arch.outputs]);
  for (var layer = 0; layer < sizes.length; layer++) {
    var fanIn = current.length;
    var fanOut = sizes[layer];
    var next = new Array(fanOut);
    var isOutput = layer === sizes.length - 1;
    for (var neuron = 0; neuron < fanOut; neuron++) {
      var row = offset + neuron * (fanIn + 1);
      var sum = weights[row + fanIn];
      for (var index = 0; index < fanIn; index++) sum += current[index] * weights[row + index];
      if (isOutput) {
        next[neuron] = sum >= 20 ? 1 : sum <= -20 ? 0 : 1 / (1 + Math.exp(-sum));
      } else {
        next[neuron] = arch.activation === "relu" ? Math.max(0, sum) : Math.tanh(sum);
      }
    }
    offset += fanOut * (fanIn + 1);
    current = next;
  }
  return current;
}
function ptndDecode(buffer) {
  var bytes = new Uint8Array(buffer);
  var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // updateCarModel writes a 4-byte little-endian car id before the serialized
  // state. This is confirmed by main.bundle.js (UpdateResult strips 4 bytes
  // with e.subarray(4)) and by the worker's own finish check, which reads the
  // flags byte at offset 11 = 4-byte id + 3-byte frames + 4-byte speed.
  if (bytes.length < 4) throw new Error("CarState data is too short");
  var offset = 4;
  function need(count) {
    if (bytes.length < offset + count) throw new Error("CarState data is too short");
  }
  need(3);
  var frames = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
  offset += 3;
  need(4);
  var speedKmh = view.getFloat32(offset, true);
  offset += 4;
  need(1);
  var flags = bytes[offset];
  offset += 1;
  var hasStart = !!(flags & 1);
  var hasFinish = !!(flags & 2);
  var hasRespawn = !!(flags & 4);
  var contacts = [!!(flags & 8), !!(flags & 16), !!(flags & 32), !!(flags & 64)];
  var finishFrames = null;
  if (hasFinish) {
    need(3);
    finishFrames = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
    offset += 3;
  }
  need(2);
  var nextCheckpointIndex = view.getUint16(offset, true);
  offset += 2;
  need(12);
  var position = {
    x: view.getFloat32(offset, true),
    y: view.getFloat32(offset + 4, true),
    z: view.getFloat32(offset + 8, true)
  };
  offset += 12;
  need(16);
  var quaternion = {
    x: view.getFloat32(offset, true),
    y: view.getFloat32(offset + 4, true),
    z: view.getFloat32(offset + 8, true),
    w: view.getFloat32(offset + 12, true)
  };
  offset += 16;
  need(1);
  var collisionCount = bytes[offset];
  offset += 1;
  if (collisionCount > 4) throw new Error("Too many collision impulses");
  var collisionImpulses = [];
  for (var collision = 0; collision < collisionCount; collision++) {
    need(4);
    collisionImpulses.push(view.getFloat32(offset, true));
    offset += 4;
  }
  var wheelContact = [null, null, null, null];
  for (var wheel = 0; wheel < 4; wheel++) {
    if (!contacts[wheel]) continue;
    need(24);
    wheelContact[wheel] = {
      position: {
        x: view.getFloat32(offset, true),
        y: view.getFloat32(offset + 4, true),
        z: view.getFloat32(offset + 8, true)
      },
      normal: {
        x: view.getFloat32(offset + 12, true),
        y: view.getFloat32(offset + 16, true),
        z: view.getFloat32(offset + 20, true)
      }
    };
    offset += 24;
  }
  need(64);
  offset += 64;
  need(4);
  var steering = view.getFloat32(offset, true);
  offset += 4;
  need(1);
  var controlFlags = bytes[offset];
  offset += 1;
  return {
    frames: frames,
    speedKmh: speedKmh,
    hasStarted: hasStart,
    finishFrames: finishFrames,
    nextCheckpointIndex: nextCheckpointIndex,
    hasCheckpointToRespawnAt: hasRespawn,
    position: position,
    quaternion: quaternion,
    collisionImpulses: collisionImpulses,
    wheelContact: wheelContact,
    steering: steering,
    controls: {
      up: !!(controlFlags & 1),
      right: !!(controlFlags & 2),
      down: !!(controlFlags & 4),
      left: !!(controlFlags & 8),
      reset: !!(controlFlags & 16)
    }
  };
}
function ptndQuatForward(q) {
  var x = Number.isFinite(q.x) ? q.x : 0;
  var y = Number.isFinite(q.y) ? q.y : 0;
  var z = Number.isFinite(q.z) ? q.z : 0;
  var w = Number.isFinite(q.w) ? q.w : 1;
  return {
    x: 2 * (x * z + w * y),
    y: 2 * (y * z - w * x),
    z: 1 - 2 * (x * x + y * y)
  };
}
function ptndQuatUp(q) {
  var x = Number.isFinite(q.x) ? q.x : 0;
  var y = Number.isFinite(q.y) ? q.y : 0;
  var z = Number.isFinite(q.z) ? q.z : 0;
  var w = Number.isFinite(q.w) ? q.w : 1;
  return {
    x: 2 * (x * y - w * z),
    y: 1 - 2 * (x * x + z * z),
    z: 2 * (y * z + w * x)
  };
}
function ptndAverageContact(a, b) {
  if (!a && !b) return null;
  if (!a) return b.position;
  if (!b) return a.position;
  return {
    x: (a.position.x + b.position.x) / 2,
    y: (a.position.y + b.position.y) / 2,
    z: (a.position.z + b.position.z) / 2
  };
}
function ptndBasis(state) {
  var quaternion = ptndQuatForward(state.quaternion);
  var fx = quaternion.x;
  var fz = quaternion.z;
  var length = Math.hypot(fx, fz);
  if (length < 0.00001) {
    fx = 0;
    fz = 1;
    length = 1;
  }
  fx /= length;
  fz /= length;
  var contacts = state.wheelContact || [null, null, null, null];
  var front = ptndAverageContact(contacts[0], contacts[1]);
  var rear = ptndAverageContact(contacts[2], contacts[3]);
  if (front && rear) {
    var dx = front.x - rear.x;
    var dz = front.z - rear.z;
    var groundLength = Math.hypot(dx, dz);
    if (groundLength > 0.0001) {
      fx = dx / groundLength;
      fz = dz / groundLength;
    }
  }
  return {
    fx: fx,
    fz: fz,
    rx: fz,
    rz: -fx,
    upY: ptndQuatUp(state.quaternion).y,
    forwardY: quaternion.y
  };
}
function ptndRouteProgress(state, st) {
  if (state.finishFrames != null) {
    return { ratio: 1, meters: st.totalLength, index: st.totalCheckpoints };
  }
  if (st.route.length < 2 || st.totalLength <= 0.000001) {
    return { ratio: 0, meters: 0, index: 0 };
  }
  var k = ptndClamp(Math.round(state.nextCheckpointIndex), 0, st.totalCheckpoints);
  var p0 = st.route[Math.min(k, st.route.length - 1)];
  var p1 = st.route[Math.min(k + 1, st.route.length - 1)];
  var dx = p1.x - p0.x;
  var dz = p1.z - p0.z;
  var segmentLength = Math.hypot(dx, dz);
  var ratio = 0;
  if (segmentLength > 0.000001) {
    var projection = ((state.position.x - p0.x) * dx + (state.position.z - p0.z) * dz) / (segmentLength * segmentLength);
    ratio = ptndClamp(projection, 0, 1);
  }
  var meters = (st.cum[k] || 0) + ratio * segmentLength;
  return { ratio: ptndClamp(meters / st.totalLength, 0, 1), meters: meters, index: k };
}
function ptndObserve(state, previous, st, maxFrames, frame, previousControls, previousForward, basis) {
  var total = st.totalCheckpoints;
  var checkpointIndex = ptndClamp(Math.round(state.nextCheckpointIndex), 0, total);
  var target = st.route[Math.min(checkpointIndex + 1, st.route.length - 1)] || state.position;
  var second = st.route[Math.min(checkpointIndex + 2, st.route.length - 1)] || target;
  var deltaX = target.x - state.position.x;
  var deltaZ = target.z - state.position.z;
  var delta2X = second.x - state.position.x;
  var delta2Z = second.z - state.position.z;
  var targetDistance = Math.hypot(deltaX, deltaZ);
  var secondDistance = Math.hypot(delta2X, delta2Z);
  var targetSin = targetDistance > 0.00001 ? (deltaX * basis.rx + deltaZ * basis.rz) / targetDistance : 0;
  var targetCos = targetDistance > 0.00001 ? (deltaX * basis.fx + deltaZ * basis.fz) / targetDistance : 1;
  var secondSin = secondDistance > 0.00001 ? (delta2X * basis.rx + delta2Z * basis.rz) / secondDistance : 0;
  var secondCos = secondDistance > 0.00001 ? (delta2X * basis.fx + delta2Z * basis.fz) / secondDistance : 1;
  var velocityX = 0;
  var velocityZ = 0;
  if (previous) {
    var milliseconds = state.frames - previous.frames;
    if (milliseconds > 0 && milliseconds < 1000) {
      velocityX = ((state.position.x - previous.position.x) / milliseconds) * 1000;
      velocityZ = ((state.position.z - previous.position.z) / milliseconds) * 1000;
    }
  }
  var forwardVelocity = velocityX * basis.fx + velocityZ * basis.fz;
  var lateralVelocity = velocityX * basis.rx + velocityZ * basis.rz;
  var progress = ptndRouteProgress(state, st);
  var contactCount = 0;
  var contacts = state.wheelContact || [null, null, null, null];
  for (var contactIndex = 0; contactIndex < 4; contactIndex++) {
    if (contacts[contactIndex]) contactCount++;
  }
  var controls = previousControls || { up: false, down: false, left: false, right: false };
  var yawSin = previousForward ? previousForward.x * basis.fz - previousForward.z * basis.fx : 0;
  var frameLimit = Math.max(1, maxFrames);
  return [
    ptndClamp(state.speedKmh / 200, -1, 1),
    ptndClamp(forwardVelocity / 30, -1, 1),
    ptndClamp(lateralVelocity / 15, -1, 1),
    ptndClamp((deltaX * basis.fx + deltaZ * basis.fz) / 50, -1, 1),
    ptndClamp((deltaX * basis.rx + deltaZ * basis.rz) / 30, -1, 1),
    ptndClamp(targetDistance / 100, 0, 1),
    ptndClamp(targetSin, -1, 1),
    ptndClamp(targetCos, -1, 1),
    ptndClamp(secondSin, -1, 1),
    ptndClamp(secondCos, -1, 1),
    ptndClamp(secondDistance / 150, 0, 1),
    ptndClamp(progress.ratio, 0, 1),
    total > 0 ? ptndClamp(checkpointIndex / total, 0, 1) : 0,
    ptndClamp(basis.upY, -1, 1),
    ptndClamp(basis.forwardY, -1, 1),
    contactCount / 4,
    contacts[0] || contacts[1] ? 1 : 0,
    contacts[2] || contacts[3] ? 1 : 0,
    ptndClamp(state.steering * 2, -1, 1),
    state.hasStarted ? 1 : 0,
    ptndClamp(frame / frameLimit, 0, 1),
    controls.up ? 1 : 0,
    controls.down ? 1 : 0,
    controls.left ? 1 : 0,
    controls.right ? 1 : 0,
    ptndClamp(yawSin, -1, 1)
  ];
}
function ptndBuildTrack(track) {
  var groups = Object.create(null);
  var partMinY = Infinity;
  var partMaxY = -Infinity;
  track.forEachPart(function (x, y, z, partId, rotation, rotationAxis, color, checkpointOrder, startOrder) {
    var worldY = y * 5;
    if (worldY < partMinY) partMinY = worldY;
    if (worldY > partMaxY) partMaxY = worldY;
    if (checkpointOrder == null) return;
    var key = String(checkpointOrder);
    var group = groups[key];
    if (!group) group = groups[key] = { order: checkpointOrder, x: 0, y: 0, z: 0, count: 0 };
    group.x += x * 5;
    group.y += worldY;
    group.z += z * 5;
    group.count++;
  });
  var ordered = [];
  for (var key in groups) ordered.push(groups[key]);
  ordered.sort(function (a, b) { return a.order - b.order; });
  var start = track.getStartTransform();
  if (!start) throw new Error("Track has no starting point");
  var startPoint = {
    x: start.position.x,
    y: start.position.y,
    z: start.position.z
  };
  var checkpoints = [];
  var route = [{ x: startPoint.x, y: startPoint.y, z: startPoint.z }];
  for (var index = 0; index < ordered.length; index++) {
    var group = ordered[index];
    var point = {
      x: group.x / group.count,
      y: group.y / group.count,
      z: group.z / group.count
    };
    checkpoints.push({ index: index, order: group.order, x: point.x, y: point.y, z: point.z });
    route.push(point);
  }
  route.push({ x: startPoint.x, y: startPoint.y, z: startPoint.z });
  var cum = [0];
  for (var segment = 1; segment < route.length; segment++) {
    cum.push(cum[segment - 1] + Math.hypot(route[segment].x - route[segment - 1].x, route[segment].z - route[segment - 1].z));
  }
  var totalLength = cum[cum.length - 1] || 0;
  return {
    route: route,
    cum: cum,
    checkpoints: checkpoints,
    totalCheckpoints: checkpoints.length,
    totalLength: totalLength,
    minY: Number.isFinite(partMinY) ? partMinY - 40 : startPoint.y - 200,
    maxY: Number.isFinite(partMaxY) ? partMaxY + 100 : startPoint.y + 500,
    start: start
  };
}
async function ptndEvaluate(req) {
  var st = ptndState();
  if (!st.track || !st.start) throw new Error("Training worker has no track");
  // Physics runs at 1 kHz. The network deliberately makes a decision every
  // 10 ms, like a human input tick, instead of chattering at 1 kHz.
  var controlInterval = 10;
  var arch = req.arch || {};
  if (arch.inputs !== 26 || arch.outputs !== 4 || !Array.isArray(arch.hidden)) {
    throw new Error("Invalid network architecture");
  }
  var expected = ptndWeightCount(arch);
  if (!Array.isArray(req.weights) || req.weights.length !== expected) {
    throw new Error("Invalid network weight count");
  }
  for (var weightIndex = 0; weightIndex < req.weights.length; weightIndex++) {
    if (!Number.isFinite(req.weights[weightIndex])) throw new Error("Network weights must be finite numbers");
  }
  var maxFrames = Math.round(ptndClamp(Number(req.maxFrames) || 60000, 1000, 200000));
  var carId = st.nextCarId++;
  var created = false;
  try {
    created = true;
    s(carId, st.mountainVertices, new R(st.mountainOffset.x, st.mountainOffset.y, st.mountainOffset.z), st.track, st.start);
    var controls = { up: true, right: false, down: false, left: false, reset: false };
    var previous = null;
    var previousForward = null;
    var maxProgress = 0;
    var maxProgressFrame = 0;
    var maxCheckpoint = 0;
    var collisionFrames = 0;
    var collisionImpulse = 0;
    var controlChanges = 0;
    var sumSpeed = 0;
    var steps = 0;
    var finished = false;
    var crashed = false;
    var stuck = false;
    var offTrack = false;
    var cancelled = false;
    var finishMs = null;
    var stuckReference = { x: st.start.position.x, y: st.start.position.y, z: st.start.position.z };
    var stuckFrame = 0;
    var rollFrames = 0;
    for (var frame = 0; frame < maxFrames; frame++) {
      if (st.cancelRequestId === req.requestId) {
        cancelled = true;
        break;
      }
      var buffer = n({ id: carId }, controls);
      var state = ptndDecode(buffer);
      var basis = ptndBasis(state);
      var progress = ptndRouteProgress(state, st);
      if (progress.meters > maxProgress) {
        maxProgress = progress.meters;
        maxProgressFrame = frame;
      }
      if (state.nextCheckpointIndex > maxCheckpoint) {
        maxCheckpoint = Math.min(st.totalCheckpoints, state.nextCheckpointIndex);
      }
      if (state.collisionImpulses.length > 0) {
        collisionFrames++;
        for (var impulseIndex = 0; impulseIndex < state.collisionImpulses.length; impulseIndex++) {
          collisionImpulse += Math.abs(state.collisionImpulses[impulseIndex]);
        }
      }
      steps++;
      sumSpeed += state.speedKmh;
      if (state.finishFrames != null) {
        finished = true;
        finishMs = state.finishFrames;
        maxProgress = st.totalLength;
        maxProgressFrame = frame;
        break;
      }
      if (!Number.isFinite(state.position.x) || !Number.isFinite(state.position.y) || !Number.isFinite(state.position.z)) {
        crashed = true;
        offTrack = true;
        break;
      }
      if (state.position.y < st.minY || state.position.y > st.maxY) {
        crashed = true;
        offTrack = true;
        break;
      }
      if (basis.upY < 0.15) rollFrames++; else rollFrames = 0;
      if (rollFrames > 4000) {
        stuck = true;
        break;
      }
      if (frame - stuckFrame >= 4000) {
        var moved = Math.hypot(state.position.x - stuckReference.x, state.position.z - stuckReference.z);
        if (moved > 3) {
          stuckReference = { x: state.position.x, y: state.position.y, z: state.position.z };
          stuckFrame = frame;
        } else if (Math.abs(state.speedKmh) < 2) {
          stuck = true;
          break;
        } else {
          stuckReference = { x: state.position.x, y: state.position.y, z: state.position.z };
          stuckFrame = frame;
        }
      }
      // Give the car a short real throttle pulse so the physics model starts
      // rolling, then hand control to the network. Without this, an untrained
      // policy that outputs "no throttle" would never move and could never be
      // selected for forward progress.
      if (frame >= 100 && frame % controlInterval === 0) {
        var observation = ptndObserve(state, previous, st, maxFrames, frame, controls, previousForward, basis);
        var outputs = ptndForward(req.weights, arch, observation);
        var nextControls = {
          up: outputs[0] > 0.5,
          right: outputs[1] > 0.5,
          down: outputs[2] > 0.5,
          left: outputs[3] > 0.5,
          reset: false
        };
        if (nextControls.up !== controls.up) controlChanges++;
        if (nextControls.down !== controls.down) controlChanges++;
        if (nextControls.left !== controls.left) controlChanges++;
        if (nextControls.right !== controls.right) controlChanges++;
        controls = nextControls;
      }
      previous = state;
      previousForward = { x: basis.fx, z: basis.fz };
      if (frame > 0 && frame % 1000 === 0) {
        if (st.cancelRequestId === req.requestId) {
          cancelled = true;
          break;
        }
        var now = Date.now();
        if (now - st.lastProgressAt > 250) {
          st.lastProgressAt = now;
          postMessage({
            messageType: 9114,
            type: "progress",
            requestId: req.requestId,
            index: req.index,
            frame: frame,
            maxFrames: maxFrames,
            progressRatio: st.totalLength > 0 ? maxProgress / st.totalLength : 0,
            checkpointIndex: maxCheckpoint,
            totalCheckpoints: st.totalCheckpoints,
            speedKmh: state.speedKmh
          });
        }
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
        if (st.cancelRequestId === req.requestId) {
          cancelled = true;
          break;
        }
      }
    }
    var progressRatio = st.totalLength > 0.000001 ? ptndClamp(maxProgress / st.totalLength, 0, 1) : 0;
    if (finished) progressRatio = 1;
    var checkpointRatio = st.totalCheckpoints > 0 ? ptndClamp(maxCheckpoint / st.totalCheckpoints, 0, 1) : 0;
    var fitness = progressRatio * 1000 + checkpointRatio * 150;
    if (finished) fitness += 2000 + 500 * (1 - Math.min(1, finishMs / maxFrames));
    fitness -= Math.min(100, collisionFrames * 1.5 + collisionImpulse * 0.02);
    if (offTrack || crashed) fitness -= 100;
    if (stuck) fitness -= 60;
    fitness -= Math.min(30, controlChanges * 0.03);
    fitness += 30 * progressRatio * (1 - Math.min(1, maxProgressFrame / Math.max(1, frame + 1)));
    if (!Number.isFinite(fitness)) fitness = -1000;
    postMessage({
      messageType: 9112,
      type: "genomeResult",
      requestId: req.requestId,
      index: req.index,
      generation: req.generation,
      fitness: fitness,
      frames: frame,
      maxFrames: maxFrames,
      progressRatio: progressRatio,
      maxProgressMeters: maxProgress,
      totalLength: st.totalLength,
      maxCheckpointIndex: maxCheckpoint,
      totalCheckpoints: st.totalCheckpoints,
      finished: finished,
      finishMs: finishMs,
      crashed: crashed,
      stuck: stuck,
      offTrack: offTrack,
      cancelled: cancelled,
      averageSpeedKmh: steps > 0 ? sumSpeed / steps : 0,
      collisionCount: collisionFrames,
      collisionImpulse: collisionImpulse,
      controlChanges: controlChanges
    });
  } finally {
    if (created) {
      try {
        t.ccall("deleteCarModel", "void", ["number"], [carId]);
      } catch (cleanupError) {
        // The model may already be gone if creation failed halfway.
      }
    }
  }
}
if (r.messageType >= 9100 && r.messageType <= 9199) {
switch (r.messageType) {
case 9101: {
  var configureState = ptndState();
  if (configureState.busy) {
    ptndError(r, "configureError", new Error("Training worker is busy"));
    break;
  }
  try {
    if (!r.track || typeof r.track.trackData !== "string") throw new Error("Configure message has no track data");
    if (!r.track.mountainVertices || !r.track.mountainOffset) throw new Error("Configure message has no mountain data");
    var track = Ko.fromSaveString(r.track.trackData);
    if (!track) throw new Error("Could not decode track data");
    var built = ptndBuildTrack(track);
    if (built.totalCheckpoints < 1) {
      throw new Error("Track has no checkpoints; neural training needs a race route");
    }
    if (!(built.totalLength > 1)) {
      throw new Error("Track checkpoint route has no length");
    }
    configureState.track = track;
    configureState.start = built.start;
    configureState.route = built.route;
    configureState.cum = built.cum;
    configureState.totalCheckpoints = built.totalCheckpoints;
    configureState.totalLength = built.totalLength;
    configureState.minY = built.minY;
    configureState.maxY = built.maxY;
    configureState.mountainVertices = r.track.mountainVertices;
    configureState.mountainOffset = r.track.mountainOffset;
    configureState.trackKey = r.trackKey;
    configureState.cancelRequestId = -1;
    configureState.ready = true;
    postMessage({
      messageType: 9102,
      type: "trackInfo",
      requestId: r.requestId,
      trackKey: r.trackKey,
      start: { x: built.start.position.x, y: built.start.position.y, z: built.start.position.z },
      checkpoints: built.checkpoints,
      route: built.route,
      cum: built.cum,
      totalCheckpoints: built.totalCheckpoints,
      totalLength: built.totalLength,
      minY: built.minY,
      maxY: built.maxY
    });
  } catch (configureError) {
    ptndError(r, "configureError", configureError);
  }
  break;
}
case 9111: {
  var evaluateState = ptndState();
  if (evaluateState.busy) {
    ptndError(r, "evaluationError", new Error("Training worker is busy"));
    break;
  }
  if (!evaluateState.ready || evaluateState.trackKey !== r.trackKey) {
    ptndError(r, "evaluationError", new Error("Training worker track is not configured"));
    break;
  }
  evaluateState.busy = true;
  ptndEvaluate(r)
    .catch(function (evaluationError) { ptndError(r, "evaluationError", evaluationError); })
    .then(function () { evaluateState.busy = false; });
  break;
}
case 9121: {
  ptndState().cancelRequestId = r.requestId;
  break;
}
case 9131: {
  postMessage({ messageType: 9132, type: "pong", requestId: r.requestId });
  break;
}
}
return;
}
`;
