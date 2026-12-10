class GameBridge {
    constructor(handlers = {}) {
        this.handlers = handlers;
        this.workerInit = new WeakMap();
        this.workerRealtime = new WeakMap();
        this.workerPlayerCar = new WeakMap();
        this.liveWorkers = new WeakSet();
        this.internalWorkers = new WeakSet();
        this.realtimeWorker = null;
        this.playerCarId = null;
        this.latestInit = null;
        this.trackCapture = null;
        this.trackKey = null;
        this.liveState = null;
        this.aiEnabled = false;
        this.aiControls = null;
        this.aiStartSent = false;
        this.lastAiSend = 0;
        this.lastStateAt = 0;
        this.finishNotified = false;
        this.lastMalformedReport = 0;
    }

    install() {
        if (typeof Worker === "undefined") return;
        if (!Worker.prototype.__ptndOriginalPostMessage) {
            const original = Worker.prototype.postMessage;
            Worker.prototype.postMessage = function patchedPostMessage(message) {
                try {
                    globalThis.__ptndWorkerCaptureHook?.(this, message);
                } catch (error) {
                    console.warn(`[${MOD_NAME}] Worker capture failed:`, error);
                }
                return original.apply(this, arguments);
            };
            Worker.prototype.__ptndOriginalPostMessage = original;
        }
        globalThis.__ptndWorkerCaptureHook = (worker, message) => this.handleOutgoing(worker, message);
    }

    // The dedicated training worker also goes through the patched
    // Worker.prototype.postMessage. Mark it so its Init/CreateCar-like traffic
    // can never be mistaken for the game's real player simulation.
    markInternalWorker(worker) {
        if (worker) this.internalWorkers.add(worker);
    }

    handleOutgoing(worker, message) {
        if (this.internalWorkers.has(worker)) return;
        if (!message || typeof message !== "object") return;
        const type = message.messageType;
        if (type === GAME_MSG.INIT) {
            this.captureInit(worker, message);
        } else if (type === GAME_MSG.CREATE_CAR) {
            this.captureCar(worker, message);
        } else if (type === GAME_MSG.DELETE_CAR) {
            this.captureDelete(worker, message);
        } else if (type === GAME_MSG.CONTROL_CAR) {
            this.captureControl(worker, message);
        }
    }

    captureInit(worker, message) {
        if (this.internalWorkers.has(worker)) return;
        if (message.version !== GAME_VERSION || !Array.isArray(message.trackParts)) return;
        const init = cloneData(message);
        this.workerInit.set(worker, init);
        this.latestInit = init;
        const realtime = message.isRealtime === true;
        this.workerRealtime.set(worker, realtime);
        if (realtime) {
            this.realtimeWorker = worker;
            this.playerCarId = null;
            this.liveState = null;
            this.aiControls = null;
            this.aiStartSent = false;
            this.lastStateAt = 0;
            this.finishNotified = false;
            this.attachLive(worker);
            this.handlers.onStatus?.("Game simulation worker captured");
        }
    }

    captureCar(worker, message) {
        if (this.internalWorkers.has(worker)) return;
        if (typeof message.trackData !== "string" || message.carRecording != null) return;
        const init = this.workerInit.get(worker) || this.latestInit;
        if (!init) {
            this.handlers.onStatus?.("Car created before training init was captured; reload the track");
            return;
        }
        const track = cloneData({
            mountainVertices: message.mountainVertices,
            mountainOffset: message.mountainOffset,
            trackData: message.trackData,
        });
        if (!track.mountainVertices || !track.mountainOffset) return;
        const key = `${hashString(track.trackData)}|${finite(track.mountainOffset.x)}|${finite(track.mountainOffset.y)}|${finite(track.mountainOffset.z)}`;
        const keyChanged = key !== this.trackKey;
        this.trackKey = key;
        this.trackCapture = { init, track, key };

        const realtime = this.workerRealtime.get(worker) === true || worker === this.realtimeWorker;
        if (realtime) {
            this.workerPlayerCar.set(worker, message.carId);
            this.playerCarId = message.carId;
            this.liveState = null;
            this.aiControls = null;
            this.aiStartSent = false;
            this.lastAiSend = 0;
            this.lastStateAt = 0;
            this.finishNotified = false;
            this.handlers.onPlayerCar?.(message.carId);
        }
        if (keyChanged) {
            this.handlers.onTrack?.(this.trackCapture);
        }
    }

    captureDelete(worker, message) {
        if (worker !== this.realtimeWorker || message.carId !== this.playerCarId) return;
        this.playerCarId = null;
        this.liveState = null;
        this.aiControls = null;
        this.aiStartSent = false;
        this.lastStateAt = 0;
        this.handlers.onPlayerCar?.(null);
    }

    captureControl(worker, message) {
        if (!this.aiEnabled || !this.aiControls) return;
        if (worker !== this.realtimeWorker || message.carId !== this.playerCarId) return;
        message.up = !!this.aiControls.up;
        message.right = !!this.aiControls.right;
        message.down = !!this.aiControls.down;
        message.left = !!this.aiControls.left;
        // Keep a real reset request from the player; otherwise a crash would
        // leave the AI in a car it cannot recover.
        message.reset = message.reset === true;
    }

    attachLive(worker) {
        if (this.liveWorkers.has(worker)) return;
        this.liveWorkers.add(worker);
        worker.addEventListener("message", (event) => this.handleLiveMessage(worker, event));
    }

    handleLiveMessage(worker, event) {
        if (worker !== this.realtimeWorker) return;
        const data = event?.data;
        if (!data || data.messageType !== GAME_MSG.UPDATE_RESULT) return;
        if (!Array.isArray(data.carStateBuffers) || this.playerCarId == null) return;
        for (const buffer of data.carStateBuffers) {
            try {
                const decoded = decodeUpdateBuffer(buffer);
                if (decoded.carId !== this.playerCarId) continue;
                this.liveState = decoded.state;
                this.lastStateAt = Date.now();
                if (decoded.state.finishFrames != null) {
                    this.aiControls = null;
                    if (!this.finishNotified) {
                        this.finishNotified = true;
                        this.handlers.onFinish?.();
                    }
                }
                this.handlers.onState?.(decoded.state);
            } catch (error) {
                this.reportMalformed(error);
            }
        }
    }

    reportMalformed(error) {
        const now = Date.now();
        if (now - this.lastMalformedReport < 5000) return;
        this.lastMalformedReport = now;
        this.handlers.onStatus?.(`Ignored malformed car state: ${safeErrorMessage(error)}`);
    }

    setAiEnabled(enabled) {
        this.aiEnabled = !!enabled;
        this.aiControls = null;
        this.aiStartSent = false;
        if (!enabled) {
            this.sendNeutral();
            return;
        }
        // The simulation worker only advances a car after StartCar, and the
        // game normally sends that in response to a human throttle press. An
        // AI policy never touches the keyboard, so it must request the start
        // itself. targetSimulationTimeFrames must be null for a realtime car.
        this.startPlayerCar();
    }

    startPlayerCar() {
        if (this.aiStartSent) return;
        if (!this.realtimeWorker || this.playerCarId == null) return;
        if (this.liveState?.finishFrames != null) return;
        this.aiStartSent = true;
        try {
            this.realtimeWorker.postMessage({
                messageType: GAME_MSG.START_CAR,
                carId: this.playerCarId,
                targetSimulationTimeFrames: null,
            });
        } catch (error) {
            this.aiStartSent = false;
            this.handlers.onStatus?.(`Could not start player car: ${safeErrorMessage(error)}`);
        }
    }

    setAiControls(controls) {
        if (!this.aiEnabled) return;
        if (!controls) {
            if (this.aiControls) {
                this.aiControls = null;
                this.sendNeutral();
            }
            return;
        }
        this.aiControls = {
            up: !!controls.up,
            right: !!controls.right,
            down: !!controls.down,
            left: !!controls.left,
            reset: false,
        };
        this.sendAiControl(false);
    }

    sendAiControl(force) {
        if (!this.aiEnabled || !this.aiControls) return;
        if (!this.realtimeWorker || this.playerCarId == null) return;
        if (this.liveState?.finishFrames != null) return;
        const now = Date.now();
        if (now - this.lastStateAt > 750) {
            // The worker stopped producing states (paused tab, deleted car,
            // reload). Release the car instead of holding stale keys down.
            this.aiControls = null;
            this.sendNeutral();
            return;
        }
        if (!force && now - this.lastAiSend < 15) return;
        this.lastAiSend = now;
        try {
            this.realtimeWorker.postMessage({
                messageType: GAME_MSG.CONTROL_CAR,
                carId: this.playerCarId,
                up: this.aiControls.up,
                right: this.aiControls.right,
                down: this.aiControls.down,
                left: this.aiControls.left,
                reset: false,
            });
        } catch (error) {
            this.aiControls = null;
            this.handlers.onStatus?.(`Could not send AI controls: ${safeErrorMessage(error)}`);
        }
    }

    sendNeutral() {
        if (!this.realtimeWorker || this.playerCarId == null) return;
        try {
            this.realtimeWorker.postMessage({
                messageType: GAME_MSG.CONTROL_CAR,
                carId: this.playerCarId,
                up: false,
                right: false,
                down: false,
                left: false,
                reset: false,
            });
        } catch {
            // The worker may already be terminating or replaced.
        }
    }
}
