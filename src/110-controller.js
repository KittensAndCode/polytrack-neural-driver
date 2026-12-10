class NeuralDriverApp {
    constructor(pml) {
        this.pml = pml;
        this.settings = loadSettings();
        this.savedInfo = null;
        this.model = null;
        this.modelLabel = "none";
        this.storageWarned = false;
        this.dashboard = null;
        this.bridge = null;
        this.trainer = null;
        this.ga = null;
        this.runState = "idle";
        this.trackCapture = null;
        this.trackKey = null;
        this.trackInfo = null;
        this.maxFrames = 60000;
        this.startRequested = false;
        this.resumeAfterConfigure = false;
        this.evalPending = false;
        this.pendingRequestId = null;
        this.pendingIndex = null;
        this.currentResult = null;
        this.lastProgress = null;
        this.bestRun = null;
        this.bridgeStatus = "";
        this.playerCarStatus = "";
        this.statusText = "Starting…";
        this.statusKind = "info";
        this.liveState = null;
        this.livePrev = null;
        this.livePrevForward = null;
        this.livePrevControls = null;
        this.liveBootFrames = 0;
        this.liveBootDone = false;
        this.lastLiveUi = 0;
        this.lastProgressUi = 0;
    }

    installBridge() {
        if (this.bridge) return;
        this.bridge = new GameBridge({
            onStatus: (message) => {
                this.bridgeStatus = message;
                this.refreshDashboard();
            },
            onTrack: (capture) => this.handleTrack(capture),
            onPlayerCar: (carId) => this.handlePlayerCar(carId),
            onState: (state) => this.handleState(state),
            onFinish: () => this.handleFinish(),
        });
        this.bridge.install();
        this.trainer = new TrainingManager({
            getSimURL: () => this.pml.getSimURL(),
            markInternalWorker: (worker) => this.bridge.markInternalWorker(worker),
            handlers: {
                onStatus: (message) => {
                    this.bridgeStatus = message;
                    this.refreshDashboard();
                },
                onTrackInfo: (info) => this.handleTrackInfo(info),
                onProgress: (progress) => this.handleProgress(progress),
                onResult: (result) => this.handleResult(result),
                onError: (message, pending) => this.handleTrainerError(message, pending),
            },
        });
    }

    initDashboard() {
        if (!this.dashboard) {
            this.dashboard = new Dashboard({
                onStart: () => this.start(),
                onPause: () => this.pause(),
                onResume: () => this.resume(),
                onStop: () => this.stop(),
                onReset: () => this.reset(),
                onSave: () => this.saveBest(),
                onLoad: () => this.loadSaved(),
                onToggleAi: () => this.toggleAi(),
                onSettingsChange: (raw) => this.applySettings(raw),
            });
        }
        if (!this.dashboard.root) this.dashboard.build();
        this.dashboard.applySettings(this.settings);
        this.loadSavedInfo();
        this.refreshDashboard(true);
    }

    onGameLoad() {
        this.initDashboard();
        this.dashboard?.show();
        this.loadSavedInfo();
        if (this.trackInfo && this.trainer?.ready) {
            this.setStatus("Ready — press Start", "info");
        } else if (this.trackCapture) {
            this.setStatus("Preparing training worker…", "info");
        } else {
            this.setStatus("Waiting for a track to load", "info");
        }
        this.refreshDashboard(true);
    }

    loadSavedInfo() {
        if (this.savedInfo) return;
        const loaded = loadChampion();
        if (loaded.champion) {
            this.savedInfo = loaded.champion;
        } else if (loaded.error) {
            this.dashboard?.setNotice(loaded.error, "error");
        }
    }

    toggleDashboard() {
        if (!this.dashboard) return;
        this.dashboard.toggle();
    }

    setStatus(text, kind = "info") {
        this.statusText = text;
        this.statusKind = kind;
        this.refreshDashboard(true);
    }

    handleTrack(capture) {
        if (!capture || !capture.track) return;
        const changed = capture.key !== this.trackKey;
        if (!changed) {
            if (this.trainer && (!this.trainer.ready || !this.trainer.worker)) {
                this.scheduleConfigure(capture);
            }
            return;
        }

        this.disableAi("track changed", true);
        const hadRun = this.ga || this.runState === "running" || this.runState === "paused";
        this.ga = null;
        this.runState = "idle";
        this.evalPending = false;
        this.pendingRequestId = null;
        this.pendingIndex = null;
        this.currentResult = null;
        this.lastProgress = null;
        this.bestRun = null;
        this.liveState = null;
        this.trackInfo = null;
        this.trackKey = capture.key;
        this.trackCapture = capture;
        this.resumeAfterConfigure = false;
        this.resetLiveSequence();
        if (hadRun) {
            this.startRequested = false;
            this.setStatus("Track changed — training reset; press Start", "warning");
        } else {
            this.setStatus("Track captured — preparing trainer…", "info");
        }
        this.bridgeStatus = "track captured";
        this.playerCarStatus = "";
        this.refreshDashboard(true);
        this.scheduleConfigure(capture);
    }

    scheduleConfigure(capture) {
        // The capture hook runs inside the game's Worker.postMessage. Defer the
        // synchronous getSimURL()/worker setup so creating the player car is
        // never blocked by the trainer.
        const key = capture.key;
        setTimeout(() => {
            if (this.trackCapture !== capture || this.trackKey !== key) return;
            this.trainer.configure(capture);
        }, 0);
    }

    handleTrackInfo(info) {
        if (!info || info.trackKey !== this.trackKey) return;
        this.trackInfo = info;
        this.maxFrames = episodeFramesForTrack(info);
        this.bridgeStatus = "training worker ready";
        this.refreshDashboard(true);

        if (this.resumeAfterConfigure) {
            this.resumeAfterConfigure = false;
            this.runState = "running";
            this.setStatus("Resumed", "running");
            this.requestNextEvaluation();
            return;
        }
        if (this.startRequested) {
            this.startRequested = false;
            this.startRunNow();
            return;
        }
        if (this.runState === "running") {
            this.requestNextEvaluation();
            return;
        }
        if (this.runState === "paused") {
            this.setStatus("Paused — press Resume", "warning");
            return;
        }
        this.setStatus(`Ready — ${info.totalCheckpoints} checkpoints, ${Math.round(info.totalLength)} m`, "info");
    }

    start() {
        if (this.runState === "running") return;
        if (this.runState === "paused") {
            this.resume();
            return;
        }
        if (!this.trackInfo || !this.trainer?.ready) {
            this.startRequested = true;
            this.setStatus("Waiting for track and training worker…", "info");
            if (this.trackCapture && (!this.trainer?.ready || !this.trainer?.worker)) {
                this.trainer.configureAgain(this.trackCapture);
            }
            return;
        }
        if (this.trainer.busy) {
            this.startRequested = true;
            this.trainer.cancel();
            this.setStatus("Waiting for the previous attempt to stop…", "warning");
            return;
        }
        this.startRunNow();
    }

    startRunNow() {
        if (!this.trackInfo || !this.trainer?.ready) {
            this.startRequested = true;
            this.setStatus("Waiting for track and training worker…", "info");
            return;
        }
        if (this.trainer.busy) {
            this.startRequested = true;
            this.trainer.cancel();
            return;
        }
        let arch;
        try {
            arch = normalizeArchitecture(this.settings);
        } catch (error) {
            this.setStatus(`Invalid network architecture: ${safeErrorMessage(error)}`, "error");
            return;
        }
        this.ga = new GeneticAlgorithm(arch, this.settings.populationSize, 1);
        this.runState = "running";
        this.startRequested = false;
        this.evalPending = false;
        this.pendingRequestId = null;
        this.pendingIndex = null;
        this.currentResult = null;
        this.lastProgress = null;
        this.dashboard?.setNotice("New population created", "info");
        this.requestNextEvaluation();
    }

    requestNextEvaluation() {
        if (this.runState !== "running" || !this.ga) return;
        if (!this.trainer?.ready) {
            this.setStatus("Training worker is not ready", "warning");
            this.runState = "paused";
            return;
        }
        if (this.evalPending) return;

        if (this.ga.current()?.evaluated) {
            const evolved = this.ga.advance(this.settings);
            if (evolved) this.afterGeneration();
        }

        const genome = this.ga.current();
        if (!genome) {
            this.runState = "paused";
            this.setStatus("Population is empty", "error");
            return;
        }
        if (genome.evaluated) {
            // Guard against an impossible state; never re-score an attempt.
            this.runState = "paused";
            this.setStatus("Internal error: current genome was already scored", "error");
            return;
        }

        this.evalPending = true;
        this.pendingIndex = this.ga.currentIndex();
        this.currentResult = null;
        this.lastProgress = null;
        try {
            this.pendingRequestId = this.trainer.evaluate({
                weights: genome.weights,
                arch: this.ga.arch,
                maxFrames: this.maxFrames,
                generation: this.ga.generation,
                index: this.ga.currentIndex(),
                trackKey: this.trackKey,
            });
        } catch (error) {
            this.evalPending = false;
            this.pendingRequestId = null;
            this.runState = "paused";
            this.setStatus(`Cannot evaluate: ${safeErrorMessage(error)}`, "error");
            return;
        }
        this.setStatus(
            `Generation ${this.ga.generation} — individual ${this.ga.currentIndex() + 1}/${this.ga.size()}`,
            "running",
        );
    }

    handleProgress(progress) {
        if (!this.evalPending || progress.requestId !== this.pendingRequestId) return;
        this.lastProgress = progress;
        const now = Date.now();
        if (now - this.lastProgressUi > 250) {
            this.lastProgressUi = now;
            this.refreshDashboard();
        }
    }

    handleResult(result) {
        const requestId = result?.requestId;
        if (!this.evalPending || (requestId != null && requestId !== this.pendingRequestId)) return;
        this.evalPending = false;
        this.pendingRequestId = null;
        this.pendingIndex = null;

        if (this.runState !== "running" || !this.ga) {
            if (this.startRequested) {
                this.startRequested = false;
                this.startRunNow();
            } else {
                this.refreshDashboard(true);
            }
            return;
        }

        if (result.cancelled) {
            // A pause/stop cancelled this attempt before it was scored. Never
            // count a cancelled attempt; resume re-evaluates this genome.
            if (this.runState === "running") this.requestNextEvaluation();
            else this.refreshDashboard(true);
            return;
        }

        if (result.generation !== this.ga.generation || result.index !== this.ga.currentIndex()) {
            this.setStatus("Ignored a stale training result", "warning");
            this.requestNextEvaluation();
            return;
        }

        if (!Number.isFinite(result.fitness)) {
            this.runState = "paused";
            this.setStatus("Training result had no finite fitness; attempt discarded", "error");
            return;
        }

        const genome = this.ga.current();
        if (!this.ga.recordResult(result.index, result)) {
            this.setStatus("Ignored a duplicate training result", "warning");
            this.requestNextEvaluation();
            return;
        }

        this.currentResult = result;
        this.lastProgress = null;
        if (result.fitness > (Number.isFinite(this.bestRun?.fitness) ? this.bestRun.fitness : -Infinity)) {
            const snapshot = snapshotGenome(genome, this.ga.arch, this.ga.generation, this.trackKey);
            this.bestRun = snapshot;
            this.setModelFromSnapshot(snapshot, "run");
            this.persistSnapshot(snapshot, true);
        }

        const evolved = this.ga.advance(this.settings);
        if (evolved) this.afterGeneration();
        this.requestNextEvaluation();
    }

    afterGeneration() {
        const finishedGeneration = this.ga.generation - 1;
        const stats = this.ga.lastStats;
        this.dashboard?.setNotice(
            `Generation ${finishedGeneration} complete — best ${formatFitness(stats.best)}, average ${formatFitness(stats.average)}`,
            "success",
        );
        if (this.bestRun) this.persistSnapshot(this.bestRun, true);
    }

    pause() {
        if (this.runState !== "running") return;
        this.runState = "paused";
        if (this.evalPending) this.trainer.cancel();
        this.setStatus("Paused", "warning");
    }

    resume() {
        if (this.runState !== "paused") return;
        if (!this.trainer?.ready) {
            this.resumeAfterConfigure = true;
            if (this.trackCapture) this.trainer.configureAgain(this.trackCapture);
            this.setStatus("Reconnecting training worker…", "warning");
            return;
        }
        this.runState = "running";
        this.setStatus("Resumed", "running");
        this.requestNextEvaluation();
    }

    stop() {
        if (this.runState !== "running" && this.runState !== "paused") return;
        this.startRequested = false;
        this.resumeAfterConfigure = false;
        if (this.evalPending) this.trainer.cancel();
        this.runState = "stopped";
        if (this.bestRun) this.persistSnapshot(this.bestRun, true);
        this.setStatus("Stopped", "warning");
    }

    reset() {
        this.startRequested = false;
        this.resumeAfterConfigure = false;
        if (this.trainer?.busy) this.trainer.cancel();
        this.ga = null;
        this.runState = "idle";
        this.evalPending = false;
        this.pendingRequestId = null;
        this.pendingIndex = null;
        this.currentResult = null;
        this.lastProgress = null;
        this.bestRun = null;
        if (this.trackInfo) {
            this.setStatus("Ready — press Start", "info");
        } else if (this.trackCapture) {
            this.setStatus("Preparing training worker…", "info");
        } else {
            this.setStatus("Waiting for a track to load", "info");
        }
        this.dashboard?.setNotice("Training run reset (saved champion kept)", "info");
    }

    handleTrainerError(message, pending) {
        this.evalPending = false;
        this.pendingRequestId = null;
        this.pendingIndex = null;
        this.startRequested = false;
        this.resumeAfterConfigure = false;
        if (this.runState === "running") this.runState = "paused";
        if (/track configuration|no track|track has no/i.test(message)) this.trackInfo = null;
        this.setStatus(message, "error");
        this.dashboard?.setNotice(message, "error");
    }

    handlePlayerCar(carId) {
        this.resetLiveSequence();
        this.liveState = null;
        if (carId == null) {
            this.playerCarStatus = "player car removed";
            this.disableAi("player car removed", true);
        } else {
            this.playerCarStatus = `player car ${carId}`;
            // A new car may mean a restart or a respawned race. Releasing the
            // old controls and requiring an explicit AI enable prevents the
            // policy from steering a car the user did not hand it.
            if (this.bridge?.aiEnabled) this.disableAi("player car recreated", false);
        }
        this.refreshDashboard();
    }

    handleState(state) {
        this.liveState = state;
        if (this.bridge?.aiEnabled) {
            if (this.isLiveCrash(state)) {
                this.disableAi("car left the track", false);
                this.setStatus("AI off — car left the track", "warning");
            } else if (this.model && this.trackInfo) {
                try {
                    this.driveLive(state);
                } catch (error) {
                    this.disableAi("AI error", true);
                    this.setStatus(`AI error: ${safeErrorMessage(error)}`, "error");
                    return;
                }
            }
        }
        const now = Date.now();
        if (now - this.lastLiveUi > 100) {
            this.lastLiveUi = now;
            this.refreshDashboard();
        }
    }

    isLiveCrash(state) {
        const p = state?.position;
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return true;
        if (!this.trackInfo) return false;
        const minY = finite(this.trackInfo.minY, -Infinity);
        const maxY = finite(this.trackInfo.maxY, Infinity);
        return p.y < minY || p.y > maxY;
    }

    driveLive(state) {
        if (state.finishFrames != null) return;

        const distanceJump = this.livePrev
            ? Math.hypot(state.position.x - this.livePrev.position.x, state.position.z - this.livePrev.position.z)
            : 0;
        if (this.livePrev && (state.frames < this.livePrev.frames || distanceJump > 50)) {
            this.resetLiveSequence();
        }

        const basis = getForwardBasis(state);
        if (!this.liveBootDone) {
            const boot = { up: true, right: false, down: false, left: false, reset: false };
            this.liveBootFrames++;
            this.bridge.setAiControls(boot);
            this.livePrev = state;
            this.livePrevForward = { x: basis.fx, z: basis.fz };
            this.livePrevControls = boot;
            if (this.liveBootFrames >= 10) this.liveBootDone = true;
            return;
        }

        const observation = buildObservation(
            state,
            this.livePrev,
            this.trackInfo,
            this.maxFrames,
            state.frames,
            this.livePrevControls,
            this.livePrevForward,
            basis,
        );
        const outputs = forwardNetwork(this.model.weights, this.model.arch, observation);
        const controls = controlsFromOutputs(outputs);
        this.bridge.setAiControls(controls);
        this.livePrev = state;
        this.livePrevForward = { x: basis.fx, z: basis.fz };
        this.livePrevControls = controls;
    }

    resetLiveSequence() {
        this.livePrev = null;
        this.livePrevForward = null;
        this.livePrevControls = null;
        this.liveBootFrames = 0;
        this.liveBootDone = false;
    }

    handleFinish() {
        if (!this.bridge?.aiEnabled) return;
        this.disableAi("finished", true);
        this.setStatus("AI finished the race", "success");
    }

    toggleAi() {
        if (this.bridge?.aiEnabled) {
            this.disableAi("disabled by user", false);
            return;
        }
        if (!this.model) {
            this.setStatus("No champion available — train or press Load Saved", "warning");
            this.dashboard?.setNotice("No champion available. Train one or click Load Saved.", "error");
            return;
        }
        if (!this.trackInfo) {
            this.setStatus("Track data is still loading", "warning");
            return;
        }
        if (this.liveState?.finishFrames != null) {
            this.setStatus("This race is already finished — start a new run", "warning");
            return;
        }
        const validation = validateChampion(this.model);
        if (!validation.champion) {
            this.setStatus(`Champion is invalid: ${validation.error}`, "error");
            return;
        }
        this.model = validation.champion;
        this.resetLiveSequence();
        this.bridge.setAiEnabled(true);
        this.setStatus("AI driving enabled", "success");
    }

    disableAi(reason, silent) {
        const wasEnabled = !!this.bridge?.aiEnabled;
        this.resetLiveSequence();
        if (!wasEnabled) return;
        this.bridge.setAiEnabled(false);
        if (!silent) this.setStatus(`AI off — ${reason}`, "info");
        else this.refreshDashboard();
    }

    applySettings(raw) {
        let hidden;
        try {
            hidden = parseHiddenLayers(raw.hidden);
        } catch (error) {
            return { error: safeErrorMessage(error) };
        }
        const next = sanitizeSettings({ ...this.settings, ...raw, hidden });
        let warning = null;
        if (this.ga) {
            try {
                const arch = normalizeArchitecture(next);
                if (!architectureEquals(arch, this.ga.arch)) {
                    warning = "Architecture changes apply after Reset.";
                } else if (next.populationSize !== this.ga.size()) {
                    warning = "Population size changes apply next generation.";
                }
            } catch {
                // sanitizeSettings already falls back to a valid architecture.
            }
        }
        this.settings = next;
        saveSettings(next);
        if (warning) this.dashboard?.setNotice(warning, "warning");
        this.refreshDashboard();
        return { settings: next };
    }

    saveBest() {
        const snapshot = this.bestRun || this.model;
        if (!snapshot) {
            this.setStatus("Nothing to save — train a champion first", "warning");
            return;
        }
        if (this.persistSnapshot(snapshot, false)) {
            this.setStatus("Best network saved", "success");
            this.dashboard?.setNotice("Champion saved to browser storage", "success");
        }
    }

    loadSaved() {
        const loaded = loadChampion();
        if (!loaded.champion) {
            const message = loaded.error || "No saved champion found";
            this.setStatus(message, "error");
            this.dashboard?.setNotice(message, "error");
            return;
        }
        this.savedInfo = loaded.champion;
        this.setModelFromSnapshot(loaded.champion, "saved");
        this.resetLiveSequence();
        this.setStatus(
            `Loaded saved champion (generation ${loaded.champion.generation}, fitness ${formatFitness(loaded.champion.fitness)})`,
            "success",
        );
        this.dashboard?.setNotice("Saved champion loaded for AI driving", "success");
    }

    setModelFromSnapshot(snapshot, source) {
        const arch = normalizeArchitecture(snapshot.arch);
        this.model = {
            ...snapshot,
            arch,
            weights: snapshot.weights.slice(),
        };
        this.modelLabel = `${source} · G${snapshot.generation ?? 0} · ${formatFitness(snapshot.fitness)}`;
    }

    persistSnapshot(snapshot, automatic) {
        try {
            const ok = saveChampion(snapshot);
            if (!ok) throw new Error("browser storage rejected the write");
            this.savedInfo = snapshot;
            return true;
        } catch (error) {
            if (!this.storageWarned) {
                this.storageWarned = true;
                const message = `Could not save champion: ${safeErrorMessage(error)}`;
                this.dashboard?.setNotice(message, "error");
                if (!automatic) this.setStatus(message, "error");
            }
            return false;
        }
    }

    refreshDashboard(force = false) {
        if (!this.dashboard) return;
        const ga = this.ga;
        const stats = ga ? ga.stats() : null;
        const liveProgress = this.liveState && this.trackInfo ? routeProgress(this.liveState, this.trackInfo) : null;
        const progressRatio = liveProgress
            ? liveProgress.ratio
            : this.lastProgress
                ? this.lastProgress.progressRatio
                : this.currentResult
                    ? this.currentResult.progressRatio
                    : 0;
        const routeText = liveProgress || this.lastProgress || this.currentResult
            ? formatPercent(progressRatio)
            : "—";
        const checkpointTotal = this.trackInfo?.totalCheckpoints ?? 0;
        const checkpointIndex = liveProgress
            ? this.liveState.nextCheckpointIndex
            : this.lastProgress
                ? this.lastProgress.checkpointIndex
                : this.currentResult
                    ? this.currentResult.maxCheckpointIndex
                    : null;
        const checkpointText = checkpointIndex != null && checkpointTotal > 0
            ? `${checkpointIndex}/${checkpointTotal}`
            : "—";
        const speed = this.liveState
            ? `${finite(this.liveState.speedKmh).toFixed(0)} km/h`
            : this.lastProgress
                ? `${finite(this.lastProgress.speedKmh).toFixed(0)} km/h`
                : "—";
        const currentFitness = this.currentResult
            ? formatFitness(this.currentResult.fitness)
            : this.evalPending
                ? "running…"
                : "—";
        const best = this.bestRun ? formatFitness(this.bestRun.fitness) : "—";
        const average = stats && Number.isFinite(stats.average) ? formatFitness(stats.average) : "—";
        const individual = ga ? `${Math.min(ga.currentIndex() + 1, ga.size())}/${ga.size()}` : "—";
        const aiEnabled = !!this.bridge?.aiEnabled;
        const bridgeParts = [this.bridgeStatus, this.playerCarStatus].filter(Boolean);
        this.dashboard.setState({
            status: this.statusText,
            statusKind: this.statusKind,
            generation: ga ? String(ga.generation) : "0",
            individual,
            population: ga ? String(ga.size()) : "—",
            currentFitness,
            best,
            average,
            progress: routeText,
            progressRatio,
            speed,
            checkpoint: checkpointText,
            ai: aiEnabled ? "ON" : "OFF",
            model: this.modelLabel === "none" && this.savedInfo ? "saved available" : this.modelLabel,
            bridge: bridgeParts.join(" · "),
            aiEnabled,
            startDisabled: this.runState === "running" || this.runState === "paused",
            pauseDisabled: this.runState !== "running",
            resumeDisabled: this.runState !== "paused",
            stopDisabled: this.runState !== "running" && this.runState !== "paused",
        });
    }
}
