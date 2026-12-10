// Track perception is waypoint based. PolyTrack 0.6.3 exposes checkpoint
// transforms in the worker TrackData class but no raycast/physics query API to
// mods, so the network sees the upcoming checkpoint centres and its own real
// physics state. This is a documented limitation, not synthetic telemetry.
function quaternionForward(q) {
    const x = finite(q?.x), y = finite(q?.y), z = finite(q?.z), w = finite(q?.w, 1);
    return {
        x: 2 * (x * z + w * y),
        y: 2 * (y * z - w * x),
        z: 1 - 2 * (x * x + y * y),
    };
}

function quaternionUp(q) {
    const x = finite(q?.x), y = finite(q?.y), z = finite(q?.z), w = finite(q?.w, 1);
    return {
        x: 2 * (x * y - w * z),
        y: 1 - 2 * (x * x + z * z),
        z: 2 * (y * z + w * x),
    };
}

function averageContact(contactA, contactB) {
    if (!contactA && !contactB) return null;
    if (!contactA) return contactB.position;
    if (!contactB) return contactA.position;
    return {
        x: (contactA.position.x + contactB.position.x) / 2,
        y: (contactA.position.y + contactB.position.y) / 2,
        z: (contactA.position.z + contactB.position.z) / 2,
    };
}

// Returns a horizontal car frame. Wheel contact points (indices 0/1 front,
// 2/3 rear) give the true heading even when the car is on a banked surface.
// The quaternion is the fallback when fewer than one front and one rear wheel
// touch the ground.
function getForwardBasis(state) {
    const quaternion = quaternionForward(state.quaternion);
    let fx = quaternion.x;
    let fz = quaternion.z;
    let length = Math.hypot(fx, fz);
    if (length < 1e-5) {
        fx = 0;
        fz = 1;
        length = 1;
    }
    fx /= length;
    fz /= length;

    const contacts = Array.isArray(state.wheelContact) ? state.wheelContact : [null, null, null, null];
    const front = averageContact(contacts[0], contacts[1]);
    const rear = averageContact(contacts[2], contacts[3]);
    if (front && rear) {
        const dx = front.x - rear.x;
        const dz = front.z - rear.z;
        const groundLength = Math.hypot(dx, dz);
        if (groundLength > 1e-4) {
            fx = dx / groundLength;
            fz = dz / groundLength;
        }
    }

    return {
        fx,
        fz,
        rx: fz,
        rz: -fx,
        upY: quaternionUp(state.quaternion).y,
        forwardY: quaternion.y,
    };
}

function routeProgress(state, trackInfo) {
    const total = trackInfo?.totalCheckpoints ?? 0;
    const route = trackInfo?.route || [];
    const cum = trackInfo?.cum || [];
    const totalLength = finite(trackInfo?.totalLength, 0);
    if (route.length < 2 || totalLength <= 1e-6) {
        return { ratio: state.finishFrames != null ? 1 : 0, meters: 0, index: 0, total };
    }
    if (state.finishFrames != null) {
        return { ratio: 1, meters: totalLength, index: total, total };
    }
    const k = clamp(Math.round(finite(state.nextCheckpointIndex, 0)), 0, total);
    const p0 = route[Math.min(k, route.length - 1)];
    const p1 = route[Math.min(k + 1, route.length - 1)];
    if (!p0 || !p1) return { ratio: 0, meters: 0, index: k, total };
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const segmentLength = Math.hypot(dx, dz);
    let ratio = 0;
    if (segmentLength > 1e-6) {
        const projection = ((state.position.x - p0.x) * dx + (state.position.z - p0.z) * dz) / (segmentLength * segmentLength);
        ratio = clamp(projection, 0, 1);
    }
    const meters = finite(cum[k], 0) + ratio * segmentLength;
    return {
        ratio: clamp(meters / totalLength, 0, 1),
        meters,
        index: k,
        total,
    };
}

function targetVector(from, to) {
    return {
        x: to.x - from.x,
        y: to.y - from.y,
        z: to.z - from.z,
    };
}

function buildObservation(state, previousState, trackInfo, maxFrames, frame, previousControls, previousForward, basis) {
    const frameBasis = basis || getForwardBasis(state);
    const total = trackInfo?.totalCheckpoints ?? 0;
    const route = trackInfo?.route || [];
    const checkpointIndex = clamp(Math.round(finite(state.nextCheckpointIndex, 0)), 0, total);
    const target = route[Math.min(checkpointIndex + 1, route.length - 1)] || state.position;
    const second = route[Math.min(checkpointIndex + 2, route.length - 1)] || target;
    const delta = targetVector(state.position, target);
    const delta2 = targetVector(state.position, second);

    const targetDistance = Math.hypot(delta.x, delta.z);
    const targetSin = targetDistance > 1e-5 ? (delta.x * frameBasis.rx + delta.z * frameBasis.rz) / targetDistance : 0;
    const targetCos = targetDistance > 1e-5 ? (delta.x * frameBasis.fx + delta.z * frameBasis.fz) / targetDistance : 1;
    const secondDistance = Math.hypot(delta2.x, delta2.z);
    const secondSin = secondDistance > 1e-5 ? (delta2.x * frameBasis.rx + delta2.z * frameBasis.rz) / secondDistance : 0;
    const secondCos = secondDistance > 1e-5 ? (delta2.x * frameBasis.fx + delta2.z * frameBasis.fz) / secondDistance : 1;

    let velocityX = 0;
    let velocityZ = 0;
    if (previousState) {
        const milliseconds = state.frames - previousState.frames;
        if (milliseconds > 0 && milliseconds < 1000) {
            velocityX = ((state.position.x - previousState.position.x) / milliseconds) * 1000;
            velocityZ = ((state.position.z - previousState.position.z) / milliseconds) * 1000;
        }
    }
    const forwardVelocity = velocityX * frameBasis.fx + velocityZ * frameBasis.fz;
    const lateralVelocity = velocityX * frameBasis.rx + velocityZ * frameBasis.rz;
    const progress = routeProgress(state, trackInfo);
    const contactCount = Array.isArray(state.wheelContact)
        ? state.wheelContact.reduce((count, contact) => count + (contact ? 1 : 0), 0)
        : 0;
    const contact = Array.isArray(state.wheelContact) ? state.wheelContact : [null, null, null, null];
    const controls = previousControls || { up: false, down: false, left: false, right: false };
    const yawSin = previousForward
        ? previousForward.x * frameBasis.fz - previousForward.z * frameBasis.fx
        : 0;
    const frameLimit = Math.max(1, finite(maxFrames, 1));

    const observation = [
        clamp(finite(state.speedKmh) / 200, -1, 1),
        clamp(forwardVelocity / 30, -1, 1),
        clamp(lateralVelocity / 15, -1, 1),
        clamp((delta.x * frameBasis.fx + delta.z * frameBasis.fz) / 50, -1, 1),
        clamp((delta.x * frameBasis.rx + delta.z * frameBasis.rz) / 30, -1, 1),
        clamp(targetDistance / 100, 0, 1),
        clamp(targetSin, -1, 1),
        clamp(targetCos, -1, 1),
        clamp(secondSin, -1, 1),
        clamp(secondCos, -1, 1),
        clamp(secondDistance / 150, 0, 1),
        clamp(progress.ratio, 0, 1),
        total > 0 ? clamp(checkpointIndex / total, 0, 1) : 0,
        clamp(frameBasis.upY, -1, 1),
        clamp(frameBasis.forwardY, -1, 1),
        contactCount / 4,
        contact[0] || contact[1] ? 1 : 0,
        contact[2] || contact[3] ? 1 : 0,
        clamp(finite(state.steering) * 2, -1, 1),
        state.hasStarted ? 1 : 0,
        clamp(finite(frame) / frameLimit, 0, 1),
        controls.up ? 1 : 0,
        controls.down ? 1 : 0,
        controls.left ? 1 : 0,
        controls.right ? 1 : 0,
        clamp(yawSin, -1, 1),
    ];
    if (observation.length !== INPUT_COUNT) {
        throw new Error(`Observation length ${observation.length} does not match ${INPUT_COUNT}`);
    }
    return observation;
}

function episodeFramesForTrack(trackInfo) {
    // Give slower early genomes a realistic time budget, but keep evaluation
    // bounded. 18 m/s (~65 km/h) is a conservative target average speed.
    const length = Math.max(0, finite(trackInfo?.totalLength, 0));
    const seconds = clamp(length / 18, 20, 60);
    return Math.round(seconds * 1000);
}
