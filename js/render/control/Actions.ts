import {CoilID} from "../../common/constants";
import {getToMainIPCPerCoil, IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {EndOfSongMode, VolumeKey, VolumeUpdate} from "../../common/MixerTypes";
import {processIPC} from "../ipc/IPCProvider";
import {getScopeStore} from "./scope/ScopeStore";

/** Everything the main screen sends to the main process */
export const actions = {
    allBackToCoils: () => processIPC.send(IPC_CONSTANTS_TO_MAIN.preview.allBackToCoils, undefined),
    arm: (coil: CoilID) => processIPC.send(getToMainIPCPerCoil(coil).commands.setBusState, true),
    disarm: (coil: CoilID) => processIPC.send(getToMainIPCPerCoil(coil).commands.setBusState, false),
    disconnect: (coil: CoilID) => processIPC.send(getToMainIPCPerCoil(coil).menu.disconnect, undefined),
    emergencyStop: () => processIPC.send(IPC_CONSTANTS_TO_MAIN.commands.emergencyStop, undefined),
    exportFlightRecording: (coil: CoilID) => processIPC.send(
        getToMainIPCPerCoil(coil).dumpFlightRecorder, {coil, scope: getScopeStore(coil).snapshot()},
    ),
    loadSong: (index: number) => processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.loadIndex, index),
    stepSong: (step: number) => processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.step, step),
    loadNextSong: () => processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.loadNext, undefined),
    skipSong: (forward: boolean) => processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.skip, forward),
    clearPlaylist: () => processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.clear, undefined),
    moveSong: (from: number, to: number) => processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.move, [from, to]),
    reconnect: (coil: CoilID) => processIPC.send(getToMainIPCPerCoil(coil).menu.reconnect, undefined),
    removeSong: (index: number) => processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.remove, index),
    // For the setup assistant; the Settings tab asks through its store (settings/SettingsStore.ts)
    requestSettings: (coil: CoilID) => processIPC.send(getToMainIPCPerCoil(coil).menu.requestUDConfig, undefined),
    saveEEPROM: (coil: CoilID) => processIPC.send(getToMainIPCPerCoil(coil).commands.saveEEPROM, undefined),
    setBPS: (bps: number) => processIPC.send(IPC_CONSTANTS_TO_MAIN.sliders.setBPS, bps),
    // Offline coil simulated from its cached settings (false: back to the real coil)
    setSimulated: (coil: CoilID, on: boolean) => processIPC.send(IPC_CONSTANTS_TO_MAIN.preview.setSimulated, [coil, on]),
    // The coil plays on the PC instead of firing
    setCoilPreview: (coil: CoilID, on: boolean) => processIPC.send(IPC_CONSTANTS_TO_MAIN.preview.setCoil, [coil, on]),
    // The track plays on the PC (through the simulated coils it is routed to)
    setListen: (channel: number, on: boolean) =>
        processIPC.send(IPC_CONSTANTS_TO_MAIN.preview.setListen, [channel, on]),
    setBurstOfftime: (ms: number) => processIPC.send(IPC_CONSTANTS_TO_MAIN.sliders.setBurstOfftime, ms),
    setBurstOntime: (ms: number) => processIPC.send(IPC_CONSTANTS_TO_MAIN.sliders.setBurstOntime, ms),
    setCoilOntime: (coil: CoilID, us: number) =>
        processIPC.send(getToMainIPCPerCoil(coil).sliders.setOntimeAbsolute, us),
    // Music mode: coil duty fader as a fraction (0..1) of the coil's max duty
    setCoilDuty: (coil: CoilID, fraction: number) =>
        processIPC.send(getToMainIPCPerCoil(coil).sliders.setDutyFraction, fraction),
    // Music mode: master duty, 0..1 (scales every coil's duty)
    setMasterDuty: (fraction: number) => processIPC.send(IPC_CONSTANTS_TO_MAIN.sliders.setMasterDuty, fraction),
    setPlayMode: (mode: 'music' | 'tr') => processIPC.send(IPC_CONSTANTS_TO_MAIN.sliders.setPlayMode, mode),
    setLiveMode: (on: boolean) => processIPC.send(IPC_CONSTANTS_TO_MAIN.setLiveMode, on),
    setForcedProgram: (program: number | undefined) =>
        processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.setForcedProgram, program),
    setVolumeTemporary: (key: VolumeKey, update: VolumeUpdate) =>
        processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.setVolumeTemporary, [key, update]),
    setEndMode: (mode: EndOfSongMode) => processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.setEndMode, mode),
    setKill: (coil: CoilID, set: boolean) => processIPC.send(getToMainIPCPerCoil(coil).commands.setKillState, set),
    setLoop: (loop: boolean) => processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.setLoop, loop),
    setShuffle: (shuffle: boolean) => processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.setShuffle, shuffle),
    setMasterOntime: (us: number) => processIPC.send(IPC_CONSTANTS_TO_MAIN.sliders.setMasterOntime, us),
    setProgram: (channel: number, program: number) =>
        processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.setProgram, [channel, program]),
    setSidSubtune: (subtune: number) => processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.setSidSubtune, subtune),
    saveShow: () => processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.saveShow, undefined),
    // Track pan as MIDI CC 10 value, 0..127 (64 = centre)
    setPan: (channel: number, pan: number) => processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.setPan, [channel, pan]),
    // Track glide time at the start of the song as MIDI CC 5 value, 0..127 (0 = off)
    setGlide: (channel: number, cc: number) =>
        processIPC.send(IPC_CONSTANTS_TO_MAIN.playback.setGlide, [channel, cc]),
    setTR: (coil: CoilID, on: boolean) => processIPC.send(getToMainIPCPerCoil(coil).commands.setTRState, on),
    setVolume: (key: VolumeKey, update: VolumeUpdate) =>
        processIPC.send(IPC_CONSTANTS_TO_MAIN.centralTab.setVolume, [key, update]),
    startMedia: () => processIPC.send(IPC_CONSTANTS_TO_MAIN.menu.startMedia, undefined),
    stopMedia: () => processIPC.send(IPC_CONSTANTS_TO_MAIN.menu.stopMedia, undefined),
    // Keeps the position; Play continues from there (MIDI)
    pauseMedia: () => processIPC.send(IPC_CONSTANTS_TO_MAIN.menu.pauseMedia, undefined),
    seekMedia: (ms: number) => processIPC.send(IPC_CONSTANTS_TO_MAIN.menu.seekMedia, ms),
    setCue: (ms: number | undefined) => processIPC.send(IPC_CONSTANTS_TO_MAIN.menu.setCue, ms),
    setStopPoint: (ms: number | undefined) => processIPC.send(IPC_CONSTANTS_TO_MAIN.menu.setStopPoint, ms),
};
