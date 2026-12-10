const MAX_HIDDEN_LAYERS = 4;
const MAX_HIDDEN_SIZE = 128;

function normalizeArchitecture(candidate) {
    const source = candidate && typeof candidate === "object" ? candidate : {};
    const hiddenSource = Array.isArray(source.hidden) ? source.hidden : DEFAULT_CONFIG.hidden;
    if (hiddenSource.length < 1) {
        throw new Error("At least one hidden layer is required");
    }
    if (hiddenSource.length > MAX_HIDDEN_LAYERS) {
        throw new Error(`At most ${MAX_HIDDEN_LAYERS} hidden layers are supported`);
    }
    const hidden = hiddenSource.map((size) => {
        const value = Math.round(Number(size));
        if (!Number.isInteger(value) || value < 1 || value > MAX_HIDDEN_SIZE) {
            throw new Error(`Hidden layer sizes must be integers from 1 to ${MAX_HIDDEN_SIZE}`);
        }
        return value;
    });
    const activation = source.activation === "relu" ? "relu" : "tanh";
    return {
        inputs: INPUT_COUNT,
        hidden,
        outputs: OUTPUT_COUNT,
        activation,
    };
}

function architectureEquals(a, b) {
    if (!a || !b) return false;
    if (a.inputs !== b.inputs || a.outputs !== b.outputs || a.activation !== b.activation) return false;
    if (a.hidden.length !== b.hidden.length) return false;
    for (let i = 0; i < a.hidden.length; i++) {
        if (a.hidden[i] !== b.hidden[i]) return false;
    }
    return true;
}

function genomeWeightCount(arch) {
    let count = 0;
    let fanIn = arch.inputs;
    for (const fanOut of [...arch.hidden, arch.outputs]) {
        count += fanOut * (fanIn + 1);
        fanIn = fanOut;
    }
    return count;
}

function makeGenome(arch) {
    const weights = [];
    let fanIn = arch.inputs;
    for (const fanOut of [...arch.hidden, arch.outputs]) {
        // Xavier/Glorot initialization is stable for tanh and still usable for
        // ReLU. Biases start near zero but not identical to keep early
        // populations diverse.
        const limit = Math.sqrt(6 / (fanIn + fanOut));
        for (let neuron = 0; neuron < fanOut; neuron++) {
            for (let input = 0; input < fanIn; input++) {
                weights.push(randomRange(-limit, limit));
            }
            weights.push(randomRange(-limit * 0.1, limit * 0.1));
        }
        fanIn = fanOut;
    }
    return { weights, fitness: -Infinity, evaluated: false, result: null };
}

function cloneGenome(genome) {
    return {
        weights: genome.weights.slice(),
        fitness: genome.fitness,
        evaluated: !!genome.evaluated,
        result: genome.result ? { ...genome.result } : null,
    };
}

function mutateGenome(genome, arch, rate, strength) {
    const child = cloneGenome(genome);
    const mutationRate = clamp(finite(rate, DEFAULT_CONFIG.mutationRate), 0, 1);
    const mutationStrength = clamp(finite(strength, DEFAULT_CONFIG.mutationStrength), 0, 2);
    for (let i = 0; i < child.weights.length; i++) {
        if (Math.random() >= mutationRate) continue;
        if (Math.random() < 0.02) {
            child.weights[i] = randomRange(-1, 1);
        } else {
            child.weights[i] += randomRange(-1, 1) * mutationStrength;
        }
        if (!Number.isFinite(child.weights[i])) child.weights[i] = 0;
    }
    child.fitness = -Infinity;
    child.evaluated = false;
    child.result = null;
    return child;
}

function crossoverGenomes(a, b) {
    const child = cloneGenome(a);
    for (let i = 0; i < child.weights.length; i++) {
        if (Math.random() < 0.5) child.weights[i] = b.weights[i];
    }
    child.fitness = -Infinity;
    child.evaluated = false;
    child.result = null;
    return child;
}

function forwardNetwork(weights, arch, input) {
    if (input.length !== arch.inputs) {
        throw new Error(`Expected ${arch.inputs} network inputs, got ${input.length}`);
    }
    const expected = genomeWeightCount(arch);
    if (weights.length !== expected) {
        throw new Error(`Weight count mismatch: expected ${expected}, got ${weights.length}`);
    }

    let current = input;
    let offset = 0;
    const layerSizes = [...arch.hidden, arch.outputs];
    for (let layer = 0; layer < layerSizes.length; layer++) {
        const fanIn = current.length;
        const fanOut = layerSizes[layer];
        const next = new Array(fanOut);
        const isOutput = layer === layerSizes.length - 1;
        for (let neuron = 0; neuron < fanOut; neuron++) {
            let sum = weights[offset + neuron * (fanIn + 1) + fanIn];
            const row = offset + neuron * (fanIn + 1);
            for (let i = 0; i < fanIn; i++) sum += current[i] * weights[row + i];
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

function controlsFromOutputs(outputs) {
    return {
        up: outputs[0] > 0.5,
        right: outputs[1] > 0.5,
        down: outputs[2] > 0.5,
        left: outputs[3] > 0.5,
        reset: false,
    };
}
