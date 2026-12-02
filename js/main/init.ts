import {TTConfig} from "../common/TTConfig";
import {getMixer} from "./connection/connection";
import * as connection from "./connection/connection";
import {ipcs} from "./ipc/IPCProvider";
import * as IPC from "./ipc/IPCProvider";
import {media_state} from "./media/media_player";
import {initLevelMeters} from "./media/mixer/LevelMeters";
import {initErrorLog} from "./ErrorLog";
import * as sid from "./sid/sid";
import {loadConfig} from "./TTConfigLoader";

export let config: TTConfig;

export function init() {
    config = loadConfig("config.ini");
    IPC.init();
    initErrorLog();
    initLevelMeters();
    setInterval(tick200, 200);
    setInterval(tick100, 100);
    setInterval(tick20, 20);
    // ~30 Hz: dragging the TR frequency / ontime in 100 ms steps was audibly steppy
    setInterval(() => ipcs.tickSliders(), 33);
    setInterval(tick10, 10);
}

function tick200() {
    connection.updateSlow();
}

function tick100() {
    ipcs.tick100();
    getMixer()?.tick100();
}

function tick20() {
    sid.update();
    media_state.checkStopPoint();
}

function tick10() {
    connection.updateFast();
}
