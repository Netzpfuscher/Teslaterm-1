import React, {useEffect, useRef, useState} from "react";
import {BlockMap, FullVMSData} from "../../../common/vms/VMS";
import {noteName} from "../../../common/vms/VMSUnits";
import {Issue} from "../../../common/vms/VMSValidation";
import {Hint, Icon, useConfirm} from "../../TTWidgets";
import {isPreviewAvailable, PreviewEngine} from "./PreviewEngine";

type Mode = 'melody' | 'repeat' | 'hold';

// Two bars of eighth notes at 120 BPM, spread over several octaves so most ranges of a program are heard
const MELODY = [48, 55, 60, 64, 67, 72, 67, 64, 60, 55, 52, 55, 60, 64, 62, 59];
const MELODY_STEP_MS = 250;
// Notes are handed to the audio thread this long before they play
const SCHEDULE_AHEAD_MS = 40;
const REPEAT_ON_MS = 500;
const REPEAT_OFF_MS = 500;
// After stopping, the release blocks get this long before a MIDI panic stops everything
const FAILSAFE_MS = 10000;

export interface PreviewBarProps {
    programs: FullVMSData;
    programIndex: number;
    map?: BlockMap;
    setPlayingNote: (note: number | undefined) => any;
    setRunningBlocks: (blocks: Set<number>) => any;
    // The engine once it is created (for the value overlay)
    onEngine?: (engine: PreviewEngine) => any;
    // Errors of the selected range: playing asks first (once per change)
    mapErrors?: Issue[];
}

/** Bottom bar of the VMS editor: plays the presets on the PC with the UD3 firmware code (coils stay silent) */
export function PreviewBar(props: PreviewBarProps) {
    const [engine, setEngine] = useState<PreviewEngine>();
    const [error, setError] = useState<string>();
    const [mode, setMode] = useState<Mode>('melody');
    const [running, setRunning] = useState(false);
    const [voiceOn, setVoiceOn] = useState(false);
    const [note, setNote] = useState<number>();
    const [current, setCurrent] = useState<number>();
    const [ontime, setOntime] = useState(100);
    const [volume, setVolume] = useState(0.6);
    const timer = useRef<number>(undefined);
    const failsafe = useRef<number>(undefined);
    const sounding = useRef<number>(undefined);
    // Date.now() time of the last scheduled note event (a release must come after it)
    const lastScheduled = useRef(0);
    // The hold button is pressed (see holdStart)
    const holding = useRef(false);
    const engineRef = useRef<PreviewEngine>(undefined);
    engineRef.current = engine;
    const [confirmDialog, ask] = useConfirm();
    // The presets the user already agreed to play despite errors
    const acceptedErrors = useRef<FullVMSData>(undefined);
    /** Asks once per change whether to play a range that has errors */
    const okToPlay = async () => {
        const errors = props.mapErrors || [];
        if (errors.length === 0 || acceptedErrors.current === props.programs) {
            return true;
        }
        const ok = await ask({
            body: <>
                <p>This range has errors, so it will not play correctly on a coil:</p>
                <ul>{errors.slice(0, 5).map((e, i) => <li key={i}>{e.message}</li>)}</ul>
                <p className={'tt-note'}>You can still listen to it here. This is asked again after the next change.</p>
            </>,
            confirmLabel: 'Play anyway',
            title: 'This will not work',
        });
        if (ok) {
            acceptedErrors.current = props.programs;
        }
        return ok;
    };
    const available = isPreviewAvailable();

    const range = props.map?.options;
    const rangeNotes = range ? Array.from({length: range.endNote - range.startNote + 1}, (_, i) => range.startNote + i) : [];
    const chosenNote = note !== undefined && rangeNotes.includes(note) ? note :
        rangeNotes[Math.floor(rangeNotes.length / 2)];
    const mapped = (n: number) => props.programs[props.programIndex]?.maps.some(
        (m) => n >= m.options.startNote && n <= m.options.endNote);

    const getEngine = async () => {
        if (engineRef.current) {
            return engineRef.current;
        }
        try {
            const created = await PreviewEngine.create();
            created.setOntime(ontime);
            created.setOutputVolume(volume);
            created.loadPrograms(props.programs);
            // The engine reports every ~20 ms; only changes go to the editor (each one re-renders the whole graph)
            let lastBlocks = '';
            created.subscribe((state) => {
                setVoiceOn(state.voiceOn);
                const key = state.blocks.join(',');
                if (key !== lastBlocks) {
                    lastBlocks = key;
                    props.setRunningBlocks(new Set(state.blocks));
                }
            });
            setEngine(created);
            engineRef.current = created;
            props.onEngine?.(created);
            setError(undefined);
            return created;
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            return undefined;
        }
    };

    // Live editing: every change of the presets is uploaded again (like sending them to a coil)
    useEffect(() => {
        if (!engine) {
            return;
        }
        const t = window.setTimeout(() => engine.loadPrograms(props.programs), 200);
        return () => window.clearTimeout(t);
    }, [engine, props.programs]);
    useEffect(() => engine?.setOntime(ontime), [engine, ontime]);
    useEffect(() => engine?.setOutputVolume(volume), [engine, volume]);
    useEffect(() => props.setPlayingNote(current), [current]);
    useEffect(() => () => {
        window.clearTimeout(timer.current);
        window.clearTimeout(failsafe.current);
        engineRef.current?.panic();
        void engineRef.current?.close();
        props.setRunningBlocks(new Set());
        props.setPlayingNote(undefined);
    }, []);

    const play = (e: PreviewEngine, n: number) => {
        if (sounding.current !== undefined) {
            e.noteOff(sounding.current);
        }
        sounding.current = n;
        setCurrent(n);
        e.noteOn(n);
    };
    const release = (e: PreviewEngine) => {
        if (sounding.current !== undefined) {
            // After any note that is still scheduled, so it can't start after the release
            e.noteAt(sounding.current, false, Math.max(Date.now(), lastScheduled.current));
            sounding.current = undefined;
        }
        setCurrent(undefined);
    };
    /** Plays a note at a Date.now() time (the timers only start it a little ahead, the audio clock does the timing) */
    const playAt = (e: PreviewEngine, n: number, atMs: number) => {
        if (sounding.current !== undefined) {
            e.noteAt(sounding.current, false, atMs);
        }
        sounding.current = n;
        lastScheduled.current = atMs;
        setCurrent(n);
        e.noteAt(n, true, atMs);
    };
    const stop = () => {
        window.clearTimeout(timer.current);
        setRunning(false);
        if (engineRef.current) {
            // A normal note-off, so the release blocks play; a panic later as a failsafe
            release(engineRef.current);
            window.clearTimeout(failsafe.current);
            failsafe.current = window.setTimeout(() => engineRef.current?.panic(), FAILSAFE_MS);
        }
    };
    const cut = () => {
        window.clearTimeout(timer.current);
        window.clearTimeout(failsafe.current);
        setRunning(false);
        sounding.current = undefined;
        setCurrent(undefined);
        engineRef.current?.panic();
    };
    const start = async () => {
        if (!await okToPlay()) {
            return;
        }
        const e = await getEngine();
        if (!e) {
            return;
        }
        window.clearTimeout(failsafe.current);
        e.panic();
        e.programChange(props.programIndex);
        setRunning(true);
        // Each note gets its exact time; the timers fire SCHEDULE_AHEAD_MS before it, so their jitter doesn't matter
        const base = Date.now() + SCHEDULE_AHEAD_MS;
        const wait = (atMs: number) => Math.max(0, atMs - SCHEDULE_AHEAD_MS - Date.now());
        if (mode === 'melody') {
            let step = 0;
            const next = () => {
                playAt(e, MELODY[step % MELODY.length], base + step * MELODY_STEP_MS);
                ++step;
                timer.current = window.setTimeout(next, wait(base + step * MELODY_STEP_MS));
            };
            next();
        } else if (mode === 'repeat') {
            let cycle = 0;
            const period = REPEAT_ON_MS + REPEAT_OFF_MS;
            const on = () => {
                const at = base + cycle * period;
                playAt(e, chosenNote, at);
                timer.current = window.setTimeout(() => {
                    e.noteAt(chosenNote, false, at + REPEAT_ON_MS);
                    sounding.current = undefined;
                    lastScheduled.current = at + REPEAT_ON_MS;
                    window.setTimeout(() => setCurrent(undefined), Math.max(0, at + REPEAT_ON_MS - Date.now()));
                    ++cycle;
                    timer.current = window.setTimeout(on, wait(base + cycle * period));
                }, wait(at + REPEAT_ON_MS));
            };
            on();
        }
    };
    /*
     * Hold button: starting is asynchronous (the "play anyway?" question, creating the engine), so the button may be
     * let go before the note started. `holding` says whether it is still pressed: if not, the note is released right
     * after it started (a short key press) instead of hanging without a note-off.
     */
    const holdStart = async () => {
        holding.current = true;
        const willAsk = (props.mapErrors || []).length > 0 && acceptedErrors.current !== props.programs;
        if (!await okToPlay()) {
            holding.current = false;
            return;
        }
        if (willAsk && !holding.current) {
            // Let go while the question was open: play nothing
            return;
        }
        const e = await getEngine();
        if (!e) {
            holding.current = false;
            return;
        }
        window.clearTimeout(failsafe.current);
        e.programChange(props.programIndex);
        setRunning(true);
        play(e, chosenNote);
        if (!holding.current) {
            stop();
        }
    };
    const holdEnd = () => {
        if (holding.current) {
            holding.current = false;
            stop();
        }
    };

    const modeButton = (m: Mode, label: string, hint: string) => <Hint hint={hint} placement={'top'}>
        <button
            type={'button'}
            className={'tt-seg-btn' + (mode === m ? ' tt-seg-btn-on' : '')}
            aria-pressed={mode === m}
            onClick={() => {
                if (m !== mode) {
                    cut();
                    setMode(m);
                }
            }}
        >{label}</button>
    </Hint>;

    if (!available) {
        return <div className={'tt-vms-preview'}>
            <Icon name={'headphones'}/>
            Preview on the PC: the engine (the UD3 firmware compiled to WebAssembly) is not built yet. It builds with
            "npm run build-preview" (needs the UD3 sources in ./UD3), or automatically with "npm start".
        </div>;
    }
    const decaying = !running && voiceOn;
    return <div className={'tt-vms-preview'}>
        <Icon name={'headphones'}/>
        <span className={'tt-seg'} role={'group'} aria-label={'Preview mode'}>
            {modeButton('melody', 'Melody', 'Loops a short tune over the whole program')}
            {modeButton('repeat', 'Repeat note', 'Presses one note again and again')}
            {modeButton('hold', 'Hold note', 'Plays one note while you hold the button')}
        </span>
        {mode !== 'melody' && rangeNotes.length > 0 && <Hint hint={'Note to play (only notes of the selected range)'}>
            <label className={'tt-vms-note-fader'}>
                <input
                    type={'range'}
                    className={'form-range'}
                    aria-label={'Note'}
                    aria-valuetext={chosenNote !== undefined ? noteName(chosenNote) : undefined}
                    min={rangeNotes[0]}
                    max={rangeNotes[rangeNotes.length - 1]}
                    step={1}
                    value={chosenNote ?? rangeNotes[0]}
                    disabled={rangeNotes.length < 2}
                    onChange={(ev) => setNote(Number(ev.target.value))}
                />
                <span className={'tt-vms-note-name'}>{chosenNote !== undefined ? noteName(chosenNote) : ''}</span>
            </label>
        </Hint>}
        {mode === 'hold' ?
            <Hint hint={'Hold to play the note; letting go releases it like a key'}>
                <button
                    type={'button'}
                    className={'btn btn-primary btn-sm'}
                    disabled={chosenNote === undefined}
                    onPointerDown={(ev) => {
                        if (ev.button !== 0) {
                            return;
                        }
                        // Keeps getting the release even if the pointer leaves the button
                        ev.currentTarget.setPointerCapture(ev.pointerId);
                        void holdStart();
                    }}
                    onPointerUp={holdEnd}
                    onPointerCancel={holdEnd}
                    onLostPointerCapture={holdEnd}
                    onKeyDown={(ev) => {
                        if ((ev.key === ' ' || ev.key === 'Enter') && !ev.repeat) {
                            ev.preventDefault();
                            void holdStart();
                        }
                    }}
                    onKeyUp={(ev) => {
                        if (ev.key === ' ' || ev.key === 'Enter') {
                            ev.preventDefault();
                            holdEnd();
                        }
                    }}
                    onBlur={holdEnd}
                ><Icon name={'hand-index'}/> Hold to play</button>
            </Hint> :
            <Hint hint={running ? 'Stop: the notes go through their release blocks' :
                decaying ? 'The release is still playing. Click to cut it.' :
                    'Play on the PC with the UD3 firmware code. The coils stay silent.'}>
                <button
                    type={'button'}
                    className={'btn btn-sm ' + (running || decaying ? 'btn-outline-secondary' : 'btn-primary')}
                    disabled={mode === 'repeat' && chosenNote === undefined}
                    onClick={() => running ? stop() : decaying ? cut() : start()}
                >
                    <Icon name={running ? 'stop-fill' : decaying ? 'x-lg' : 'play-fill'}/>
                    {running ? ' Stop preview' : decaying ? ' Cut' : ' Start preview'}
                </button>
            </Hint>}
        <Hint hint={'All notes off: stops every note at once, also their release'}>
            <button type={'button'} className={'btn btn-outline-secondary btn-sm'} onClick={cut} disabled={!engine}>
                <Icon name={'sign-stop'}/> All notes off
            </button>
        </Hint>
        {current !== undefined && <span className={'tt-vms-preview-note'}>
            {noteName(current)}{!mapped(current) && <span className={'tt-text-warn'}> · not mapped</span>}
        </span>}
        <span className={'tt-spacer'}/>
        <Hint hint={'Ontime of the simulated coil ("pw"): the notes are scaled from it like on a real coil'}>
            <label className={'tt-vi-number'}>
                <span className={'tt-field-label'}>Ontime</span>
                <input className={'form-control form-control-sm'} type={'number'} min={0} max={1000} step={10}
                    value={ontime} onChange={(ev) => setOntime(Math.max(0, Number(ev.target.value)))}/>
                <span className={'tt-unit'}>µs</span>
            </label>
        </Hint>
        <Hint hint={'Volume on this PC'}>
            <label className={'tt-vi-number'}>
                <Icon name={'volume-up'}/>
                <input type={'range'} className={'form-range tt-vms-volume'} min={0} max={1} step={0.05} value={volume}
                    aria-label={'Preview volume'} onChange={(ev) => setVolume(Number(ev.target.value))}/>
            </label>
        </Hint>
        {error && <span className={'tt-text-warn'}>{error}</span>}
        {confirmDialog}
    </div>;
}
