// Owns the dedicated simulation worker that evaluates genomes. It is created
// from pml.getSimURL(), so the injected training case is present. All cars
// created there are separate from the game's player car and cannot disturb the
// live race.
class TrainingManager {
    constructor({ getSimURL, markInternalWorker, handlers = {} }) {
        this.getSimURL = getSimURL;
        this.markInternalWorker = markInternalWorker;
        this.handlers = handlers;
        this.worker = null;
        this.ready = false;
        this.busy = false;
        this.trackKey = null;
        this.trackInfo = null;
        this.pending = null;
        this.pendingCapture = null;
        this.nextRequestId = 1;
        this.configRequestId = null;
        this.pingRequestId = null;
        this.configTimer = null;
        this.pingTimer = null;
        this.evalTimer = null;
        this.cancelTimer = null;
    }

    configure(capture) {
        if (!capture || !capture.track || !capture.init) {
            this.handlers.onError?.("No track capture is available");
            return;
        }
        if (this.worker && this.trackKey === capture.key) return;
        this.dispose();

        this.trackKey = capture.key;
        this.trackInfo = null;
        this.ready = false;
        this.busy = false;
        this.pending = null;
        this.pendingCapture = null;
        this.configRequestId = this.nextRequestId++;
        this.pingRequestId = this.nextRequestId++;

        let url;
        try {
            url = this.getSimURL();
        } catch (error) {
            this.handlers.onError?.(`Could not build training worker URL: ${safeErrorMessage(error)}`);
            return;
        }

        let worker;
        try {
            worker = new Worker(url);
        } catch (error) {
            this.handlers.onError?.(`Could not create training worker: ${safeErrorMessage(error)}`);
            return;
        }

        this.worker = worker;
        this.markInternalWorker?.(worker);
        worker.addEventListener("message", (event) => {
            if (this.worker !== worker) return;
            this.handleMessage(event);
        });
        worker.addEventListener("error", (event) => {
            if (this.worker !== worker) return;
            this.handleWorkerError(event);
        });
        worker.addEventListener("messageerror", () => {
            if (this.worker !== worker) return;
            this.fail("Training worker sent a message that could not be deserialized", true);
        });

        this.handlers.onStatus?.("Creating training worker…");
        try {
            // Do not send Init yet. Messages posted before the worker finishes
            // loading are queued and replayed by the game's worker startup
            // code, which has not initialized its realtime clock variables at
            // that point. A realtime Init replayed early throws a TDZ error
            // ("Cannot access 'o' before initialization"). PING is safe to
            // replay because the injected handler only posts PONG and
            // returns. PONG is delivered after the startup task completes, so
            // it is a reliable readiness signal.
            this.pendingCapture = capture;
            worker.postMessage({ messageType: MSG.PING, requestId: this.pingRequestId });
        } catch (error) {
            this.fail(`Could not contact training worker: ${safeErrorMessage(error)}`, true);
            return;
        }

        this.pingTimer = setTimeout(() => {
            if (!this.ready) {
                this.fail(
                    "Training worker did not respond. PolyModLoader may not have injected the mod into the simulation bundle.",
                    true,
                );
            }
        }, 12000);
    }

    sendInitialConfiguration() {
        const capture = this.pendingCapture;
        if (!capture || !this.worker) return;
        this.pendingCapture = null;
        try {
            // The captured Init supplies the real 0.6.3 track-part collision
            // configuration, car mass offset, and collision shape vertices.
            // isRealtime is forced true so the worker installs its cheap 60 Hz
            // no-op loop instead of the non-realtime 0 ms polling loop. Our
            // cars are stepped manually and are not placed in the worker's
            // own car list.
            this.worker.postMessage({ ...capture.init, isRealtime: true });
            this.worker.postMessage({
                messageType: MSG.CONFIGURE,
                requestId: this.configRequestId,
                trackKey: capture.key,
                track: cloneData(capture.track),
            });
        } catch (error) {
            this.fail(`Could not configure training worker: ${safeErrorMessage(error)}`, true);
            return;
        }

        clearTimeout(this.configTimer);
        this.configTimer = setTimeout(() => {
            if (!this.ready) this.fail("Training worker timed out while decoding the track", true);
        }, 20000);
    }

    configureAgain(capture) {
        if (capture) this.configure(capture);
    }

    evaluate({ weights, arch, maxFrames, generation, index, trackKey }) {
        if (!this.worker || !this.ready) throw new Error("Training worker is not ready");
        if (this.busy || this.pending) throw new Error("Training worker is already evaluating a genome");
        if (!trackKey || trackKey !== this.trackKey) throw new Error("Training worker has a different track");
        const requestId = this.nextRequestId++;
        this.pending = { requestId, generation, index, startedAt: Date.now() };
        this.busy = true;
        this.armEvaluationTimer();
        try {
            this.worker.postMessage({
                messageType: MSG.EVALUATE,
                requestId,
                trackKey,
                generation,
                index,
                arch,
                weights: Array.from(weights),
                maxFrames,
            });
        } catch (error) {
            this.clearEvaluation();
            throw error;
        }
        return requestId;
    }

    cancel() {
        if (!this.worker || !this.pending) return;
        try {
            this.worker.postMessage({ messageType: MSG.CANCEL, requestId: this.pending.requestId });
        } catch (error) {
            this.fail(`Could not cancel evaluation: ${safeErrorMessage(error)}`, true);
            return;
        }
        clearTimeout(this.cancelTimer);
        this.cancelTimer = setTimeout(() => {
            if (this.pending) {
                this.fail("Training worker did not acknowledge cancellation", true);
            }
        }, 8000);
    }

    armEvaluationTimer() {
        clearTimeout(this.evalTimer);
        this.evalTimer = setTimeout(() => {
            if (this.pending) this.fail("Evaluation watchdog expired; the training worker stopped responding", true);
        }, 120000);
    }

    handleMessage(event) {
        const data = event?.data;
        if (!data || typeof data !== "object") return;
        const type = data.messageType;

        if (type === MSG.TRACK_INFO) {
            if (data.requestId !== this.configRequestId) return;
            if (data.trackKey !== this.trackKey) return;
            clearTimeout(this.pingTimer);
            clearTimeout(this.configTimer);
            this.pingTimer = null;
            this.configTimer = null;
            this.ready = true;
            this.trackInfo = data;
            this.handlers.onStatus?.("Training worker ready");
            this.handlers.onTrackInfo?.(data);
            return;
        }

        if (type === MSG.PONG) {
            if (data.requestId !== this.pingRequestId) return;
            clearTimeout(this.pingTimer);
            this.pingTimer = null;
            // PONG is only delivered after the worker's startup task has
            // finished, so Init can no longer be replayed before the worker's
            // realtime clock variables are initialized.
            this.sendInitialConfiguration();
            return;
        }

        if (type === MSG.PROGRESS) {
            if (!this.pending || data.requestId !== this.pending.requestId) return;
            this.armEvaluationTimer();
            this.handlers.onProgress?.(data);
            return;
        }

        if (type === MSG.RESULT) {
            if (!this.pending || data.requestId !== this.pending.requestId) return;
            const pending = this.pending;
            this.clearEvaluation();
            this.handlers.onResult?.({ ...data, generation: data.generation ?? pending.generation, index: data.index ?? pending.index });
            return;
        }

        if (type === MSG.ERROR) {
            const message = data.error || "Unknown training worker error";
            if (data.type === "configureError") {
                if (data.requestId !== this.configRequestId) return;
                this.fail(`Track configuration failed: ${message}`, true);
                return;
            }
            if (this.pending && data.requestId === this.pending.requestId) {
                const failed = this.pending;
                this.clearEvaluation();
                this.handlers.onError?.(`Evaluation failed: ${message}`, failed);
                return;
            }
            // Ignore errors that belong to a cancelled older request.
            if (data.requestId != null) return;
            this.handlers.onError?.(`Training worker error: ${message}`, null);
        }
    }

    handleWorkerError(event) {
        const message = event?.message ? String(event.message) : "unknown worker script error";
        this.fail(`Training worker crashed: ${message}`, true);
    }

    clearEvaluation() {
        clearTimeout(this.evalTimer);
        clearTimeout(this.cancelTimer);
        this.evalTimer = null;
        this.cancelTimer = null;
        this.pending = null;
        this.busy = false;
    }

    fail(message, terminate) {
        clearTimeout(this.evalTimer);
        clearTimeout(this.cancelTimer);
        clearTimeout(this.configTimer);
        clearTimeout(this.pingTimer);
        this.evalTimer = null;
        this.cancelTimer = null;
        this.configTimer = null;
        this.pingTimer = null;
        this.pending = null;
        this.busy = false;
        this.pendingCapture = null;
        this.ready = false;
        if (terminate && this.worker) {
            try {
                this.worker.terminate();
            } catch {
                // Already gone.
            }
            this.worker = null;
        }
        this.handlers.onError?.(message, null);
    }

    dispose() {
        clearTimeout(this.evalTimer);
        clearTimeout(this.cancelTimer);
        clearTimeout(this.configTimer);
        clearTimeout(this.pingTimer);
        this.evalTimer = null;
        this.cancelTimer = null;
        this.configTimer = null;
        this.pingTimer = null;
        if (this.worker) {
            try {
                this.worker.terminate();
            } catch {
                // Already gone.
            }
        }
        this.worker = null;
        this.ready = false;
        this.busy = false;
        this.pending = null;
        this.pendingCapture = null;
        this.trackInfo = null;
    }
}
