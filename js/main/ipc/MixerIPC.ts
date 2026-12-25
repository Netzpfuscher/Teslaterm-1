import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER, SongListData} from "../../common/IPCConstantsToRenderer";
import {AllFaders, MixerLayer, MixerSnapshot} from "../../common/MixerTypes";
import {getMixer} from "../connection/connection";
import {refusedInShowMode} from "../ShowMode";
import {askAboutUnsavedSongSettings} from "../midi/MidiSettingsPrompt";
import {setSidSubtune} from "../sid/sid";
import {saveShowBundle} from "./SaveShow";
import {MainIPC} from "./IPCProvider";

export class MixerIPC {
    private readonly processIPC: MainIPC;

    constructor(processIPC: MainIPC) {
        this.processIPC = processIPC;
        processIPC.onAsync(
            IPC_CONSTANTS_TO_MAIN.centralTab.setMIDIProgramOverride,
            async ([fader, program]) => getMixer()?.setProgramForFader(fader, program),
        );
        processIPC.onAsync(
            IPC_CONSTANTS_TO_MAIN.centralTab.setMixerLayer,
            async (layer) => getMixer()?.setLayer(layer),
        );
        processIPC.onAsync(
            IPC_CONSTANTS_TO_MAIN.centralTab.setVolume,
            async ([key, volume]) => {
                getMixer()?.updateVolume(key, volume, true);
            },
        );
        const playback = IPC_CONSTANTS_TO_MAIN.playback;
        processIPC.onAsync(playback.loadIndex, async (index) => getMixer()?.setPlaylistIndex(index));
        processIPC.on(playback.step, (step) => getMixer()?.stepNextSong(step));
        processIPC.on(IPC_CONSTANTS_TO_MAIN.songSettingsCheckpoint, () => askAboutUnsavedSongSettings());
        processIPC.onAsync(playback.loadNext, async () => getMixer()?.loadNextSong());
        processIPC.onAsync(playback.skip, async (forward) => getMixer()?.skipSong(forward));
        processIPC.on(playback.clear, () => !refusedInShowMode('Clearing the playlist') && getMixer()?.clearPlaylist());
        processIPC.onAsync(playback.remove, async (index) => {
            if (!refusedInShowMode('Removing songs')) {
                await getMixer()?.removeFromPlaylist(index);
            }
        });
        processIPC.on(playback.move, ([from, to]) => getMixer()?.movePlaylistEntry(from, to));
        processIPC.on(playback.setEndMode, (mode) => getMixer()?.setEndOfSongMode(mode));
        processIPC.on(playback.setLoop, (loop) => getMixer()?.setLoop(loop));
        processIPC.on(playback.setShuffle, (shuffle) => getMixer()?.setShuffle(shuffle));
        processIPC.on(playback.setForcedProgram, (program) => getMixer()?.setForcedProgram(program));
        processIPC.on(playback.setVolumeTemporary, ([key, volume]) => getMixer()?.updateVolume(key, volume, false));
        processIPC.on(playback.setProgram, ([channel, program]) => getMixer()?.setProgramForChannel(channel, program));
        processIPC.on(playback.setPan, ([channel, pan]) => getMixer()?.setPanForChannel(channel, pan));
        processIPC.on(playback.setGlide, ([channel, cc]) => getMixer()?.setGlideForChannel(channel, cc));
        processIPC.onAsync(playback.setSidSubtune, (subtune) => setSidSubtune(subtune));
        processIPC.onAsync(playback.saveShow, () => saveShowBundle());
        processIPC.onAsync(
            IPC_CONSTANTS_TO_MAIN.centralTab.setPlaylistIndex,
            (choice) => getMixer()?.setPlaylistIndex(choice),
        );
    }

    public sendSongList(songlist: SongListData) {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.centralTab.setSongList, songlist);
    }

    public sendSnapshot(snapshot: MixerSnapshot) {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.centralTab.mixerSnapshot, snapshot);
    }

    public sendMixerLayer(currentLayer: MixerLayer, faderStates: AllFaders) {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.centralTab.setMixerLayer, [currentLayer, faderStates]);
    }
}
