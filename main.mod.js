import { PolyMod } from "https://cdn.polymodloader.com/cb/PolyTrackMods/PolyModLoader/0.6.3/PolyTypes.js";

const MOD_ID = "polytrack-neural-driver";
const STORAGE_KEY = "ptnd.champion.v1";
const INPUTS = 8;
const HIDDEN = 12;
const OUTPUTS = 3;
const POPULATION_SIZE = 36;
const ELITE_COUNT = 4;
const MUTATION_RATE = 0.12;
const MUTATION_STRENGTH = 0.28;

// The AI expects normalized telemetry in this order:
// [speed, headingError, lateralOffset, curveNow, curveNear,
//  curveFar, grounded, progress]. Values should normally be in [-1, 1].
function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}
function randomWeight() {
    return (Math.random() * 2 - 1) * 0.7;
}
function makeGenome() {
    return {
        w1: Array.from({ length: INPUTS * HIDDEN }, randomWeight),
        b1: Array.from({ length: HIDDEN }, randomWeight),
        w2: Array.from({ length: HIDDEN * OUTPUTS }, randomWeight),
        b2: Array.from({ length: OUTPUTS }, randomWeight),
        fitness: -Infinity
    };
}
function cloneGenome(g) {
    return {
        w1: [...g.w1], b1: [...g.b1],
        w2: [...g.w2], b2: [...g.b2],
        fitness: g.fitness
    };
}
function forward(genome, input) {
    const hidden = new Array(HIDDEN);
    for (let h = 0; h < HIDDEN; h++) {
        let sum = genome.b1[h];
        for (let i = 0; i < INPUTS; i++) sum += input[i] * genome.w1[i * HIDDEN + h];
        hidden[h] = Math.tanh(sum);
    }

    const output = new Array(OUTPUTS);
    for (let o = 0; o < OUTPUTS; o++) {
        let sum = genome.b2[o];
        for (let h = 0; h < HIDDEN; h++) sum += hidden[h] * genome.w2[h * OUTPUTS + o];
        output[o] = Math.tanh(sum);
    }

    return {
        steer: clamp(output[0], -1, 1),
        throttle: (output[1] + 1) / 2,
        brake: (output[2] + 1) / 2
    };
}
function mutate(genome) {
    const child = cloneGenome(genome);
    for (const key of ["w1", "b1", "w2", "b2"]) {
        for (let i = 0; i < child[key].length; i++) {
            if (Math.random() < MUTATION_RATE) {
                child[key][i] += randomWeight() * MUTATION_STRENGTH;
            }
        }
    }
    child.fitness = -Infinity;
    return child;
}
function crossover(a, b) {
    const child = cloneGenome(a);
    for (const key of ["w1", "b1", "w2", "b2"]) {
        for (let i = 0; i < child[key].length; i++) {
            if (Math.random() < 0.5) child[key][i] = b[key][i];
        }
    }
    child.fitness = -Infinity;
    return child;
}

class EvolutionTrainer {
    constructor() {
        this.population = Array.from({ length: POPULATION_SIZE }, makeGenome);
        this.generation = 1;
        this.index = 0;
        this.bestFitness = -Infinity;
        this.bestGenome = null;
        this.episode = this.newEpisode();
        this.running = false;
        this.lastControls = { steer: 0, throttle: 0, brake: 0 };
        this.loadChampion();
    }

    newEpisode() {
        return { maxProgress: 0, distance: 0, elapsed: 0, crashes: 0, finished: false, frames: 0 };
    }

    get currentGenome() {
        return this.population[this.index];
    }

    controls(state) {
        if (!this.running || !Array.isArray(state) || state.length !== INPUTS) {
            this.lastControls = { steer: 0, throttle: 0, brake: 0 };
            return this.lastControls;
        }
        const safeState = state.map(v => clamp(Number(v) || 0, -1, 1));
        this.lastControls = forward(this.currentGenome, safeState);
        this.episode.frames++;
        return this.lastControls;
    }

    recordFrame(data = {}) {
        const progress = clamp(Number(data.progress) || 0, 0, 1);
        this.episode.maxProgress = Math.max(this.episode.maxProgress, progress);
        this.episode.distance = Math.max(this.episode.distance, Number(data.distance) || 0);
        this.episode.elapsed = Math.max(this.episode.elapsed, Number(data.elapsed) || 0);
        if (data.crashed) this.finishEpisode({ crashed: true });
        else if (data.finished) this.finishEpisode({ finished: true });
    }

    finishEpisode(result = {}) {
        if (!this.running || this.episode.frames === 0) return;

        this.episode.crashes += result.crashed ? 1 : 0;
        this.episode.finished = !!result.finished;

        // Reward progress first. Finishing gets a large bonus; time breaks ties.
        const timePenalty = Math.min(this.episode.elapsed / 100000, 0.15);
        let fitness = this.episode.maxProgress * 1000
            + Math.min(this.episode.distance / 100, 100)
            - timePenalty
            - this.episode.crashes * 80;

        if (this.episode.finished) fitness += 1500;
        this.currentGenome.fitness = fitness;

        if (fitness > this.bestFitness) {
            this.bestFitness = fitness;
            this.bestGenome = cloneGenome(this.currentGenome);
            this.saveChampion();
        }

        this.index++;
        if (this.index >= this.population.length) this.nextGeneration();
        this.episode = this.newEpisode();
        this.onUpdate?.();
    }

    nextGeneration() {
        this.population.sort((a, b) => b.fitness - a.fitness);
        const next = this.population.slice(0, ELITE_COUNT).map(cloneGenome);
        while (next.length < POPULATION_SIZE) {
            const a = this.tournamentSelect();
            const b = this.tournamentSelect();
            next.push(mutate(crossover(a, b)));
        }
        this.population = next;
        this.generation++;
        this.index = 0;
    }

    tournamentSelect() {
        let winner = this.population[Math.floor(Math.random() * this.population.length)];
        for (let i = 0; i < 3; i++) {
            const candidate = this.population[Math.floor(Math.random() * this.population.length)];
            if (candidate.fitness > winner.fitness) winner = candidate;
        }
        return winner;
    }

    saveChampion() {
        if (!this.bestGenome) return;
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
                generation: this.generation,
                bestFitness: this.bestFitness,
                genome: this.bestGenome
            }));
        } catch (error) {
            console.warn("[Neural Driver] Could not save champion:", error);
        }
    }

    loadChampion() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
            if (saved?.genome?.w1?.length === INPUTS * HIDDEN) {
                this.bestFitness = Number(saved.bestFitness) || -Infinity;
                this.bestGenome = saved.genome;
                this.population[0] = cloneGenome(saved.genome);
            }
        } catch (error) {
            console.warn("[Neural Driver] Could not load saved champion:", error);
        }
    }

    reset() {
        this.population = Array.from({ length: POPULATION_SIZE }, makeGenome);
        this.generation = 1;
        this.index = 0;
        this.bestFitness = -Infinity;
        this.bestGenome = null;
        this.episode = this.newEpisode();
        this.saveChampion();
        this.onUpdate?.();
    }
}

class NeuralDriverMod extends PolyMod {
    init = (pml) => {
        this.pml = pml;
        this.trainer = new EvolutionTrainer();
        this.telemetryConnected = false;
        this.panel = null;

        pml.registerBindCategory("Neural Driver");
        pml.registerKeybind(
            "Toggle Neural Driver",
            "ptnd_toggle_panel",
            "keydown",
            "F8",
            undefined,
            (event) => {
                if (event.repeat) return;
                this.togglePanel();
            }
        );
    };

    onGameLoad = () => {
        this.createPanel();
        this.trainer.onUpdate = () => this.refreshPanel();
        console.info("[Neural Driver] Loaded for PolyTrack 0.6.3. Press F8 to open the panel.");
    };

    createPanel = () => {
        if (this.panel || !document.body) return;

        const panel = document.createElement("section");
        panel.id = "ptnd-panel";
        panel.style.cssText = [
            "position:fixed", "z-index:2147483647", "top:16px", "right:16px",
            "width:300px", "padding:14px", "color:#eaf2ff",
            "background:rgba(12,20,36,.96)", "border:1px solid #42658e",
            "border-radius:10px", "font:13px/1.45 system-ui,sans-serif",
            "box-shadow:0 8px 32px #0008", "display:none"
        ].join(";");

        panel.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
              <strong style="font-size:15px">🏎️ Neural Driver</strong>
              <button data-action="close" style="background:#263b59;color:white;border:0;border-radius:5px;padding:4px 8px;cursor:pointer">×</button>
            </div>
            <div id="ptnd-status" style="color:#ffcf70;margin-bottom:9px">Waiting for game telemetry hook</div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-bottom:10px">
              <div style="background:#1a2940;padding:8px;border-radius:6px">Generation<br><b id="ptnd-generation">1</b></div>
              <div style="background:#1a2940;padding:8px;border-radius:6px">Driver<br><b id="ptnd-driver">1 / ${POPULATION_SIZE}</b></div>
              <div style="background:#1a2940;padding:8px;border-radius:6px">Best fitness<br><b id="ptnd-best">—</b></div>
              <div style="background:#1a2940;padding:8px;border-radius:6px">Progress<br><b id="ptnd-progress">0%</b></div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:9px">
              <button data-action="start">Start training</button>
              <button data-action="pause">Pause</button>
              <button data-action="reset">Reset AI</button>
            </div>
            <div style="font-size:11px;color:#a9bdd7">
              The evolutionary trainer is ready, but it cannot drive until the 0.6.3 vehicle/simulation telemetry adapter is connected. No fake lap results are generated.
            </div>
            <div style="margin-top:10px;border-top:1px solid #30445f;padding-top:8px;font-size:11px;color:#8ea6c5">
              Inputs: speed · heading · offset · upcoming track curvature · grounded · progress
            </div>
        `;

        for (const button of panel.querySelectorAll("button")) {
            button.style.cssText = "background:#315b88;color:white;border:0;border-radius:5px;padding:6px 9px;cursor:pointer";
        }

        panel.addEventListener("click", (event) => {
            const action = event.target?.dataset?.action;
            if (!action) return;
            if (action === "close") panel.style.display = "none";
            if (action === "start") this.startTraining();
            if (action === "pause") this.pauseTraining();
            if (action === "reset") this.resetTraining();
        });

        document.body.appendChild(panel);
        this.panel = panel;
        this.refreshPanel();
    };

    togglePanel = () => {
        if (!this.panel) this.createPanel();
        if (this.panel) this.panel.style.display = this.panel.style.display === "none" ? "block" : "none";
    };

    startTraining = () => {
        this.trainer.running = true;
        this.refreshPanel();
    };

    pauseTraining = () => {
        this.trainer.running = false;
        this.releaseControls();
        this.refreshPanel();
    };

    resetTraining = () => {
        this.pauseTraining();
        this.trainer.reset();
    };

    refreshPanel = () => {
        if (!this.panel) return;
        const set = (id, value) => {
            const element = this.panel.querySelector(`#${id}`);
            if (element) element.textContent = value;
        };
        set("ptnd-status", this.telemetryConnected
            ? (this.trainer.running ? "Training · telemetry connected" : "Telemetry connected · paused")
            : "Waiting for game telemetry hook");
        set("ptnd-generation", String(this.trainer.generation));
        set("ptnd-driver", `${this.trainer.index + 1} / ${POPULATION_SIZE}`);
        set("ptnd-best", Number.isFinite(this.trainer.bestFitness) ? this.trainer.bestFitness.toFixed(1) : "—");
        set("ptnd-progress", `${(this.trainer.episode.maxProgress * 100).toFixed(1)}%`);
    };

    releaseControls = () => {
        // The game-control adapter will implement key release once verified against 0.6.3.
    };

    // Public bridge for the version-specific simulation adapter.
    // Call reportFrame({ state, progress, distance, elapsed, crashed, finished })
    // once per simulation frame. State must contain exactly eight normalized values.
    reportFrame = (data) => {
        if (!data || !Array.isArray(data.state) || data.state.length !== INPUTS) return null;
        this.telemetryConnected = true;
        const controls = this.trainer.controls(data.state);
        this.trainer.recordFrame(data);
        this.refreshPanel();
        return controls;
    };

    // Allows a verified game adapter to explicitly finish an attempt, e.g. on reset.
    finishAttempt = (result = {}) => {
        this.trainer.finishEpisode(result);
        this.refreshPanel();
    };
}

export let polyMod = new NeuralDriverMod();

// Other mods / a future verified physics adapter can retrieve this mod via
// ActivePolyModLoader.getMod("polytrack-neural-driver") and call reportFrame().
