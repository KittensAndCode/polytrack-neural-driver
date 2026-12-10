class Dashboard {
    constructor(callbacks = {}) {
        this.callbacks = callbacks;
        this.visible = false;
        this.noticeTimer = null;
        this.build();
    }

    build() {
        if (typeof document === "undefined" || !document.body) return;
        const root = document.createElement("div");
        root.id = "ptnd-dashboard";
        root.style.cssText = [
            "position:fixed",
            "top:72px",
            "right:16px",
            "width:360px",
            "max-height:calc(100vh - 96px)",
            "overflow:auto",
            "z-index:2147483000",
            "background:rgba(12,15,22,0.95)",
            "color:#e8eefc",
            "border:1px solid #2d3a58",
            "border-radius:10px",
            "box-shadow:0 12px 40px rgba(0,0,0,0.55)",
            "padding:12px",
            "font:12px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif",
            "display:none",
        ].join(";");
        root.addEventListener("keydown", (event) => event.stopPropagation());
        root.addEventListener("keyup", (event) => event.stopPropagation());
        root.addEventListener("pointerdown", (event) => event.stopPropagation());
        root.addEventListener("mousedown", (event) => event.stopPropagation());

        const header = document.createElement("div");
        header.style.cssText = "display:flex;align-items:center;gap:8px;margin-bottom:8px";
        const title = document.createElement("div");
        title.textContent = "Neural Driver";
        title.style.cssText = "font-size:15px;font-weight:700;letter-spacing:.2px;flex:1";
        const close = document.createElement("button");
        close.type = "button";
        close.textContent = "×";
        close.title = "Hide panel (F8)";
        close.style.cssText = "width:26px;height:24px;border:1px solid #3a4a6d;border-radius:5px;background:#1a2335;color:#c9d7f5;cursor:pointer;font-size:16px;line-height:18px";
        close.addEventListener("click", () => this.hide());
        header.append(title, close);

        const status = document.createElement("div");
        status.style.cssText = "padding:6px 8px;border-radius:6px;background:#182235;border:1px solid #2b3a5a;margin-bottom:8px;color:#cfe0ff";
        status.setAttribute("aria-live", "polite");

        const stats = document.createElement("div");
        stats.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:4px 10px;margin-bottom:8px";
        const makeStat = (label) => {
            const cell = document.createElement("div");
            cell.style.cssText = "display:flex;justify-content:space-between;gap:6px;border-bottom:1px solid #1c2740;padding:2px 0";
            const name = document.createElement("span");
            name.textContent = label;
            name.style.cssText = "color:#8fa4c8";
            const value = document.createElement("span");
            value.textContent = "—";
            value.style.cssText = "font-variant-numeric:tabular-nums;text-align:right";
            cell.append(name, value);
            stats.append(cell);
            return value;
        };
        this.generationEl = makeStat("Generation");
        this.individualEl = makeStat("Individual");
        this.populationEl = makeStat("Population");
        this.currentFitnessEl = makeStat("Fitness");
        this.bestEl = makeStat("Best");
        this.averageEl = makeStat("Average");
        this.progressEl = makeStat("Route");
        this.speedEl = makeStat("Speed");
        this.checkpointEl = makeStat("Checkpoint");
        this.aiEl = makeStat("AI");
        this.modelEl = makeStat("Model");

        const progressWrap = document.createElement("div");
        progressWrap.style.cssText = "height:7px;border-radius:4px;background:#1a2335;border:1px solid #2b3a5a;overflow:hidden;margin-bottom:8px";
        const progressBar = document.createElement("div");
        progressBar.style.cssText = "height:100%;width:0%;background:linear-gradient(90deg,#3b82f6,#22d3ee);transition:width .15s linear";
        progressWrap.append(progressBar);
        this.progressBar = progressBar;

        const buttons = document.createElement("div");
        buttons.style.cssText = "display:grid;grid-template-columns:repeat(4,1fr);gap:5px;margin-bottom:8px";
        const makeButton = (label, handler) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = label;
            button.style.cssText = "padding:5px 4px;border:1px solid #3a4a6d;border-radius:5px;background:#1b2740;color:#dbe7ff;cursor:pointer;font-size:11px";
            button.addEventListener("click", () => {
                try {
                    handler();
                } catch (error) {
                    this.setNotice(safeErrorMessage(error), "error");
                }
            });
            buttons.append(button);
            return button;
        };
        this.startBtn = makeButton("Start", () => this.callbacks.onStart?.());
        this.pauseBtn = makeButton("Pause", () => this.callbacks.onPause?.());
        this.resumeBtn = makeButton("Resume", () => this.callbacks.onResume?.());
        this.stopBtn = makeButton("Stop", () => this.callbacks.onStop?.());
        this.resetBtn = makeButton("Reset", () => this.callbacks.onReset?.());
        this.saveBtn = makeButton("Save Best", () => this.callbacks.onSave?.());
        this.loadBtn = makeButton("Load Saved", () => this.callbacks.onLoad?.());
        this.aiBtn = makeButton("AI Off", () => this.callbacks.onToggleAi?.());

        const settingsTitle = document.createElement("div");
        settingsTitle.textContent = "Settings";
        settingsTitle.style.cssText = "font-weight:700;color:#a9bde0;margin:2px 0 6px";

        const settings = document.createElement("div");
        settings.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:6px 8px";
        const numberField = (label, key, min, max, step) => {
            const wrap = document.createElement("label");
            wrap.style.cssText = "display:flex;flex-direction:column;gap:2px;color:#8fa4c8";
            wrap.textContent = label;
            const input = document.createElement("input");
            input.type = "number";
            input.min = String(min);
            input.max = String(max);
            input.step = String(step);
            input.style.cssText = "width:100%;box-sizing:border-box;background:#0e1522;border:1px solid #33425f;border-radius:4px;color:#e8eefc;padding:3px 5px;font-size:12px";
            input.addEventListener("change", () => this.emitSettings());
            wrap.append(input);
            settings.append(wrap);
            this[key] = input;
            return input;
        };
        numberField("Population", "populationInput", 4, 200, 1);
        numberField("Mutation rate", "mutationRateInput", 0, 1, 0.01);
        numberField("Mutation strength", "mutationStrengthInput", 0, 2, 0.01);
        numberField("Elite count", "eliteCountInput", 0, 200, 1);

        const hiddenWrap = document.createElement("label");
        hiddenWrap.style.cssText = "display:flex;flex-direction:column;gap:2px;color:#8fa4c8;grid-column:span 2";
        hiddenWrap.textContent = "Hidden layers (comma separated)";
        const hiddenInput = document.createElement("input");
        hiddenInput.type = "text";
        hiddenInput.placeholder = "16,12";
        hiddenInput.style.cssText = "width:100%;box-sizing:border-box;background:#0e1522;border:1px solid #33425f;border-radius:4px;color:#e8eefc;padding:3px 5px;font-size:12px";
        hiddenInput.addEventListener("change", () => this.emitSettings());
        hiddenWrap.append(hiddenInput);
        settings.append(hiddenWrap);
        this.hiddenInput = hiddenInput;

        const activationWrap = document.createElement("label");
        activationWrap.style.cssText = "display:flex;flex-direction:column;gap:2px;color:#8fa4c8;grid-column:span 2";
        activationWrap.textContent = "Hidden activation";
        const activationInput = document.createElement("select");
        activationInput.style.cssText = "width:100%;box-sizing:border-box;background:#0e1522;border:1px solid #33425f;border-radius:4px;color:#e8eefc;padding:3px 5px;font-size:12px";
        for (const value of ["tanh", "relu"]) {
            const option = document.createElement("option");
            option.value = value;
            option.textContent = value;
            activationInput.append(option);
        }
        activationInput.addEventListener("change", () => this.emitSettings());
        activationWrap.append(activationInput);
        settings.append(activationWrap);
        this.activationInput = activationInput;

        const notice = document.createElement("div");
        notice.style.cssText = "min-height:16px;margin-top:8px;color:#fbbf24;font-size:11px";

        const hint = document.createElement("div");
        hint.textContent = "F8 toggles this panel";
        hint.style.cssText = "margin-top:6px;color:#64789c;font-size:10px";

        const bridge = document.createElement("div");
        bridge.style.cssText = "margin-top:6px;color:#64789c;font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";

        root.append(header, status, stats, progressWrap, buttons, settingsTitle, settings, notice, hint, bridge);
        document.body.append(root);

        this.root = root;
        this.statusEl = status;
        this.noticeEl = notice;
        this.bridgeEl = bridge;
    }

    emitSettings() {
        const raw = {
            populationSize: Number(this.populationInput?.value),
            mutationRate: Number(this.mutationRateInput?.value),
            mutationStrength: Number(this.mutationStrengthInput?.value),
            eliteCount: Number(this.eliteCountInput?.value),
            hidden: this.hiddenInput?.value ?? "",
            activation: this.activationInput?.value ?? "tanh",
        };
        const result = this.callbacks.onSettingsChange?.(raw);
        if (result?.error) this.setNotice(result.error, "error");
        if (result?.settings) this.applySettings(result.settings);
    }

    applySettings(settings) {
        if (!this.root) return;
        const set = (input, value) => {
            if (input && document.activeElement !== input) input.value = String(value);
        };
        set(this.populationInput, settings.populationSize);
        set(this.mutationRateInput, settings.mutationRate);
        set(this.mutationStrengthInput, settings.mutationStrength);
        set(this.eliteCountInput, settings.eliteCount);
        set(this.hiddenInput, Array.isArray(settings.hidden) ? settings.hidden.join(",") : settings.hidden);
        if (this.activationInput && document.activeElement !== this.activationInput) {
            this.activationInput.value = settings.activation;
        }
    }

    setState(state = {}) {
        if (!this.root) return;
        if (state.status != null) {
            this.statusEl.textContent = state.status;
            this.statusEl.style.color = state.statusKind === "error"
                ? "#fca5a5"
                : state.statusKind === "running"
                    ? "#86efac"
                    : state.statusKind === "warning"
                        ? "#fbbf24"
                        : "#cfe0ff";
        }
        const assign = (element, value) => {
            if (element && value != null) element.textContent = value;
        };
        assign(this.generationEl, state.generation);
        assign(this.individualEl, state.individual);
        assign(this.populationEl, state.population);
        assign(this.currentFitnessEl, state.currentFitness);
        assign(this.bestEl, state.best);
        assign(this.averageEl, state.average);
        assign(this.progressEl, state.progress);
        assign(this.speedEl, state.speed);
        assign(this.checkpointEl, state.checkpoint);
        assign(this.aiEl, state.ai);
        assign(this.modelEl, state.model);
        if (state.progressRatio != null) {
            this.progressBar.style.width = `${clamp01(state.progressRatio) * 100}%`;
        }
        if (state.bridge != null) this.bridgeEl.textContent = state.bridge;

        const setDisabled = (button, disabled) => {
            if (button) button.disabled = !!disabled;
        };
        setDisabled(this.startBtn, state.startDisabled);
        setDisabled(this.pauseBtn, state.pauseDisabled);
        setDisabled(this.resumeBtn, state.resumeDisabled);
        setDisabled(this.stopBtn, state.stopDisabled);
        if (this.aiBtn) {
            this.aiBtn.textContent = state.aiEnabled ? "Disable AI" : "Enable AI";
            this.aiBtn.style.background = state.aiEnabled ? "#14532d" : "#1b2740";
            this.aiBtn.style.borderColor = state.aiEnabled ? "#22c55e" : "#3a4a6d";
        }
    }

    setNotice(message, kind = "info") {
        if (!this.noticeEl) return;
        this.noticeEl.textContent = message || "";
        this.noticeEl.style.color = kind === "error" ? "#fca5a5" : kind === "success" ? "#86efac" : "#fbbf24";
        clearTimeout(this.noticeTimer);
        if (message) {
            this.noticeTimer = setTimeout(() => {
                if (this.noticeEl) this.noticeEl.textContent = "";
            }, 6000);
        }
    }

    ensureBuilt() {
        if (!this.root && !this.buildFailed) {
            this.build();
            if (!this.root) this.buildFailed = true;
        }
        return !!this.root;
    }

    show() {
        if (!this.ensureBuilt()) return;
        this.visible = true;
        this.root.style.display = "block";
    }

    hide() {
        if (!this.root) return;
        this.visible = false;
        this.root.style.display = "none";
    }

    toggle() {
        if (!this.ensureBuilt()) return;
        if (this.visible) this.hide();
        else this.show();
    }
}
