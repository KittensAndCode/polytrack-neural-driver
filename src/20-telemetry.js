// Decoder for the 0.6.3 simulation worker's carStateBuffer.
//
// The buffer starts with a 4-byte little-endian car id followed by the
// serialized car state. The layout below is copied from main.bundle.js module
// 3899 (the game's own VO decoder), not invented. Every optional field is
// gated by the flags byte exactly as the game does it. Malformed/truncated
// buffers throw and are caught by the caller.
function decodeCarState(input) {
    const bytes = input instanceof Uint8Array
        ? input
        : new Uint8Array(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const short = "CarState data is too short";
    let offset = 0;

    const need = (count) => {
        if (bytes.length < offset + count) throw new Error(short);
    };

    need(3);
    const frames = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
    offset += 3;

    need(4);
    const speedKmh = view.getFloat32(offset, true);
    offset += 4;

    need(1);
    const flags = bytes[offset];
    offset += 1;
    const hasStarted = !!(flags & 1);
    const hasFinish = !!(flags & 2);
    const hasCheckpointToRespawnAt = !!(flags & 4);
    const contactFlags = [!!(flags & 8), !!(flags & 16), !!(flags & 32), !!(flags & 64)];

    let finishFrames = null;
    if (hasFinish) {
        need(3);
        finishFrames = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
        offset += 3;
    }

    need(2);
    const nextCheckpointIndex = view.getUint16(offset, true);
    offset += 2;

    need(12);
    const position = {
        x: view.getFloat32(offset, true),
        y: view.getFloat32(offset + 4, true),
        z: view.getFloat32(offset + 8, true),
    };
    offset += 12;

    need(16);
    const quaternion = {
        x: view.getFloat32(offset, true),
        y: view.getFloat32(offset + 4, true),
        z: view.getFloat32(offset + 8, true),
        w: view.getFloat32(offset + 12, true),
    };
    offset += 16;

    need(1);
    const collisionCount = bytes[offset];
    offset += 1;
    if (collisionCount > 4) {
        throw new Error("Number of collision impulses exceeds maximum allowed");
    }
    const collisionImpulses = [];
    for (let i = 0; i < collisionCount; i++) {
        need(4);
        collisionImpulses.push(view.getFloat32(offset, true));
        offset += 4;
    }

    const wheelContact = [null, null, null, null];
    for (let i = 0; i < 4; i++) {
        if (!contactFlags[i]) continue;
        need(24);
        wheelContact[i] = {
            position: {
                x: view.getFloat32(offset, true),
                y: view.getFloat32(offset + 4, true),
                z: view.getFloat32(offset + 8, true),
            },
            normal: {
                x: view.getFloat32(offset + 12, true),
                y: view.getFloat32(offset + 16, true),
                z: view.getFloat32(offset + 20, true),
            },
        };
        offset += 24;
    }

    const readFour = () => {
        const values = [0, 0, 0, 0];
        for (let i = 0; i < 4; i++) {
            need(4);
            values[i] = view.getFloat32(offset, true);
            offset += 4;
        }
        return values;
    };

    const wheelSuspensionLength = readFour();
    const wheelSuspensionVelocity = readFour();
    const wheelDeltaRotation = readFour();
    const wheelSkidInfo = readFour();

    need(4);
    const steering = view.getFloat32(offset, true);
    offset += 4;

    need(1);
    const controlFlags = bytes[offset];
    offset += 1;

    return {
        numberOfBytes: offset,
        frames,
        speedKmh,
        hasStarted,
        finishFrames,
        nextCheckpointIndex,
        hasCheckpointToRespawnAt,
        position,
        quaternion,
        collisionImpulses,
        wheelContact,
        wheelSuspensionLength,
        wheelSuspensionVelocity,
        wheelDeltaRotation,
        wheelSkidInfo,
        steering,
        brakeLightEnabled: !!(controlFlags & 32),
        controls: {
            up: !!(controlFlags & 1),
            right: !!(controlFlags & 2),
            down: !!(controlFlags & 4),
            left: !!(controlFlags & 8),
            reset: !!(controlFlags & 16),
        },
    };
}

// Returns { carId, state } for one entry of an UpdateResult buffer array.
function decodeUpdateBuffer(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 5) throw new Error("UpdateResult buffer is too short");
    const carId = bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24);
    return { carId, state: decodeCarState(bytes.subarray(4)) };
}
