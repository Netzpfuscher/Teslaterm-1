import {useEffect, useRef, useState} from "react";
import {CoilID} from "../../common/constants";
import {MediaState, SongListData} from "../../common/IPCConstantsToRenderer";
import {PlayerActivity} from "../../common/MediaTypes";
import {MixerSnapshot} from "../../common/MixerTypes";
import {SongTimeline} from "../../common/SongTimeline";
import {PreviewUIState} from "../preview/TwinHost";
import {CoilInfo, CoilStatus, CoilUIState} from "./CoilModel";

// Live: MIDI from an input of this computer instead of songs
export type PlayMode = 'music' | 'tr' | 'live';

export type TabKey = 'play' | CoilID;

export type AlarmLevel = 'err' | 'warn' | 'info';

export interface AlarmEntry {
    time: Date;
    coil?: CoilID;
    level: AlarmLevel;
    message: string;
    // Progress messages with the same key replace each other (like their toasts)
    mergeKey?: string;
}

/** State and helpers shared by all parts of the main screen */
export interface ScreenModel {
    coils: CoilInfo[];
    // Opens the setup assistant for a coil (SetupAssistant.tsx)
    openAssistant: (coil: CoilID) => any;
    // Show mode: changes that could go wrong during a show are locked (main/ShowMode.ts)
    showMode: boolean;
    setShowMode: (on: boolean) => any;
    single: boolean;
    ui: (coil: CoilID) => CoilUIState;
    setUI: (coil: CoilID, patch: Partial<CoilUIState>) => any;
    status: (coil: CoilInfo) => CoilStatus;
    firing: (coil: CoilInfo) => boolean;
    mode: PlayMode;
    media: MediaState;
    mixer: MixerSnapshot;
    songs: SongListData;
    masterOntime: number;
    setMasterOntime: (us: number) => any;
    // Music mode: master duty, 0..1 of each coil's max duty
    masterDuty: number;
    setMasterDuty: (fraction: number) => any;
    // Highest ontime any coil allows: range of the master ontime fader
    maxOntime: number;
    openTab: (tab: TabKey) => any;
    // Short message at the bottom of the screen, e.g. "Hold the button to arm"
    // A short message at the bottom of the window ("Stop the song first ..."); `ms`: how long (default 1.8 s)
    flash: (text: string, ms?: number) => any;
    log: (level: AlarmLevel, message: string, coil?: CoilID) => any;
    // Double-click resets may never raise the output while anything is armed
    allowReset: (current: number, target: number) => boolean;
    // PC preview: coils playing on the PC, listened tracks, engine availability
    preview: PreviewUIState;
    inPreview: (coil: CoilID) => boolean;
    // Notes, bars and tempo of the loaded MIDI song
    timeline?: SongTimeline;
}

/** Music mode duty of a coil: fader value and real duty in % of the duty cycle (or in % of the coil's max duty while
 * its max_tr_duty isn't known yet) */
export function coilDuty(model: ScreenModel, coil: CoilInfo) {
    const max = coil.sliders?.maxDutyPercent;
    const scale = max ?? 100;
    const fraction = coil.sliders?.dutyFraction ?? 1;
    return {
        fraction,
        known: max !== undefined,
        max: scale,
        real: fraction * model.masterDuty * scale,
        value: fraction * scale,
    };
}

export function formatDuty(percent: number, known: boolean) {
    return known ? `${percent.toFixed(1)} %` : `${percent.toFixed(0)} % of max`;
}

export function isPlaying(media: MediaState) {
    return media.state === PlayerActivity.playing;
}

export function isPaused(media: MediaState) {
    return media.state === PlayerActivity.paused;
}

/** Song position now, in ms: the last position from the main process, advanced by the time since while playing */
export function positionNow(media: MediaState): number | undefined {
    if (media.positionMs === undefined) {
        return media.durationMs !== undefined ? media.durationMs * media.progressPercent / 100 : undefined;
    }
    const advance = isPlaying(media) && media.positionAt ? Math.max(0, Date.now() - media.positionAt) : 0;
    return Math.min(media.durationMs ?? Infinity, media.positionMs + advance);
}

/** Re-renders every intervalMs while active (e.g. the time display during playback) */
export function useTicker(active: boolean, intervalMs: number = 100) {
    const [, setTick] = useState(0);
    useEffect(() => {
        if (!active) {
            return;
        }
        const timer = window.setInterval(() => setTick((t) => t + 1), intervalMs);
        return () => window.clearInterval(timer);
    }, [active, intervalMs]);
}

/**
 * Shows the local value while the user is changing it, and the value synced back from the main process otherwise.
 * Avoids the control jumping back to an older value while dragging.
 */
export function useOptimistic(synced: number, holdMs: number = 600): [number, (value: number) => any] {
    const [local, setLocal] = useState(synced);
    const lastLocal = useRef(0);
    useEffect(() => {
        if (Date.now() - lastLocal.current > holdMs) {
            setLocal(synced);
        }
    }, [synced]);
    useEffect(() => {
        // Catch up with the synced value once the user stopped changing it
        const timer = window.setTimeout(() => setLocal(synced), holdMs + 50);
        return () => window.clearTimeout(timer);
    }, [local, synced]);
    return [local, (value: number) => {
        lastLocal.current = Date.now();
        setLocal(value);
    }];
}

export function formatTime(ms: number | undefined, decimals: boolean = true) {
    if (ms === undefined || !Number.isFinite(ms)) {
        return '--:--';
    }
    const totalSeconds = Math.max(0, ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds - minutes * 60;
    const secondText = decimals ? seconds.toFixed(1).padStart(4, '0') : Math.floor(seconds).toString().padStart(2, '0');
    return `${minutes.toString().padStart(2, '0')}:${secondText}`;
}
