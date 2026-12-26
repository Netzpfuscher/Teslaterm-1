import * as fs from "fs";
import {UD3ConnectionType} from "../common/constants";
import {
    ConnectionTarget,
    describeTarget,
    Favourite,
    fixTarget,
    fromUD3Options,
    makeDefaultTarget,
    makeId,
} from "../common/ConnectionConfig";
import {ChannelID} from "../common/IPCConstantsToRenderer";
import {VolumeChannel, VolumeKey, VolumeUpdate} from "../common/MixerTypes";
import {AdvancedOptions, PhysicalMixerType} from "../common/Options";
import {
    SerialConnectionOptions,
    UD3ConnectionOptions,
    UDPConnectionOptions,
} from "../common/SingleConnectionOptions";
import {CachedCoil, CoilMixerState, CoilSettings, FullUIConfig, SavedMixerState, SyncedUIConfig} from "../common/UIConfig";
import {UpdateMemory} from "../common/UpdateTypes";
import {getOptionalUD3Connection} from "./connection/connection";
import {getDefaultSerialPortForConfig} from "./connection/types/SerialCommon";
import {ipcs} from "./ipc/IPCProvider";


let uiConfig: FullUIConfig | undefined;
const FILENAME = 'tt-ui-config.json';

function makeDefaultAdvancedOptions(): AdvancedOptions {
    return {
        enableMIDIInput: false,
        midiOptions: {bonjourName: "Teslaterm", localName: "Teslaterm", port: 12001, runMidiServer: false},
        mixerOptions: {type: PhysicalMixerType.none, ip: 'localhost', port: 5004},
        netSidOptions: {enabled: false, port: 6581},
    };
}

/** Format used by older versions: a named single connection incl. its own advanced options */
interface LegacyConnectionPreset {
    name: string;
    options: UD3ConnectionOptions;
}

interface LegacyFullConnectionOptions {
    type?: UD3ConnectionType;
    serialOptions?: Partial<SerialConnectionOptions>;
    udpOptions?: Partial<UDPConnectionOptions>;
}

/** Converts the pre-favourites connection settings (presets, last connection) to the current format, in place. */
function migrateLegacyConnectionConfig(object: any) {
    const serialPort = getDefaultSerialPortForConfig();
    if (object.favourites === undefined && Array.isArray(object.connectionPresets)) {
        object.favourites = (object.connectionPresets as LegacyConnectionPreset[])
            .filter((preset) => preset?.options)
            .map((preset): Favourite => ({
                id: makeId(),
                name: preset.name,
                target: fixTarget(fromUD3Options(preset.options), serialPort),
            }));
    }
    if (object.connectionList === undefined && object.lastConnectOptions) {
        const last: LegacyFullConnectionOptions = object.lastConnectOptions;
        // Older versions defaulted to these placeholders
        const udpOptions = {...last.udpOptions};
        if (udpOptions.remoteDesc === 'None') {
            udpOptions.remoteDesc = '';
        }
        object.connectionList = [fixTarget({...last, udpOptions} as Partial<ConnectionTarget>, serialPort)];
    }
    delete object.connectionPresets;
    delete object.lastConnectOptions;
}

function fixAdvancedOptions(config: Partial<AdvancedOptions>): AdvancedOptions {
    const defaultConfig = makeDefaultAdvancedOptions();
    const fixed: AdvancedOptions = {...defaultConfig, ...config};
    fixed.mixerOptions = {...defaultConfig.mixerOptions, ...fixed.mixerOptions};
    fixed.midiOptions = {...defaultConfig.midiOptions, ...fixed.midiOptions};
    fixed.netSidOptions = {...defaultConfig.netSidOptions, ...fixed.netSidOptions};
    return fixed;
}

function fixSyncedConfig(object: Partial<SyncedUIConfig>) {
    migrateLegacyConnectionConfig(object);
    object.advancedOptions = fixAdvancedOptions(object.advancedOptions);
    const serialPort = getDefaultSerialPortForConfig();
    object.favourites = (object.favourites || []).map((fav) => ({
        id: fav.id || makeId(),
        name: fav.name || describeTarget(fixTarget(fav.target, serialPort)),
        target: fixTarget(fav.target, serialPort),
    }));
    object.setups = (object.setups || []).map((setup) => ({
        advanced: fixAdvancedOptions(setup.advanced),
        id: setup.id || makeId(),
        name: setup.name || 'Setup',
        targets: (setup.targets || []).map((target) => fixTarget(target, serialPort)),
    }));
    object.connectionList = (object.connectionList || []).map((target) => fixTarget(target, serialPort));
    if (object.connectionList.length === 0) {
        object.connectionList = [makeDefaultTarget(serialPort)];
    }
    if (object.darkMode === undefined) {
        object.darkMode = false;
    }
    if (object.mainView !== 'standard' && object.mainView !== 'advanced') {
        object.mainView = 'standard';
    }
    if (object.centralTelemetry === undefined) {
        object.centralTelemetry = [];
    }
    if (object.midiPrograms === undefined) {
        // Matches VMS.example.mcf
        object.midiPrograms = [
            "default", "Synthkeyboard", "SynthTrump", "piano", "Trumpo", "Seashore", "Synth Drum", "reverse cymbal",
            "Bells", "wannabe Guitar", "Drum Map", "SortOf Organ", "80s Synth",
        ];
    }
    if (object.showmodeOptions === undefined) {
        object.showmodeOptions = {
            precount: {
                delayMs: 500,
                enabled: false,
                numBeats: 3,
                ontimePercent: 50,
                useMIDIQuarters: true,
                volumePercent: 20,
            },
            saveMixerToMIDI: false,
            skipInitialSilence: false,
        };
    }
    if (object.qcwOptions === undefined) {
        object.qcwOptions = {
            simpleRamp: {
                commonOptions: {
                    initialTime: true,
                    pulseWidth: true,
                    slope: true,
                },
            },
        };
    }
    return object as SyncedUIConfig;
}

function getFileData() {
    let object: Partial<FullUIConfig> = (() => {
        try {
            const json = fs.readFileSync(FILENAME, {encoding: 'utf-8'});
            return JSON.parse(json);
        } catch (x) {
            console.warn("Failed to read UI config:", x);
            return {};
        }
    })();
    if (object.syncedConfig === undefined) {
        object = {syncedConfig: fixSyncedConfig(object as Partial<SyncedUIConfig>)};
    } else {
        object.syncedConfig = fixSyncedConfig(object.syncedConfig);
    }
    if (object.mixerStateBySong === undefined) {
        object.mixerStateBySong = {};
    }
    return object as FullUIConfig;
}

let configDirty: boolean = false;
// What the file holds: loading a song marks the settings as changed even if they are the same, and rewriting an
// unchanged file every song keeps file sync tools (cloud folders) busy
let lastWritten: string | undefined;

export function saveUIConfigNow() {
    if (configDirty) {
        const content = JSON.stringify(getUIConfig(), undefined, 2);
        if (content !== lastWritten) {
            lastWritten = content;
            fs.writeFile(FILENAME, content, () => {});
        }
        configDirty = false;
        // The song's settings only go into the MIDI file after asking (midi/MidiSettingsPrompt.ts)
    }
}

export function getUIConfig() {
    if (!uiConfig) {
        uiConfig = getFileData();
        setInterval(saveUIConfigNow, 5000);
    }
    return uiConfig;
}

export function getCoilSettings(name: string): CoilSettings {
    return getUIConfig().coilSettings?.[name] || {};
}

export function setCoilSettings(name: string, patch: Partial<CoilSettings>) {
    const config = getUIConfig();
    config.coilSettings = {...(config.coilSettings || {}), [name]: {...getCoilSettings(name), ...patch}};
    configDirty = true;
}

export function getCoilCache(name: string): CachedCoil | undefined {
    return getUIConfig().coilCache?.[name];
}

export function setCoilCache(name: string, entry: CachedCoil) {
    const config = getUIConfig();
    config.coilCache = {...(config.coilCache || {}), [name]: entry};
    configDirty = true;
}

export function getLastSimProgram(): string {
    return getUIConfig().lastSimProgram || '';
}

export function setLastSimProgram(program: string) {
    const config = getUIConfig();
    if (program && config.lastSimProgram !== program) {
        config.lastSimProgram = program;
        configDirty = true;
    }
}

export function getSimSourceFolder(): string {
    return getUIConfig().simSourceFolder || '';
}

export function setSimSourceFolder(folder: string) {
    const config = getUIConfig();
    if (config.simSourceFolder !== folder) {
        config.simSourceFolder = folder;
        configDirty = true;
    }
}

/** What the update checks remember (main/updates/UpdateCheck.ts) */
export function getUpdateMemory(): UpdateMemory {
    return getUIConfig().updates || {};
}

export function setUpdateMemory(patch: Partial<UpdateMemory>) {
    const config = getUIConfig();
    config.updates = {...(config.updates || {}), ...patch};
    configDirty = true;
}

export function getVMSSentHash(coilName: string): string | undefined {
    return getUIConfig().vmsSentHash?.[coilName];
}

export function setVMSSentHash(coilName: string, hash: string) {
    const config = getUIConfig();
    config.vmsSentHash = {...(config.vmsSentHash || {}), [coilName]: hash};
    configDirty = true;
}

/**
 * A coil was renamed (ud_name) while connected: what Teslaterm keeps by its name moves to the new name (its own
 * settings, the cache for simulating it, the VMS presets it holds, its mixer settings in every song). Data that
 * already exists under the new name (another coil that has it) stays.
 */
export function renameCoilData(oldName: string, newName: string) {
    const config = getUIConfig();
    const move = <T>(byName: {[name: string]: T} | undefined) => {
        if (byName && oldName in byName && !(newName in byName)) {
            byName[newName] = byName[oldName];
            delete byName[oldName];
        }
    };
    move(config.coilSettings);
    move(config.coilCache);
    move(config.vmsSentHash);
    for (const song of Object.values(config.mixerStateBySong || {})) {
        move(song.coilSettings);
    }
    configDirty = true;
}

export function setUIConfig(newConfig: Partial<SyncedUIConfig>) {
    uiConfig.syncedConfig = {...uiConfig.syncedConfig, ...newConfig};
    configDirty = true;
    ipcs.misc.syncUIConfig();
}

export function getDefaultVolumes(mediaFile: string): SavedMixerState {
    const emptyVolumes: SavedMixerState = {
        channelPrograms: [],
        coilSettings: {},
        masterSettings: {
            channelSettings: [],
            masterSetting: {},
            sidSpecialSettings: {},
        },
    };
    return getUIConfig().mixerStateBySong[mediaFile] || emptyVolumes;
}

function updateVolume(
    channel: VolumeChannel | undefined, oldSettings: Partial<CoilMixerState> | undefined, update: VolumeUpdate,
): CoilMixerState {
    if (!oldSettings) {
        oldSettings = {};
    }
    if (channel === undefined) {
        return {
            channelSettings: oldSettings.channelSettings || [],
            masterSetting: {...oldSettings.masterSetting, ...update},
            sidSpecialSettings: oldSettings.sidSpecialSettings,
        };
    } else if (channel === 'sidSpecial') {
        return {
            channelSettings: oldSettings.channelSettings || [],
            masterSetting: {...oldSettings.masterSetting},
            sidSpecialSettings: {...oldSettings.sidSpecialSettings, ...update},
        };
    } else {
        const newChannels = [...(oldSettings.channelSettings || [])];
        const oldSetting = newChannels[channel] || {};
        newChannels[channel] = {...oldSetting, ...update};
        return {
            channelSettings: newChannels,
            masterSetting: oldSettings.masterSetting || {},
            sidSpecialSettings: oldSettings.sidSpecialSettings,
        };
    }
}

// Counts changes of song settings made through the mixer, cue / stop points, pan and programs (midi_file.ts: no
// change counted = nothing to save, whatever else settled after loading)
let songSettingsEdits = 0;

export function getSongSettingsEdits() {
    return songSettingsEdits;
}

export function updateDefaultVolumes(mediaFile: string, key: VolumeKey, update: VolumeUpdate) {
    if (!mediaFile) {
        return;
    }
    ++songSettingsEdits;
    const newDefaults: SavedMixerState = {...getDefaultVolumes(mediaFile)};
    if (key.coil === undefined) {
        newDefaults.masterSettings = updateVolume(key.channel, newDefaults.masterSettings, update);
    } else {
        const coilName = getOptionalUD3Connection(key.coil)?.getUDName();
        if (coilName) {
            newDefaults.coilSettings[coilName] = updateVolume(key.channel, newDefaults.coilSettings[coilName], update);
        }
    }
    overwriteStoredMixerState(mediaFile, newDefaults);
}

export function overwriteStoredMixerState(mediaFile: string, data: SavedMixerState) {
    uiConfig.mixerStateBySong[mediaFile] = data;
    configDirty = true;
}

export function updateDefaultPan(mediaFile: string, channel: ChannelID, pan: number) {
    if (!mediaFile) {
        return;
    }
    ++songSettingsEdits;
    const newDefaults: SavedMixerState = {...getDefaultVolumes(mediaFile)};
    newDefaults.channelPans = [...(newDefaults.channelPans || [])];
    newDefaults.channelPans[channel] = pan;
    uiConfig.mixerStateBySong[mediaFile] = newDefaults;
    configDirty = true;
}

/** A channel's glide time at the start of the song (CC 5 value), set in the track's menu or on the X-Touch */
export function updateDefaultGlide(mediaFile: string, channel: ChannelID, glide: number) {
    if (!mediaFile || typeof channel !== 'number') {
        return;
    }
    ++songSettingsEdits;
    const newDefaults: SavedMixerState = {...getDefaultVolumes(mediaFile)};
    newDefaults.channelGlides = [...(newDefaults.channelGlides || [])];
    newDefaults.channelGlides[channel] = glide;
    uiConfig.mixerStateBySong[mediaFile] = newDefaults;
    configDirty = true;
}

/** A channel's fixed pan (set with the knob) is removed from the song settings: the file's pans play again */
export function clearDefaultPan(mediaFile: string, channel: ChannelID) {
    const pans = mediaFile ? getDefaultVolumes(mediaFile).channelPans : undefined;
    if (!pans || typeof pans[channel as number] !== 'number') {
        return;
    }
    ++songSettingsEdits;
    const newDefaults: SavedMixerState = {...getDefaultVolumes(mediaFile)};
    newDefaults.channelPans = [...pans];
    delete newDefaults.channelPans[channel as number];
    uiConfig.mixerStateBySong[mediaFile] = newDefaults;
    configDirty = true;
}

/** Sustain pedal (CC 64) of a MIDI channel ignored or not */
export function setSongSustainOff(mediaFile: string, channel: number, off: boolean) {
    if (!mediaFile) {
        return;
    }
    ++songSettingsEdits;
    const newDefaults: SavedMixerState = {...getDefaultVolumes(mediaFile)};
    const channels = new Set(newDefaults.sustainOff || []);
    if (off) {
        channels.add(channel);
    } else {
        channels.delete(channel);
    }
    newDefaults.sustainOff = [...channels].sort((a, b) => a - b);
    if (newDefaults.sustainOff.length === 0) {
        delete newDefaults.sustainOff;
    }
    uiConfig.mixerStateBySong[mediaFile] = newDefaults;
    configDirty = true;
}

/** Stop point of a song (undefined: none) */
export function setSongStop(mediaFile: string, stopMs: number | undefined) {
    if (!mediaFile) {
        return;
    }
    ++songSettingsEdits;
    const newDefaults: SavedMixerState = {...getDefaultVolumes(mediaFile)};
    if (stopMs === undefined) {
        delete newDefaults.stopMs;
    } else {
        newDefaults.stopMs = Math.max(0, Math.round(stopMs));
    }
    uiConfig.mixerStateBySong[mediaFile] = newDefaults;
    configDirty = true;
}

/** Cue point of a song (undefined: none) */
export function setSongCue(mediaFile: string, cueMs: number | undefined) {
    if (!mediaFile) {
        return;
    }
    ++songSettingsEdits;
    const newDefaults: SavedMixerState = {...getDefaultVolumes(mediaFile)};
    if (cueMs === undefined) {
        delete newDefaults.cueMs;
    } else {
        newDefaults.cueMs = Math.max(0, Math.round(cueMs));
    }
    uiConfig.mixerStateBySong[mediaFile] = newDefaults;
    configDirty = true;
}

/** No sound preset for a channel any more (Live mode: the input's own program changes apply) */
export function clearDefaultProgram(mediaFile: string, channel: ChannelID) {
    if (!mediaFile) {
        return;
    }
    ++songSettingsEdits;
    const newDefaults: SavedMixerState = {...getDefaultVolumes(mediaFile)};
    newDefaults.channelPrograms = [...newDefaults.channelPrograms];
    delete newDefaults.channelPrograms[channel];
    uiConfig.mixerStateBySong[mediaFile] = newDefaults;
    configDirty = true;
}

export function updateDefaultProgram(mediaFile: string, channel: ChannelID, programID: number) {
    if (!mediaFile) {
        return;
    }
    ++songSettingsEdits;
    const programName = getUIConfig().syncedConfig.midiPrograms[programID];
    if (programName !== undefined) {
        const newDefaults: SavedMixerState = {...getDefaultVolumes(mediaFile)};
        newDefaults.channelPrograms = [...newDefaults.channelPrograms];
        newDefaults.channelPrograms[channel] = programName;
        uiConfig.mixerStateBySong[mediaFile] = newDefaults;
        configDirty = true;
    }
}
