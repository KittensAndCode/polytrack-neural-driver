class NeuralDriverMod extends PolyMod {
    constructor() {
        super();
        this.modID = MOD_ID;
        this.modName = MOD_NAME;
        this.modVersion = MOD_VERSION;
        this.modAuthor = "Soren";
        this.app = null;
        this.mixinRegistered = false;
    }

    preInit = (pml) => {
        this.pml = pml;
        if (!this.app) {
            this.app = new NeuralDriverApp(pml);
            // Install the worker hook before PolyTrack creates its simulation
            // worker. main.bundle.js calls ActivePolyModLoader.preInitMods()
            // before globalFunc() starts the game.
            this.app.installBridge();
        }
        if (!this.mixinRegistered) {
            pml.registerSimWorkerMixin({
                type: MixinType.INSERT,
                token: WORKER_INJECT_TOKEN,
                func: WORKER_CASE,
            });
            this.mixinRegistered = true;
            console.info(`[${MOD_NAME}] Registered simulation-worker training mixin`);
        }
    };

    init = (pml) => {
        this.pml = pml;
        this.app?.initDashboard();
        pml.registerBindCategory("Neural Driver");
        pml.registerKeybind(
            "Toggle Neural Driver panel",
            "ptnd_toggle_panel",
            "keydown",
            "F8",
            null,
            (event) => {
                if (event?.repeat) return;
                this.app?.toggleDashboard();
            },
        );
    };

    onGameLoad = () => {
        this.app?.onGameLoad();
        console.info(`[${MOD_NAME}] ${MOD_VERSION} loaded for PolyTrack ${GAME_VERSION}. Press F8 for the panel.`);
    };
}
