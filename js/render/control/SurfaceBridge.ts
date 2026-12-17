import {useEffect, useRef} from "react";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {SurfaceAction, SurfaceColor, SurfaceStatus} from "../../common/SurfaceTypes";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";
import {actions} from "./Actions";
import {coilName, isConnected} from "./CoilModel";
import {TrackUIState} from "./playback/MusicPanel";
import {setBurstMode} from "./playback/TRPanel";
import {ScreenModel} from "./ScreenModel";

/*
 * The control surface (X-Touch, main/media/mixer/xtouch) and the screen: mute, solo and preview are screen state.
 * The surface's keys arrive here as actions; the state goes back to the surface whenever it changes.
 */

// Jog wheel without Scrub: the song view (track lanes) scrolls; while Scrub is held: it zooms
type TickListener = (ticks: number) => any;
const scrollListeners = new Set<TickListener>();
const zoomListeners = new Set<TickListener>();

function useTickListener(listeners: Set<TickListener>, listener: TickListener, active: boolean) {
    const latest = useRef(listener);
    latest.current = listener;
    useEffect(() => {
        if (!active) {
            return;
        }
        const wrapped = (ticks: number) => latest.current(ticks);
        listeners.add(wrapped);
        return () => {
            listeners.delete(wrapped);
        };
    }, [active]);
}

// TR mode: Play / Stop on the surface
type TRListener = (run: 'toggle' | 'stop') => any;
const trListeners = new Set<TRListener>();

export function useSurfaceTR(listener: TRListener) {
    const latest = useRef(listener);
    latest.current = listener;
    useEffect(() => {
        const wrapped: TRListener = (run) => latest.current(run);
        trListeners.add(wrapped);
        return () => {
            trListeners.delete(wrapped);
        };
    }, []);
}

export function useSurfaceScroll(listener: TickListener, active: boolean) {
    useTickListener(scrollListeners, listener, active);
}

export function useSurfaceZoom(listener: TickListener, active: boolean) {
    useTickListener(zoomListeners, listener, active);
}

let sentScrubStep = -1;

/** Song time per jog tick while scrubbing (0: the surface's default), sent when it changes */
export function setSurfaceScrubStep(ms: number) {
    const rounded = Math.round(ms);
    if (rounded !== sentScrubStep) {
        sentScrubStep = rounded;
        processIPC.send(IPC_CONSTANTS_TO_MAIN.surfaceScrubStep, rounded);
    }
}

const FLIP_MS = 1500;
let flipping = false;

/** The Flip key: the whole window turns once. Not again until it is done. */
function flipScreen() {
    const root = document.getElementById('root');
    if (flipping || !root) {
        return;
    }
    flipping = true;
    root.classList.add('tt-flip');
    window.setTimeout(() => {
        root.classList.remove('tt-flip');
        flipping = false;
    }, FLIP_MS);
}

// Colours of the screen's status tokens on the X-Touch's LCD backlights
function surfaceColor(token: string): SurfaceColor {
    if (token.includes('--tt-ok')) {
        return 'green';
    } else if (token.includes('--tt-live') || token.includes('--tt-armed')) {
        return 'red';
    } else if (token.includes('--tt-warn')) {
        return 'yellow';
    } else if (token.includes('--tt-sim')) {
        return 'blue';
    }
    return 'white';
}

// Status texts for the seven characters of the LCD
const SHORT_STATES: {[label: string]: string} = {
    'Armed · hot': 'Hot',
    'Armed · killed': 'Killed',
    'Connecting': 'Connect',
    'Kept off': 'KeptOff',
    'Preview mode': 'Preview',
    'Reconnecting': 'Reconn.',
    'Simulated': 'Simul.',
};

function shortState(label: string) {
    return SHORT_STATES[label] ?? label.slice(0, 7);
}

export function useSurfaceBridge(
    model: ScreenModel,
    trackUI: Map<string, TrackUIState>,
    setTrackUI: (track: string, patch: Partial<TrackUIState>) => any,
) {
    // Actions refer to the state of the moment they arrive
    const latest = useRef({model, setTrackUI, trackUI});
    latest.current = {model, setTrackUI, trackUI};
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.surfaceAction, (action: SurfaceAction) => {
        const {model: m, trackUI: tracks} = latest.current;
        switch (action.kind) {
            case 'flip':
                flipScreen();
                return;
            case 'scroll':
                scrollListeners.forEach((l) => l(action.ticks));
                return;
            case 'zoom':
                zoomListeners.forEach((l) => l(action.ticks));
                return;
            case 'tr':
                trListeners.forEach((l) => l(action.run));
                return;
            case 'burst': {
                // Same as the "Burst mode" tick box: the values are the same on all coils
                const sliders = m.coils.find((c) => c.sliders)?.sliders;
                setBurstMode(!((sliders?.burstOntime ?? 0) > 0), sliders?.burstOfftime ?? 0);
                return;
            }
            case 'toggle':
                if ('coil' in action) {
                    const coil = m.coils.find((c) => c.id === action.coil);
                    if (!coil) {
                        return;
                    }
                    const ui = m.ui(coil.id);
                    if (action.what === 'mute') {
                        m.setUI(coil.id, {muted: !ui.muted});
                    } else if (action.what === 'solo') {
                        m.setUI(coil.id, {solo: !ui.solo});
                    } else if (m.preview.sync.simulated.includes(coil.id) || !isConnected(coil)) {
                        actions.setSimulated(coil.id, !m.preview.sync.simulated.includes(coil.id));
                    } else {
                        actions.setCoilPreview(coil.id, !m.inPreview(coil.id));
                    }
                } else {
                    const state = tracks.get(action.track) || {muted: false, solo: false};
                    if (action.what === 'mute') {
                        latest.current.setTrackUI(action.track, {muted: !state.muted});
                    } else if (action.what === 'solo') {
                        latest.current.setTrackUI(action.track, {solo: !state.solo});
                    } else {
                        const channel = Number(action.track);
                        actions.setListen(channel, !m.preview.sync.listen.includes(channel));
                    }
                }
                return;
        }
    });

    // State for the surface, sent when it changes
    const status: SurfaceStatus = {
        coils: {},
        tracks: {},
        trRunning: model.coils.some((c) => isConnected(c) && c.ud.transientActive) ||
            model.preview.sync.trCoils.length > 0,
    };
    for (const coil of model.coils) {
        const ui = model.ui(coil.id);
        const coilStatus = model.status(coil);
        status.coils[coil.id] = {
            blink: /kill|fault|error/i.test(coilStatus.label),
            color: surfaceColor(coilStatus.color),
            // Like the coil strip's Ontime / Duty fader on the screen
            faderDisabled: !isConnected(coil) && !model.preview.sync.simulated.includes(coil.id),
            muted: ui.muted,
            name: coilName(coil),
            preview: model.inPreview(coil.id),
            solo: ui.solo,
            state: shortState(coilStatus.label),
        };
    }
    for (const track of model.mixer.tracks) {
        const key = String(track.id);
        const ui = trackUI.get(key);
        status.tracks[key] = {
            muted: ui?.muted ?? false,
            preview: typeof track.id === 'number' && model.preview.sync.listen.includes(track.id),
            solo: ui?.solo ?? false,
        };
    }
    const json = JSON.stringify(status);
    useEffect(() => {
        processIPC.send(IPC_CONSTANTS_TO_MAIN.surfaceStatus, status);
    }, [json]);
}
