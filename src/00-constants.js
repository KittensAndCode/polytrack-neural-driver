const MOD_ID = "polytrack-neural-driver";
const MOD_NAME = "PolyTrack Neural Driver";
const MOD_VERSION = "1.1.1";
const GAME_VERSION = "0.6.3";

const STORAGE_SETTINGS = "ptnd.settings.v2";
const STORAGE_CHAMPION = "ptnd.champion.v2";

// Input layout is intentionally versioned. Bump the storage schema if the
// observation vector changes so an old champion cannot silently drive with a
// mismatched network.
const OBSERVATION_VERSION = 1;
const INPUT_COUNT = 26;
const OUTPUT_COUNT = 4;

const PART_SIZE = 5; // verified in both 0.6.3 bundles (TrackPartManager.partSize)
const WORKER_INJECT_TOKEN = "const r = i.data;";
const DEFAULT_CONFIG = Object.freeze({
    populationSize: 16,
    mutationRate: 0.12,
    mutationStrength: 0.22,
    eliteCount: 2,
    hidden: [16, 12],
    activation: "tanh",
});

// Private message types used only between this mod's main thread and its
// dedicated training simulation worker. They are deliberately outside the
// game's 0..10 enum.
const MSG = Object.freeze({
    CONFIGURE: 9101,
    TRACK_INFO: 9102,
    EVALUATE: 9111,
    RESULT: 9112,
    ERROR: 9113,
    PROGRESS: 9114,
    CANCEL: 9121,
    PING: 9131,
    PONG: 9132,
});

const GAME_MSG = Object.freeze({
    INIT: 0,
    CREATE_CAR: 3,
    DELETE_CAR: 4,
    START_CAR: 5,
    CONTROL_CAR: 6,
    UPDATE_RESULT: 10,
});
