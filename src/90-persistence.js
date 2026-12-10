function parseHiddenLayers(value) {
    const parts = Array.isArray(value) ? value : String(value ?? "").split(/[\s,;]+/).filter(Boolean);
    if (parts.length < 1) throw new Error("At least one hidden layer is required");
    if (parts.length > MAX_HIDDEN_LAYERS) throw new Error(`At most ${MAX_HIDDEN_LAYERS} hidden layers are supported`);
    return parts.map((part) => {
        const size = Number(part);
        if (!Number.isInteger(size) || size < 1 || size > MAX_HIDDEN_SIZE) {
            throw new Error(`Hidden layer sizes must be integers from 1 to ${MAX_HIDDEN_SIZE}`);
        }
        return size;
    });
}

function sanitizeSettings(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    let hidden;
    try {
        hidden = parseHiddenLayers(source.hidden ?? DEFAULT_CONFIG.hidden);
    } catch {
        hidden = DEFAULT_CONFIG.hidden.slice();
    }
    const populationSize = Math.round(clamp(finite(source.populationSize, DEFAULT_CONFIG.populationSize), 4, 200));
    return {
        populationSize,
        mutationRate: clamp(finite(source.mutationRate, DEFAULT_CONFIG.mutationRate), 0, 1),
        mutationStrength: clamp(finite(source.mutationStrength, DEFAULT_CONFIG.mutationStrength), 0, 2),
        eliteCount: Math.round(clamp(finite(source.eliteCount, DEFAULT_CONFIG.eliteCount), 0, populationSize)),
        hidden,
        activation: source.activation === "relu" ? "relu" : "tanh",
    };
}

function loadSettings() {
    return sanitizeSettings(readStorageJson(STORAGE_SETTINGS));
}

function saveSettings(settings) {
    return writeStorageJson(STORAGE_SETTINGS, sanitizeSettings(settings));
}

function validateChampion(candidate) {
    if (!candidate || typeof candidate !== "object") return { error: "Saved champion is empty" };
    if (candidate.schema !== 2) return { error: "Saved champion uses an unsupported schema" };
    if (candidate.observationVersion !== OBSERVATION_VERSION) {
        return { error: "Saved champion was trained for a different input layout" };
    }
    let arch;
    try {
        arch = normalizeArchitecture(candidate.arch);
    } catch (error) {
        return { error: `Saved champion architecture is invalid: ${safeErrorMessage(error)}` };
    }
    const expected = genomeWeightCount(arch);
    if (!Array.isArray(candidate.weights) || candidate.weights.length !== expected) {
        return { error: `Saved champion has ${candidate.weights?.length ?? 0} weights; expected ${expected}` };
    }
    for (let i = 0; i < candidate.weights.length; i++) {
        if (!Number.isFinite(candidate.weights[i])) return { error: `Saved champion weight ${i} is invalid` };
    }
    if (!Number.isFinite(candidate.fitness)) return { error: "Saved champion has no valid fitness" };
    return {
        champion: {
            schema: 2,
            observationVersion: OBSERVATION_VERSION,
            modVersion: String(candidate.modVersion ?? "unknown"),
            arch,
            weights: candidate.weights.slice(),
            fitness: candidate.fitness,
            generation: Number.isFinite(candidate.generation) ? candidate.generation : 0,
            trackKey: typeof candidate.trackKey === "string" ? candidate.trackKey : "",
            savedAt: typeof candidate.savedAt === "string" ? candidate.savedAt : "",
            result: candidate.result && typeof candidate.result === "object" ? { ...candidate.result } : null,
        },
    };
}

function saveChampion(snapshot) {
    const validation = validateChampion(snapshot);
    if (!validation.champion) throw new Error(validation.error || "Champion is not valid");
    return writeStorageJson(STORAGE_CHAMPION, validation.champion);
}

function loadChampion() {
    const raw = readStorageJson(STORAGE_CHAMPION);
    if (!raw) return { champion: null };
    return validateChampion(raw);
}
