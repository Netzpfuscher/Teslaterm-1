import {DroppedFile} from "../../../common/IPCConstantsToMain";
import {SongListData} from "../../../common/IPCConstantsToRenderer";
import {PlayerActivity} from "../../../common/MediaTypes";
import {EndOfSongMode} from "../../../common/MixerTypes";
import {loadMediaFile, media_state, resetMediaPlayer} from "../media_player";

/**
 * The songs of the playback tab. Opening MIDI/SID files adds them here; the list order decides what plays next.
 */
export class Playlist {
    private readonly songs: DroppedFile[] = [];
    private currentSong: number = -1;
    private endMode: EndOfSongMode = 'none';
    private loop: boolean = false;
    private shuffle: boolean = false;
    // The song that is loaded after the current one; -1 if none. Random (but fixed until the next load) when shuffling
    private nextSong: number = -1;
    // Shuffle: songs already played in this round, so every song comes once before any repeats
    private played = new Set<DroppedFile>();

    private pickNext() {
        if (this.songs.length === 0) {
            this.nextSong = -1;
        } else if (!this.shuffle) {
            this.nextSong = this.currentSong + 1 < this.songs.length ? this.currentSong + 1 : -1;
        } else {
            const current = this.songs[this.currentSong];
            let candidates = this.songs.filter((s) => s !== current && !this.played.has(s));
            if (candidates.length === 0) {
                this.played.clear();
                candidates = this.songs.filter((s) => s !== current);
            }
            this.nextSong = candidates.length > 0 ?
                this.songs.indexOf(candidates[Math.floor(Math.random() * candidates.length)]) : -1;
        }
    }

    public getSongs(): DroppedFile[] {
        return [...this.songs];
    }

    public getEndMode() {
        return this.endMode;
    }

    public getLoop() {
        return this.loop;
    }

    /** A show bundle was opened: its songs replace the playlist, and the first one is loaded */
    public async replace(files: DroppedFile[], endMode?: EndOfSongMode, loop?: boolean) {
        if (media_state.state !== PlayerActivity.idle) {
            media_state.stopPlaying();
        }
        this.songs.splice(0, this.songs.length, ...files);
        this.played.clear();
        this.currentSong = -1;
        this.endMode = endMode ?? this.endMode;
        this.loop = loop ?? this.loop;
        if (files.length > 0) {
            await this.setIndex(0);
        } else {
            resetMediaPlayer();
        }
    }

    /**
     * Adds songs at the end. Loads the first new song if nothing from the list is loaded yet, or if `load` is set and
     * nothing is playing.
     */
    public async add(files: DroppedFile[], load = false) {
        const firstNew = this.songs.length;
        this.songs.push(...files);
        const busy = media_state.state === PlayerActivity.playing;
        if (files.length > 0 && (this.currentSong < 0 || (load && !busy))) {
            if (media_state.state !== PlayerActivity.idle) {
                media_state.stopPlaying();
            }
            await this.setIndex(firstNew);
        } else {
            this.pickNext();
        }
    }

    public async cycle(forward: boolean) {
        if (this.songs.length === 0) {
            return;
        }
        const nonWrapped = this.currentSong + (forward ? 1 : -1);
        await this.setIndex((nonWrapped + this.songs.length) % this.songs.length);
    }

    public async setIndex(index: number) {
        if (index < 0 || index >= this.songs.length) {
            return;
        }
        this.currentSong = index;
        this.played.add(this.songs[index]);
        this.pickNext();
        await loadMediaFile(this.songs[index]);
    }

    public async remove(index: number) {
        if (index < 0 || index >= this.songs.length) {
            return;
        }
        const [removed] = this.songs.splice(index, 1);
        this.played.delete(removed);
        if (index < this.currentSong) {
            --this.currentSong;
            this.pickNext();
        } else if (index !== this.currentSong) {
            this.pickNext();
        } else {
            // The loaded song was removed: load the one that took its place (or the new last one)
            if (media_state.state === PlayerActivity.playing) {
                media_state.stopPlaying();
            }
            if (this.songs.length === 0) {
                this.currentSong = -1;
                resetMediaPlayer();
            } else {
                await this.setIndex(Math.min(index, this.songs.length - 1));
            }
        }
    }

    public move(from: number, to: number) {
        if (from < 0 || from >= this.songs.length || to < 0 || to >= this.songs.length || from === to) {
            return;
        }
        const current = this.songs[this.currentSong];
        const [song] = this.songs.splice(from, 1);
        this.songs.splice(to, 0, song);
        this.currentSong = current ? this.songs.indexOf(current) : -1;
        this.pickNext();
    }

    public setShuffle(shuffle: boolean) {
        this.shuffle = shuffle;
        this.played.clear();
        if (this.currentSong >= 0) {
            this.played.add(this.songs[this.currentSong]);
        }
        this.pickNext();
    }

    public setEndMode(mode: EndOfSongMode) {
        this.endMode = mode;
    }

    public setLoop(loop: boolean) {
        this.loop = loop;
    }

    /** The loaded song played to its end */
    public async onSongFinished() {
        if (this.loop) {
            await media_state.startPlaying();
            return;
        }
        const next = this.nextSong;
        if (this.endMode === 'none' || next < 0) {
            return;
        }
        await this.setIndex(next);
        if (this.endMode === 'play') {
            await media_state.startPlaying();
        }
    }

    public getSyncState(): SongListData {
        return {
            current: this.currentSong,
            endMode: this.endMode,
            loop: this.loop,
            next: this.nextSong,
            shuffle: this.shuffle,
            songs: this.songs.map((song) => song.name),
        };
    }
}
