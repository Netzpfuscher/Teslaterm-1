import {CoilID} from "../../../common/constants";
import {DroppedFile} from "../../../common/IPCConstantsToMain";
import {ChannelID, FaderID} from "../../../common/IPCConstantsToRenderer";
import {MediaFileType, PlayerActivity} from "../../../common/MediaTypes";
import {
    EndOfSongMode, MixerLayer, MixerSnapshot, TrackInfo, VolumeChannel, VolumeKey, VolumeUpdate,
} from "../../../common/MixerTypes";
import {PhysicalMixerConfig} from "../../../common/Options";
import {forEachCoil, getCoilCommands} from "../../connection/connection";
import {ipcs} from "../../ipc/IPCProvider";
import {
    getForcedProgram, sendGlide, sendPan, sendProgramChange, sendVolume, setForcedProgram,
} from "../../midi/MidiComms";
import {PAN_CENTRE} from "../../midi/MidiMessages";
import {notifyPreviewSongChanged, notifyPreviewVolumesChanged} from "../../preview/PreviewState";
import {getActiveSIDConnection, SidCommand} from "../../sid/ISidConnection";
import {
    clearDefaultPan, clearDefaultProgram, getUIConfig, updateDefaultGlide, updateDefaultPan, updateDefaultProgram,
    updateDefaultVolumes,
} from "../../UIConfigHandler";
import {clearPanRecording, recordPan} from "../../midi/PanRecorder";
import {fileGlideChangeAt, fileProgramChangeAt} from "../../midi/midi_file";
import {isSID, media_state, setSongFinishedHandler} from "../media_player";
import {NUM_SPECIFIC_FADERS, VolumeMap} from "../VolumeMap";
import {makeMixer, PhysicalMixer} from "./PhysicalMixer";
import {SendThrottle} from "../../SendThrottle";
import {Playlist} from "./Playlist";
import {buildShowBundle, LoadedShow} from "./ShowBundle";

export const UD3_MAX_VOLUME = (1 << 15) - 1;
// A volume send that got no answer in this time (connection lost) no longer holds back its fader's next value
const VOLUME_SEND_TIMEOUT_MS = 1000;

export class MixerState {
    private programByVoice: Map<ChannelID, number> = new Map<ChannelID, number>();
    // Pan per channel (CC 10 value): the file's first pan, or the user's (userPans) which then replaces the file's
    private readonly panByVoice = new Map<ChannelID, number>();
    private readonly userPans = new Set<ChannelID>();
    // The file's first pan per channel (what plays when the user's pan is released)
    private readonly filePans = new Map<ChannelID, number>();
    // Glide time per channel (CC 5 value) set for the track (saved with the song); replaces the file's CC 5 at the start
    private readonly glideByVoice = new Map<ChannelID, number>();
    // The file's glide time at the start (CC 5 at tick 0) per channel: what the glide fader shows without a setting
    private readonly fileGlides = new Map<ChannelID, number>();
    private nameByVoice: Map<ChannelID, string> = new Map<ChannelID, string>();
    private readonly volumes: VolumeMap = new VolumeMap();
    // See songSettingsApplied
    private songLoads = 0;
    private currentLayer: MixerLayer = 'coilMaster';
    private readonly changedVolumes = new Map<VolumeChannel, Set<CoilID>>();
    // Volumes marked since the last tick (changedVolumes also holds the ones waiting for an earlier send)
    private volumesChanged = false;
    // Volume sends not yet confirmed by the coil, per coil and channel: when they started
    private readonly sendingVolumes = new Map<string, number>();
    private readonly playlist = new Playlist();
    private readonly physicalMixer: PhysicalMixer;
    private readonly panThrottle = new SendThrottle<ChannelID>();
    // Dragging the glide fader or turning its encoder: CC 5 to the coils at most every 50 ms (and the last value)
    private readonly glideThrottle = new SendThrottle<ChannelID>(50);

    constructor(config: PhysicalMixerConfig) {
        this.physicalMixer = makeMixer(config, this);
        setSongFinishedHandler(() => {
            this.playlist.onSongFinished()
                .then(() => this.sendSongList())
                .catch((e) => console.error('Loading the next song', e));
        });
    }

    public tick100() {
        this.processVolumeUpdates().catch((x) => console.error("Sending volume updates", x));
    }

    public getProgramFor(channel: ChannelID) {
        return this.programByVoice.get(channel);
    }

    public setChannels(channelIDs: number[]) {
        this.volumes.setChannelMap(channelIDs);
    }

    /** A track's sound preset; a negative program: none (Live mode: the program the input selects) */
    public setProgramForChannel(channel: ChannelID, program: number) {
        if (program < 0) {
            this.programByVoice.delete(channel);
            clearDefaultProgram(media_state.settingsKey, channel);
            this.syncFaderStatesToRenderer();
            return;
        }
        this.programByVoice.set(channel, program);
        updateDefaultProgram(media_state.settingsKey, channel, program);
        // Whether the song's presets fit (media info, Standard view) may have changed
        ipcs.misc.updateMediaInfo();
        sendProgramChange(channel, getForcedProgram() ?? program)
            .catch((x) => console.error('Sending program change', x));
        this.syncFaderStatesToRenderer();
    }

    /** Standard view: all tracks use one program (undefined = back to the programs of the tracks) */
    public setForcedProgram(program: number | undefined) {
        setForcedProgram(program);
        for (const channel of this.volumes.getChannelMap()) {
            const effective = program ?? this.programByVoice.get(channel);
            if (effective !== undefined) {
                sendProgramChange(channel, effective).catch((x) => console.error('Sending program change', x));
            }
        }
    }

    /** Pan values from the loaded file (first CC 10 per channel); channels the user panned keep the user's value */
    public setFilePans(pans: Map<ChannelID, number>) {
        for (const [channel, pan] of pans) {
            this.filePans.set(channel, pan);
            if (!this.userPans.has(channel)) {
                this.panByVoice.set(channel, pan);
            }
        }
        this.syncFaderStatesToRenderer();
    }

    /** The user turned the pan knob (or a saved setting is applied): sent now and replaces the file's pan changes */
    public setPanForChannel(channel: ChannelID, pan: number, save: boolean = true) {
        const value = Math.max(0, Math.min(127, Math.round(pan)));
        this.panByVoice.set(channel, value);
        this.userPans.add(channel);
        // A track armed for "Record pan" while the song plays: recorded into the file, not the track's fixed pan
        if (save && typeof channel === 'number' && recordPan(channel, value)) {
            save = false;
        }
        if (save) {
            updateDefaultPan(media_state.settingsKey, channel, value);
        }
        // Turning the knob sends many values; to the coils at most every 20 ms
        this.panThrottle.run(channel, () => sendPan(channel, value).catch((x) => console.error('Sending pan', x)));
        this.syncFaderStatesToRenderer();
    }

    /**
     * The file's own pan plays again (after a recorded stretch, or once the pan changes were written into the file):
     * `pan` is the file's pan at the play position (else its first one).
     */
    public releasePanOverride(channel: ChannelID, pan?: number) {
        this.userPans.delete(channel);
        const value = pan ?? this.filePans.get(channel) ?? PAN_CENTRE;
        this.panByVoice.set(channel, value);
        this.panThrottle.run(channel, () => sendPan(channel, value).catch((x) => console.error('Sending pan', x)));
        this.syncFaderStatesToRenderer();
    }

    /** As releasePanOverride, and the track's saved fixed pan is removed too (the file's pans play from now on) */
    public clearPanOverride(channel: ChannelID, pan?: number) {
        clearDefaultPan(media_state.settingsKey, channel);
        this.releasePanOverride(channel, pan);
    }

    /** Pan of a channel (CC 10 value): the user's, the file's or the centre */
    public getPan(channel: ChannelID): number {
        return this.panByVoice.get(channel) ?? PAN_CENTRE;
    }

    public getPanOverride(channel: ChannelID): number | undefined {
        return this.userPans.has(channel) ? this.panByVoice.get(channel) : undefined;
    }

    /** The track's glide setting (CC 5 value), undefined if it has none (the file's CC 5 at the start plays) */
    public getGlideFor(channel: ChannelID): number | undefined {
        return this.glideByVoice.get(channel);
    }

    /** Glide time of a track at the start of the song (CC 5 value): its setting, else the file's, else 0 (no glide) */
    public getStartGlide(channel: ChannelID): number {
        return this.glideByVoice.get(channel) ?? this.fileGlides.get(channel) ?? 0;
    }

    /**
     * A track's glide time at the start of the song (CC 5 value, 0..127): sent now and replaces the file's CC 5 at the
     * start, like the preset dropdown replaces the start program. Saved with the song unless `save` is false (applying
     * saved settings).
     */
    public setGlideForChannel(channel: ChannelID, cc: number, save: boolean = true) {
        const value = Math.max(0, Math.min(127, Math.round(cc)));
        this.glideByVoice.set(channel, value);
        if (save) {
            updateDefaultGlide(media_state.settingsKey, channel, value);
        }
        this.glideThrottle.run(channel, () => sendGlide(channel, value).catch((x) => console.error('Sending glide', x)));
        this.syncFaderStatesToRenderer();
    }

    /**
     * Glide time in effect at the play position (CC 5 value): the file's last glide change before it, else the start
     * value (the track's setting or the file's); undefined if neither the track nor the file set one. `atMs`: at
     * that song position instead (a jump that is about to happen)
     */
    public getGlideInEffect(channel: ChannelID, atMs?: number): number | undefined {
        const change = media_state.type === MediaFileType.midi && !media_state.live && typeof channel === 'number' ?
            fileGlideChangeAt(channel, atMs ?? media_state.positionMs ?? 0) : undefined;
        return change?.value ?? this.glideByVoice.get(channel) ?? this.fileGlides.get(channel);
    }

    /** The loaded file's glide times at the start (CC 5 at tick 0 per channel) */
    public setFileGlides(glides: Map<ChannelID, number>) {
        this.fileGlides.clear();
        glides.forEach((value, channel) => this.fileGlides.set(channel, value));
        this.syncFaderStatesToRenderer();
    }

    public setProgramForFader(fader: FaderID, program: number) {
        const faderKey = this.getFaderStates().specificFaders[fader]?.key;
        if (faderKey && faderKey.channel !== undefined && faderKey.channel !== 'sidSpecial') {
            this.setProgramForChannel(faderKey.channel, program);
        }
    }

    public setProgramsByVoice(programByVoice: Map<ChannelID, number>) {
        this.programByVoice = programByVoice;
        this.syncFaderStatesToRenderer();
    }

    public getChannelName(channel: ChannelID) {
        return this.nameByVoice.get(channel);
    }

    /**
     * The program a track plays at a position (default: the play position): the file's program change in effect
     * there, else the track's program at the start (its preset dropdown). As in the file: may be beyond the presets.
     */
    public getProgramInEffect(channel: ChannelID, atMs?: number): number | undefined {
        const change = media_state.type === MediaFileType.midi && !media_state.live && typeof channel === 'number' ?
            fileProgramChangeAt(channel, atMs ?? media_state.positionMs ?? 0) : undefined;
        return change?.program ?? this.programByVoice.get(channel);
    }

    public setChannelNames(nameByVoice: Map<ChannelID, string>) {
        this.nameByVoice = nameByVoice;
        this.syncFaderStatesToRenderer();
    }

    public sendFullState() {
        this.setChannels(this.volumes.getChannelMap());
        this.setProgramsByVoice(this.programByVoice);
        this.sendSongList();
        this.syncFaderStatesToRenderer();
    }

    public setVolumeFromPhysical(fader: number, update: VolumeUpdate) {
        // are we updating the master?
        if (fader === NUM_SPECIFIC_FADERS) {
            this.updateVolume({}, update, false);
        } else {
            const key = this.getFaderStates().specificFaders[fader]?.key;
            if (key) {
                this.updateVolume(key, update, true);
            }
        }

    }

    public updateVolume(key: VolumeKey, update: VolumeUpdate, updateDefault: boolean) {
        this.volumes.applyVolumeUpdate(key, update);
        this.markForUpdate(key);
        if (updateDefault) {
            updateDefaultVolumes(media_state.settingsKey, key, update);
        }
    }

    /**
     * Sends every track's state to the coils again: volume per coil (incl. mute and solo), pan, program and glide
     * time (the one in effect at the play position, if the track has one). The UD3
     * resets all of them on a MIDI panic (MidiProcessor_resetMidi), which Teslaterm sends on stop, pause and jumps; so
     * this runs before MIDI playback starts, continues or jumps (`atMs`: the position it jumps to).
     */
    public async resendChannelState(atMs?: number) {
        if (!media_state.midiLike) {
            return;
        }
        const sends: Array<Promise<any>> = [];
        for (const channel of this.volumes.getChannelMap()) {
            // The program in effect at the position (a program change of the file after the start, e.g. on resume);
            // one beyond the loaded presets plays the first one, as when the player sends it (MidiRedirector)
            const inEffect = this.getProgramInEffect(channel, atMs);
            const program = getForcedProgram() ??
                (inEffect !== undefined && inEffect >= getUIConfig().syncedConfig.midiPrograms.length ? 0 : inEffect);
            if (program !== undefined) {
                sends.push(sendProgramChange(channel, program));
            }
            const pan = this.panByVoice.get(channel);
            if (pan !== undefined) {
                sends.push(sendPan(channel, pan));
            }
            const glide = this.getGlideInEffect(channel, atMs);
            if (glide !== undefined) {
                sends.push(sendGlide(channel, glide));
            }
            forEachCoil((coil) => {
                sends.push(sendVolume(coil, channel, this.volumes.getCoilVoiceMultiplier(coil, channel) * 100));
            });
        }
        await Promise.all(sends);
    }

    public getVolumeMultiplier(coil: CoilID, channel: ChannelID) {
        return this.volumes.getCoilVoiceMultiplier(coil, channel);
    }

    public getCoilVolumeMultiplier(coil: CoilID) {
        return this.volumes.getCoilMasterFraction(coil);
    }

    /** MIDI channels of the loaded song */
    public getChannels(): ChannelID[] {
        return this.volumes.getChannelMap();
    }

    /** True if the track plays on the coil (the coil is ticked in the track's coil list) */
    public isRoutedTo(coil: CoilID, channel: ChannelID) {
        return !this.volumes.getVolumeSetting({coil, channel}).muted;
    }

    /** Volume of a track on a coil when listening on the PC: like getVolumeMultiplier, but ignoring mute and solo */
    public getListenVolume(coil: CoilID, channel: ChannelID) {
        const track = this.volumes.getVolumeSetting({channel}).volumePercent;
        const onCoil = this.volumes.getVolumeSetting({coil, channel}).volumePercent;
        return track / 100 * onCoil / 100;
    }

    public getCurrentLayer() {
        return this.currentLayer;
    }

    public setLayer(layer: MixerLayer) {
        this.currentLayer = layer;
        this.updatePhysicalMixer();
        this.syncFaderStatesToRenderer();
    }

    public async cycleMediaFile(forward: boolean) {
        await this.playlist.cycle(forward);
        this.sendSongList();
    }

    /** Up / down (X-Touch, arrow keys): moves the "next" marker of the playlist, also while playing; stops at the ends */
    public stepNextSong(step: number) {
        if (this.playlist.stepNext(step)) {
            this.sendSongList();
        }
    }

    public canStepNextSong(step: number) {
        return this.playlist.nextAfterStep(step) >= 0;
    }

    /** Enter: loads the song marked as next, only while stopped. @return false if nothing happened */
    public async loadNextSong() {
        if (media_state.state !== PlayerActivity.idle || !this.canLoadNextSong()) {
            return false;
        }
        await this.playlist.loadNext();
        this.sendSongList();
        return true;
    }

    public canLoadNextSong() {
        const next = this.playlist.getNext();
        return next >= 0 && next !== this.playlist.getSyncState().current;
    }

    /**
     * Skip forward / back (X-Touch left / right): the next song (as marked, random with shuffle) or the one played
     * before. Also while playing: then the new song starts playing.
     */
    public async skipSong(forward: boolean) {
        if (!this.canSkipSong(forward)) {
            return false;
        }
        const wasPlaying = media_state.state === PlayerActivity.playing;
        if (media_state.state !== PlayerActivity.idle) {
            media_state.stopPlaying();
        }
        if (forward) {
            await this.playlist.loadNext();
        } else {
            await this.playlist.skipBack();
        }
        this.sendSongList();
        if (wasPlaying) {
            await media_state.startPlaying();
        }
        return true;
    }

    public canSkipSong(forward: boolean) {
        return forward ? this.playlist.getNext() >= 0 : this.playlist.previousIndex() >= 0;
    }

    public clearPlaylist() {
        this.playlist.clear();
        this.sendSongList();
    }

    public updatePhysicalMixer() {
        this.physicalMixer.refresh();
    }

    /** The faders of a layer, independent of the layer shown on screen (control surface banks) */
    public getFaderStatesFor(layer: MixerLayer) {
        return this.volumes.getFaderStates(
            layer,
            this.nameByVoice,
            media_state.type === MediaFileType.midi && this.programByVoice,
        );
    }

    public resetBeforeSongLoad() {
        notifyPreviewSongChanged();
        // "Record pan" belongs to the song that was loaded
        clearPanRecording();
        this.programByVoice.clear();
        this.panByVoice.clear();
        this.userPans.clear();
        this.glideByVoice.clear();
        this.fileGlides.clear();
        this.nameByVoice.clear();
        this.volumes.getNondefaultChannelKeys().forEach((key) => this.markForUpdate(key));
        this.volumes.clearChannelSpecifics();
        this.sendFullState();
        this.updatePhysicalMixer();
    }

    public sendVolumesTo(coil: CoilID) {
        for (const channel of this.volumes.getChannelMap()) {
            this.markForUpdate({coil, channel});
        }
        this.markForUpdate({coil});
        this.markForUpdate({coil, channel: 'sidSpecial'});
    }

    public async addToPlaylist(files: DroppedFile[], load = false) {
        await this.playlist.add(files, load);
        this.sendSongList();
    }

    /** A show bundle (or a zip with songs) was opened */
    public async loadShow(show: LoadedShow) {
        if (show.endMode !== undefined || show.loop !== undefined) {
            await this.playlist.replace(show.songs, show.endMode, show.loop);
        } else {
            await this.playlist.add(show.songs);
        }
        this.sendSongList();
    }

    /** The playlist with all its files and song settings as a show bundle (.zip) */
    public buildShowBundle() {
        return buildShowBundle(this.playlist.getSongs(), this.playlist.getEndMode(), this.playlist.getLoop());
    }

    public async setPlaylistIndex(choice: number) {
        await this.playlist.setIndex(choice);
        this.sendSongList();
    }

    public async removeFromPlaylist(index: number) {
        await this.playlist.remove(index);
        this.sendSongList();
        this.syncFaderStatesToRenderer();
    }

    public movePlaylistEntry(from: number, to: number) {
        this.playlist.move(from, to);
        this.sendSongList();
    }

    public setEndOfSongMode(mode: EndOfSongMode) {
        this.playlist.setEndMode(mode);
        this.sendSongList();
    }

    public setLoop(loop: boolean) {
        this.playlist.setLoop(loop);
        this.sendSongList();
    }

    public setShuffle(shuffle: boolean) {
        this.playlist.setShuffle(shuffle);
        this.sendSongList();
    }

    public sendSongList() {
        ipcs.mixer.sendSongList(this.playlist.getSyncState());
    }

    public close() {
        setSongFinishedHandler(undefined);
        this.physicalMixer.close();
    }

    /** Volumes of the master, every coil and every track of the loaded song */
    public getSnapshot(): MixerSnapshot {
        const coils: {[coil: number]: any} = {};
        forEachCoil((coil) => coils[coil] = this.volumes.getVolumeSetting({coil}));
        const trackFor = (id: VolumeChannel, name: string, program?: number, pan?: number,
                          glide?: number): TrackInfo => {
            const perCoil: {[coil: number]: any} = {};
            forEachCoil((coil) => perCoil[coil] = this.volumes.getVolumeSetting({coil, channel: id}));
            return {glide, id, name, pan, perCoil, program, volume: this.volumes.getVolumeSetting({channel: id})};
        };
        const tracks: TrackInfo[] = [];
        if (media_state.type !== MediaFileType.none || media_state.live) {
            // Live mode: the input's MIDI channels
            const sid = isSID(media_state.type) && !media_state.live;
            for (const channel of this.volumes.getChannelMap()) {
                const name = this.nameByVoice.get(channel) || (sid ? `Voice ${channel + 1}` : `Channel ${channel + 1}`);
                tracks.push(trackFor(
                    channel, name,
                    sid ? undefined : this.programByVoice.get(channel),
                    sid ? undefined : this.panByVoice.get(channel) ?? PAN_CENTRE,
                    sid ? undefined : this.getStartGlide(channel),
                ));
            }
            if (sid) {
                tracks.push(trackFor('sidSpecial', 'Noise'));
            }
        }
        return {coils, master: this.volumes.getVolumeSetting({}), songLoad: this.songLoads, tracks};
    }

    /** A song's mixer settings (tracks, mutes, programs) are all applied now (media_player.applyMixerState) */
    public songSettingsApplied() {
        ++this.songLoads;
        this.sendFullState();
    }

    private markForUpdate(changedKey: VolumeKey) {
        this.volumesChanged = true;
        if (!this.changedVolumes.has(changedKey.channel)) {
            this.changedVolumes.set(changedKey.channel, new Set<CoilID>());
        }
        const coils = this.changedVolumes.get(changedKey.channel);
        if (changedKey.coil === undefined) {
            forEachCoil((coil) => coils.add(coil));
        } else {
            coils.add(changedKey.coil);
        }
    }

    /**
     * Sends the volumes changed since the last tick, the newest value of each. A fader whose last value is still on its
     * way to the coil (slow link, Fibernet resends) waits for the next tick: values in between are skipped instead of
     * queueing up in front of the music.
     */
    private processVolumeUpdates() {
        if (this.volumesChanged) {
            this.volumesChanged = false;
            this.updatePhysicalMixer();
            this.syncFaderStatesToRenderer();
            notifyPreviewVolumesChanged();
        }
        const now = Date.now();
        const promises: Array<Promise<any>> = [];
        for (const [channel, updatedCoils] of this.changedVolumes) {
            for (const coil of updatedCoils) {
                const key = `${coil}:${channel}`;
                const since = this.sendingVolumes.get(key);
                if (since !== undefined && now - since < VOLUME_SEND_TIMEOUT_MS) {
                    continue;
                }
                updatedCoils.delete(coil);
                this.sendingVolumes.set(key, now);
                promises.push(this.sendVolume(coil, channel).finally(() => {
                    if (this.sendingVolumes.get(key) === now) {
                        this.sendingVolumes.delete(key);
                    }
                }));
            }
            if (updatedCoils.size === 0) {
                this.changedVolumes.delete(channel);
            }
        }
        return Promise.all(promises);
    }

    private async sendVolume(coil: number, channel: VolumeChannel | undefined) {
        if (channel === undefined) {
            await getCoilCommands(coil).setVolumeFraction(this.volumes.getCoilMasterFraction(coil));
        } else if (channel === 'sidSpecial') {
            const sidConnection = getActiveSIDConnection(coil);
            if (sidConnection) {
                const sidVolume = this.volumes.getCoilSIDVolume(coil);
                const ud3sidVolume = sidVolume.volumePercent / 100 * UD3_MAX_VOLUME;
                await Promise.all([
                    sidConnection.sendCommand(SidCommand.noiseVolume, 0, ud3sidVolume),
                    sidConnection.sendCommand(SidCommand.hpvEnable, 0, sidVolume.muted ? 0 : 1),
                ]);
            }
        } else {
            const volumeFraction = this.volumes.getCoilVoiceMultiplier(coil, channel);
            if (media_state.midiLike) {
                await sendVolume(coil, channel, volumeFraction * 100);
            } else {
                await getActiveSIDConnection(coil)?.sendCommand(
                    SidCommand.setVolume, channel, volumeFraction * UD3_MAX_VOLUME,
                );
            }
        }
    }

    private syncFaderStatesToRenderer() {
        ipcs.mixer.sendMixerLayer(this.currentLayer, this.getFaderStates());
        ipcs.mixer.sendSnapshot(this.getSnapshot());
    }

    private getFaderStates() {
        return this.volumes.getFaderStates(
            this.currentLayer,
            this.nameByVoice,
            media_state.type === MediaFileType.midi && this.programByVoice,
        );
    }
}
