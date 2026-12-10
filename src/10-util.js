function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function finite(value, fallback = 0) {
    return Number.isFinite(value) ? value : fallback;
}

function clamp01(value) {
    return clamp(finite(value, 0), 0, 1);
}

function randomRange(min, max) {
    return min + Math.random() * (max - min);
}

function cloneData(value) {
    if (value == null || typeof value !== "object") return value;
    if (typeof structuredClone === "function") {
        try {
            return structuredClone(value);
        } catch {
            // Fall through to the small recursive clone below.
        }
    }
    if (ArrayBuffer.isView(value)) return value.slice();
    if (value instanceof ArrayBuffer) return value.slice(0);
    if (value instanceof Date) return new Date(value.getTime());
    if (Array.isArray(value)) return value.map(cloneData);
    const copy = {};
    for (const key of Object.keys(value)) copy[key] = cloneData(value[key]);
    return copy;
}

function hashString(text) {
    // FNV-1a, only used to detect that the active track changed.
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return `${(hash >>> 0).toString(16)}:${text.length}`;
}

function readStorageJson(key) {
    try {
        const raw = globalThis.localStorage?.getItem(key);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        console.warn(`[${MOD_NAME}] Could not read ${key}:`, error);
        return null;
    }
}

function writeStorageJson(key, value) {
    try {
        const storage = globalThis.localStorage;
        if (!storage) return false;
        storage.setItem(key, JSON.stringify(value));
        return true;
    } catch (error) {
        console.warn(`[${MOD_NAME}] Could not write ${key}:`, error);
        return false;
    }
}

function formatFitness(value) {
    return Number.isFinite(value) ? value.toFixed(1) : "—";
}

function formatPercent(value) {
    return `${(clamp01(value) * 100).toFixed(1)}%`;
}

function safeErrorMessage(error) {
    if (error == null) return "Unknown error";
    if (typeof error === "string") return error;
    return String(error.message || error);
}
