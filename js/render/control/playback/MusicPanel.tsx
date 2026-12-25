import React, {useContext, useEffect, useLayoutEffect, useRef, useState} from "react";
import {MediaFileType} from "../../../common/MediaTypes";
import {DEFAULT_VOLUME, EndOfSongMode, TrackInfo} from "../../../common/MixerTypes";
import {UIConfigContext} from "../../Contexts";
import {FileUploadIPC} from "../../ipc/FileUpload";
import {Hint, Icon, ResizeHandle, useConfirm, useStoredState} from "../../TTWidgets";
import {actions} from "../Actions";
import {coilColor, coilName, coilShort} from "../CoilModel";
import {HoldButton, isKeyboardClick, useWheel} from "../Controls";
import {twinHost} from "../../preview/TwinHost";
import {MediaState} from "../../../common/IPCConstantsToRenderer";
import {barAt, bpmAt, programChangeAt} from "../../../common/SongTimeline";
import {stereoGain} from "../../../common/Stereo";
import {
    MidiFileTools,
    PresetOffer,
    sendMidiEdit,
    TrackMenuPosition,
    TrackToolsMenu,
    useMidiEditHotkeys,
    useMidiEditState,
} from "./TrackTools";
import {formatTime, isPaused, isPlaying, positionNow, ScreenModel, useTicker} from "../ScreenModel";
import {SeekBar} from "./SeekBar";
import {
    BarRuler, clampWindow, CueLine, defaultWindow, NoiseLane, NoteLane, PanBar, PanDrawLane, Playhead, TrackViewWindow,
    ZoomBar,
    zoomWindow,
} from "./TrackView";
import {isTyping} from "../MainScreen";
import {setSurfaceScrubStep, useSurfaceScroll, useSurfaceZoom} from "../SurfaceBridge";
import {LiveInputBar} from "./LivePanel";
import {isShortcut, shortcutText} from "../Shortcuts";

/** Track mute/solo, kept in the UI; the effective mute is sent to the mixer */
export interface TrackUIState {
    muted: boolean;
    solo: boolean;
}

export interface MusicPanelProps {
    model: ScreenModel;
    trackUI: Map<string, TrackUIState>;
    setTrackUI: (track: string, patch: Partial<TrackUIState>) => any;
    openVMSEditor: () => any;
}

const NARROW_WIDTH = 1200;

function useWindowWidth() {
    const [width, setWidth] = useState(window.innerWidth);
    useEffect(() => {
        const onResize = () => setWidth(window.innerWidth);
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);
    return width;
}

export function useFilePicker(): [React.ReactNode, () => any] {
    const input = useRef<HTMLInputElement>(null);
    const element = <input
        ref={input}
        type={'file'}
        multiple
        accept={'.mid,.midi,.sid,.dmp,.zip'}
        style={{display: 'none'}}
        onChange={(ev) => {
            const files = Array.from(ev.target.files || []);
            ev.target.value = '';
            if (files.length > 0) {
                FileUploadIPC.uploadFiles(files).catch((e) => console.error('Opening files', e));
            }
        }}
    />;
    return [element, () => input.current?.click()];
}

function songType(name: string) {
    const lower = name.toLowerCase();
    return lower.endsWith('.sid') || lower.endsWith('.dmp') ? 'SID' : 'MIDI';
}

export interface PlaylistLayout {
    // Shown next to the songs (pinned) or over them, opened from the List button
    pinned: boolean;
    // Pinning is only possible if the window is wide enough
    canPin: boolean;
    setPinned: (pinned: boolean) => any;
    width: number;
    setWidth: (width: number) => any;
}

export const PLAYLIST_WIDTH = 260;

interface SongDrag {
    from: number;
    to: number;
    startY: number;
    dy: number;
    // Height of a row incl. the gap to the next one
    pitch: number;
    // Moved far enough to be a drag (not a click / double-click)
    active: boolean;
    // Released, waiting for the reordered list from the main process
    settling?: boolean;
}

/**
 * A song name cut to the space it has: the full name as a hint, and it scrolls through slowly while the pointer is on
 * it (and back), so long names can be read.
 */
export function SongName(props: {name: string, className?: string, hint?: string}) {
    const outer = useRef<HTMLSpanElement>(null);
    const [shift, setShift] = useState(0);
    const measure = () => {
        const el = outer.current;
        setShift(el ? Math.max(0, el.scrollWidth - el.clientWidth) : 0);
    };
    const style = shift > 0 ? {
        '--tt-marquee-shift': `-${shift}px`,
        // About 40 px per second, plus the pauses at both ends
        animationDuration: `${(2.5 + shift / 40).toFixed(1)}s`,
    } as React.CSSProperties : undefined;
    // The size class goes on the hint's wrapper (the flex item); the marquee fills it
    return <Hint hint={props.hint ?? props.name} className={props.className}>
        <span
            ref={outer}
            className={'tt-marquee'}
            onMouseEnter={measure}
            onMouseLeave={() => setShift(0)}
        >
            <span className={shift > 0 ? 'tt-marquee-run' : undefined} style={style}>{props.name}</span>
        </span>
    </Hint>;
}

export function Playlist(props: {model: ScreenModel, openFiles: () => any, overlay?: boolean, layout?: PlaylistLayout}) {
    const {songs} = props.model;
    const {layout} = props;
    const [confirmDialog, ask] = useConfirm();
    const clearAll = async () => {
        const ok = await ask({
            body: <>
                <p>Remove all {songs.songs.length} songs from the playlist?</p>
                {isPlaying(props.model.media) && <p>The song that is playing now stops.</p>}
                <p className={'tt-note'}>The songs' settings (volumes, cue and stop points, …) are kept and come back
                    when you add them again.</p>
            </>,
            confirmLabel: 'Clear playlist',
            danger: true,
            title: 'Clear the playlist?',
        });
        if (ok) {
            actions.clearPlaylist();
        }
    };
    const [hover, setHover] = useState(-1);
    const [drag, setDrag] = useState<SongDrag>();
    const playing = isPlaying(props.model.media);
    // The list from the main process replaces the dragged order
    useEffect(() => setDrag(undefined), [songs.songs.join('\n')]);
    useEffect(() => {
        if (drag?.settling) {
            const timeout = setTimeout(() => setDrag(undefined), 600);
            return () => clearTimeout(timeout);
        }
    }, [drag?.settling]);
    // The song marked as next (up / down keys, X-Touch) scrolls into view when the marker moves
    const rows = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (songs.next >= 0) {
            rows.current?.querySelector(`[data-song="${songs.next}"]`)?.scrollIntoView({block: 'nearest'});
        }
    }, [songs.next]);
    const rowShift = (i: number) => {
        if (!drag?.active) {
            return 0;
        } else if (i === drag.from) {
            return drag.settling ? (drag.to - drag.from) * drag.pitch : drag.dy;
        } else if (drag.from < i && i <= drag.to) {
            return -drag.pitch;
        } else if (drag.to <= i && i < drag.from) {
            return drag.pitch;
        }
        return 0;
    };
    return <div
        className={'tt-playlist' + (props.overlay ? ' tt-playlist-overlay' : '')}
        style={layout ? {flexBasis: layout.width, width: layout.width} : undefined}
    >
        {confirmDialog}
        <div className={'tt-panel-head'}>
            <span className={'tt-panel-title'}>Playlist</span>
            <Hint hint={songs.shuffle ? 'Shuffle is on: the next song is picked at random (every song once before ' +
                'any repeats). Click to play in list order.' : 'Shuffle: pick the next song at random'}>
                <button
                    type={'button'}
                    className={'tt-small-btn' + (songs.shuffle ? ' tt-small-btn-on' : '')}
                    aria-label={'Shuffle'}
                    aria-pressed={songs.shuffle}
                    onClick={() => actions.setShuffle(!songs.shuffle)}
                ><Icon name={'shuffle'}/></button>
            </Hint>
            <Hint hint={'Add MIDI or SID files to the playlist, or open a show bundle (.zip)'}>
                <button type={'button'} className={'tt-small-btn'} aria-label={'Add songs'} onClick={props.openFiles}>
                    <Icon name={'folder2-open'}/>
                </button>
            </Hint>
            <Hint hint={'Save the playlist as a show bundle (.zip): all songs, their order and their settings ' +
                '(volumes, mutes, sound presets, pan) in one file'}>
                <button
                    type={'button'}
                    className={'tt-small-btn'}
                    aria-label={'Save show bundle'}
                    disabled={songs.songs.length === 0}
                    onClick={actions.saveShow}
                ><Icon name={'save'}/></button>
            </Hint>
            <Hint hint={'Clear the playlist: remove all songs (asks first)'}>
                <button
                    type={'button'}
                    className={'tt-small-btn'}
                    aria-label={'Clear playlist'}
                    disabled={songs.songs.length === 0 || props.model.showMode}
                    onClick={clearAll}
                ><Icon name={'x-circle'}/></button>
            </Hint>
            {layout?.canPin && <Hint hint={layout.pinned ?
                'Unpin: hide the playlist to make room for the tracks. The List button on the left opens it again.' :
                'Pin the playlist next to the tracks'}>
                <button
                    type={'button'}
                    className={'tt-small-btn'}
                    aria-label={layout.pinned ? 'Unpin the playlist' : 'Pin the playlist'}
                    onClick={() => layout.setPinned(!layout.pinned)}
                ><Icon name={layout.pinned ? 'pin-angle-fill' : 'pin-angle'}/></button>
            </Hint>}
        </div>
        <div ref={rows} className={'tt-playlist-rows' + (drag?.active ? ' tt-playlist-dragging' : '')}>
            {songs.songs.length === 0 && <div className={'tt-empty-note'}>
                The playlist is empty.<br/>Use the open icon or the Open button.
            </div>}
            {songs.songs.map((name, i) => {
                const current = i === songs.current;
                // What Enter / skip loads (and the end of the song, depending on the setting below)
                const next = i === songs.next && !current;
                const dragged = drag?.active && drag.from === i;
                const showTools = hover === i && !drag?.active;
                const shift = rowShift(i);
                return <div
                    key={i + name}
                    data-song={i}
                    className={'tt-song' + (current ? ' tt-song-current' : '') + (next ? ' tt-song-next' : '') +
                        (dragged ? ' tt-song-dragged' : '')}
                    style={shift ? {transform: `translateY(${shift}px)`} : undefined}
                    onMouseEnter={() => setHover(i)}
                    onMouseLeave={() => setHover(-1)}
                    onDoubleClick={() => actions.loadSong(i)}
                    onPointerDown={(ev) => {
                        if (ev.button !== 0 || (ev.target as Element).closest('.tt-song-delete-wrap')) {
                            return;
                        }
                        ev.currentTarget.setPointerCapture(ev.pointerId);
                        const style = getComputedStyle(ev.currentTarget);
                        const pitch = ev.currentTarget.offsetHeight + parseFloat(style.marginBottom || '0');
                        setDrag({active: false, dy: 0, from: i, pitch, startY: ev.clientY, to: i});
                    }}
                    onPointerMove={(ev) => {
                        if (!drag || drag.settling || drag.from !== i) {
                            return;
                        }
                        if (!(ev.buttons & 1)) {
                            // Released without a pointerup reaching the row
                            setDrag(undefined);
                            return;
                        }
                        const dy = ev.clientY - drag.startY;
                        const active = drag.active || Math.abs(dy) > 4;
                        const to = Math.max(0, Math.min(songs.songs.length - 1, drag.from + Math.round(dy / drag.pitch)));
                        setDrag({...drag, active, dy, to});
                    }}
                    onPointerUp={() => {
                        if (drag?.active && drag.to !== drag.from) {
                            actions.moveSong(drag.from, drag.to);
                            setDrag({...drag, settling: true});
                        } else if (!drag?.settling) {
                            if (drag && !drag.active && drag.from === i) {
                                // A plain click marks the song as NEXT
                                const base = songs.next >= 0 ? songs.next : songs.current;
                                if (i !== base) {
                                    actions.stepSong(i - base);
                                }
                            }
                            setDrag(undefined);
                        }
                    }}
                    onPointerCancel={() => setDrag(undefined)}
                >
                    <span className={'tt-song-no'}>
                        {showTools || dragged ? <Icon name={'grip-horizontal'}/> : i + 1}
                    </span>
                    <span className={'tt-type-tag' + (songType(name) === 'SID' ? ' tt-type-sid' : '')}>
                        {songType(name)}
                    </span>
                    <SongName name={name} className={'tt-song-name'}
                        hint={`${name} · Click: mark as next, double-click: load, drag: reorder`}/>
                    {(current || next) && <span className={'tt-song-tag' + (current ? ' tt-song-tag-current' : '')}>
                        {current ? (playing ? 'PLAYING' : 'LOADED') : 'NEXT'}
                    </span>}
                    {showTools && !props.model.showMode && <span className={'tt-song-delete-wrap'}>
                        <HoldButton
                            holdMs={1500}
                            className={'tt-song-delete'}
                            label={'Remove song'}
                            hint={'Hold for 1.5 seconds to remove this song from the playlist'}
                            onTooShort={() => props.model.flash('Hold the delete button for 1.5 seconds')}
                            onComplete={() => actions.removeSong(i)}
                        ><Icon name={'trash'}/></HoldButton>
                    </span>}
                </div>;
            })}
        </div>
        <div className={'tt-playlist-foot'}>
            <label className={'tt-field-label'} htmlFor={'tt-end-mode'}>At the end of a song</label>
            <select
                id={'tt-end-mode'}
                className={'form-select form-select-sm'}
                value={songs.endMode}
                onChange={(ev) => actions.setEndMode(ev.target.value as EndOfSongMode)}
            >
                <option value={'none'}>No auto advance</option>
                <option value={'load'}>Autoload next song</option>
                <option value={'play'}>Autoload and play next song</option>
            </select>
        </div>
        {layout && !props.overlay && <ResizeHandle
            className={'tt-playlist-resize'}
            width={layout.width}
            setWidth={layout.setWidth}
            min={190}
            max={560}
            defaultWidth={PLAYLIST_WIDTH}
            label={'Drag to change the width of the playlist'}
        />}
    </div>;
}

/** Play / Pause: pauses while playing (MIDI), otherwise starts or continues */
export function PlayPauseButton(props: {media: MediaState, className?: string}) {
    const {media} = props;
    const playing = isPlaying(media);
    if (playing && media.canPause) {
        return <Hint hint={`Pause (${shortcutText('playPause')}): the coils stop, Play continues from here.`}>
            <button
                type={'button'}
                className={'tt-transport-btn tt-transport-play ' + (props.className || '')}
                aria-label={'Pause'}
                onClick={actions.pauseMedia}
            ><Icon name={'pause-fill'}/></button>
        </Hint>;
    }
    return <Hint hint={isPaused(media) ? `Continue from the paused position (${shortcutText('playPause')})` :
        `Play (${shortcutText('playPause')})`}>
        <button
            type={'button'}
            className={'tt-transport-btn tt-transport-play ' + (props.className || '')}
            aria-label={isPaused(media) ? 'Continue' : 'Play'}
            disabled={playing || media.type === MediaFileType.none}
            onClick={(ev) => !isKeyboardClick(ev) && actions.startMedia()}
        ><Icon name={'play-fill'}/></button>
    </Hint>;
}

/**
 * Cue point: the song goes back there when it is loaded or stopped (Stop twice: the real start). Sets the cue at the
 * current position; at the cue point itself it removes it. Also key I, and Marker + Play on the X-Touch.
 */
function CueButton(props: {media: MediaState, position: number | undefined}) {
    const {media, position} = props;
    const cue = media.cueMs;
    const atCue = cue !== undefined && position !== undefined && Math.abs(position - cue) < 1;
    const hint = (!media.canSeek ? 'Cue points need a song that can jump around in (MIDI and SID files)' :
        atCue ? `Remove the cue point at ${formatTime(cue)}` :
            cue !== undefined ? `Move the cue point (now at ${formatTime(cue)}) to the current position. Loading and ` +
                'stopping the song go to the cue point, Stop twice to the real start.' :
                'Set a cue point at the current position: loading and stopping the song go there, Stop twice to the ' +
                'real start.') + ` (key ${shortcutText('cue')})`;
    return <Hint hint={hint}>
        <button
            type={'button'}
            className={'tt-transport-btn' + (cue !== undefined ? ' tt-transport-on' : '')}
            aria-label={atCue ? 'Remove cue point' : 'Set cue point'}
            aria-pressed={cue !== undefined}
            disabled={!media.canSeek || position === undefined}
            onClick={() => actions.setCue(atCue ? undefined : position)}
        ><Icon name={cue !== undefined ? 'bookmark-fill' : 'bookmark'}/></button>
    </Hint>;
}

/**
 * Stop point: playback ends there as if the song were over (MIDI and SID). Sets it at the current position; at the stop
 * point itself it removes it. Also key O, and Marker + Stop on the X-Touch.
 */
function StopPointButton(props: {media: MediaState, position: number | undefined}) {
    const {media, position} = props;
    const stop = media.stopMs;
    const atStop = stop !== undefined && position !== undefined && Math.abs(position - stop) < 1;
    const usable = media.type !== MediaFileType.none && position !== undefined && position > 0;
    const hint = (atStop ? `Remove the stop point at ${formatTime(stop)}` :
        !usable ? (stop !== undefined ? `Stop point at ${formatTime(stop)}. Go to a position (or play to it) to ` +
            'move it there.' : 'Stop point: play to (or jump to) where the song should end, then click here') :
            stop !== undefined ? `Move the stop point (now at ${formatTime(stop)}) to the current position` :
                'Set a stop point at the current position: playback ends there as if the song were over') +
            ` (key ${shortcutText('stopPoint')})`;
    return <Hint hint={hint}>
        <button
            type={'button'}
            className={'tt-transport-btn' + (stop !== undefined ? ' tt-transport-on' : '')}
            aria-label={atStop ? 'Remove stop point' : 'Set stop point'}
            aria-pressed={stop !== undefined}
            disabled={!usable && !atStop}
            onClick={() => actions.setStopPoint(atStop ? undefined : position)}
        ><Icon name={stop !== undefined ? 'sign-stop-fill' : 'sign-stop'}/></button>
    </Hint>;
}

function Transport(props: {model: ScreenModel}) {
    const {media, songs, timeline} = props.model;
    const playing = isPlaying(media);
    const active = playing || isPaused(media);
    useTicker(playing);
    const position = positionNow(media);
    const sid = media.type === MediaFileType.sid_dmp || media.type === MediaFileType.sid_emulated;
    const bar = timeline && !timeline.timeBased && position !== undefined ? barAt(timeline, position) : undefined;
    const bpm = timeline && position !== undefined ? bpmAt(timeline, position) : undefined;
    return <div className={'tt-transport'}>
        <Hint hint={media.canSeek ? `Back to the start of the song (${shortcutText('toStart')}). ${shortcutText('back5')} / ` +
            `${shortcutText('forward5')}: 5 s back / forward.` :
            (playing ? 'Restart the song from the beginning' : 'Songs always start from the beginning')}>
            <button
                type={'button'}
                className={'tt-transport-btn'}
                aria-label={'Back to start'}
                disabled={media.canSeek ? !position : !playing}
                onClick={(ev) => {
                    if (isKeyboardClick(ev)) {
                        return;
                    } else if (media.canSeek) {
                        actions.seekMedia(0);
                    } else {
                        actions.stopMedia();
                        actions.startMedia();
                    }
                }}
            ><Icon name={'skip-start-fill'}/></button>
        </Hint>
        <PlayPauseButton media={media}/>
        <Hint hint={media.cueMs !== undefined ?
            'Stop: back to the cue point, from anywhere. At the cue point: to the real start.' : 'Stop'}>
            <button
                type={'button'}
                className={'tt-transport-btn'}
                aria-label={'Stop'}
                disabled={!active && !(media.canSeek && (position || media.cueMs !== undefined))}
                onClick={actions.stopMedia}
            ><Icon name={'stop-fill'}/></button>
        </Hint>
        <CueButton media={media} position={position}/>
        <StopPointButton media={media} position={position}/>
        <Hint hint={(songs.loop ? 'Loop is on: the song starts again when it ends' :
            'Loop: play the song again when it ends') + ` (key ${shortcutText('loop')})`}>
            <button
                type={'button'}
                className={'tt-transport-btn' + (songs.loop ? ' tt-transport-on' : '')}
                aria-label={'Loop'}
                aria-pressed={songs.loop}
                onClick={() => actions.setLoop(!songs.loop)}
            ><Icon name={'repeat'}/></button>
        </Hint>
        <div className={'tt-time'}>{formatTime(position)}</div>
        {media.type === MediaFileType.midi && !props.model.showMode && <MidiFileTools/>}
        <div className={'tt-time-info'}>
            <div>
                / {formatTime(media.durationMs)}{media.durationOpenEnded && <Hint hint={'The tune was still ' +
                    'playing at the end of the preview scan (it probably loops): it may go on longer'}>
                    <span>+</span>
                </Hint>}
                {bar !== undefined && <span className={'tt-time-bar'}>
                    {' · '}Bar <span className={'tt-mono'}>{bar}</span>
                    {' · '}<span className={'tt-mono'}>{Math.round(bpm)}</span> BPM
                </span>}
                {isPaused(media) && <span className={'tt-paused-tag'}>Paused</span>}
            </div>
            <SongName className={'tt-song-title'} name={`${sid ? 'SID' : 'MIDI'} · ${media.title}`}/>
        </div>
        <PcChip model={props.model}/>
        <SeekBar media={media}/>
    </div>;
}

/** Drag up/down to change, double-click resets */
function Knob(props: {
    value: number, defaultValue: number, onChange: (v: number) => any, label: string, hint: string,
    allowReset?: (current: number, target: number) => boolean,
    // Range (default 0..100) and how the value is shown
    min?: number, max?: number, format?: (v: number) => string,
}) {
    const drag = useRef<{y: number, value: number}>(undefined);
    const min = props.min ?? 0;
    const max = props.max ?? 100;
    const clampValue = (v: number) => Math.round(Math.min(max, Math.max(min, v)));
    const wheelRef = useWheel({max, min, onChange: props.onChange, value: props.value});
    const angle = -135 + (props.value - min) / (max - min) * 270;
    return <Hint hint={props.hint}>
        <div
            ref={wheelRef}
            className={'tt-knob'}
            role={'slider'}
            tabIndex={0}
            aria-label={props.label}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={props.value}
            aria-valuetext={props.format?.(props.value)}
            onPointerDown={(ev) => {
                if (ev.button !== 0) {
                    return;
                }
                ev.preventDefault();
                (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
                drag.current = {value: props.value, y: ev.clientY};
            }}
            onPointerMove={(ev) => {
                if (drag.current && !(ev.buttons & 1)) {
                    drag.current = undefined;
                } else if (drag.current) {
                    const v = drag.current.value + (drag.current.y - ev.clientY) / 120 * (max - min);
                    props.onChange(clampValue(v));
                }
            }}
            onPointerUp={() => drag.current = undefined}
            onPointerCancel={() => drag.current = undefined}
            onLostPointerCapture={() => drag.current = undefined}
            onDoubleClick={() => (props.allowReset?.(props.value, props.defaultValue) ?? true) &&
                props.onChange(props.defaultValue)}
            onKeyDown={(ev) => {
                const step = ev.shiftKey ? 10 : 1;
                if (ev.key === 'ArrowUp' || ev.key === 'ArrowRight') {
                    props.onChange(clampValue(props.value + step));
                } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowLeft') {
                    props.onChange(clampValue(props.value - step));
                }
            }}
        >
            <svg width={26} height={26} viewBox={'0 0 26 26'} aria-hidden={true}>
                <circle cx={13} cy={13} r={10} className={'tt-knob-body'}/>
                <path d={'M13 13V5'} className={'tt-knob-needle'} transform={`rotate(${angle} 13 13)`}/>
            </svg>
            <span className={'tt-knob-value'}>{props.format ? props.format(props.value) : props.value.toFixed(0)}</span>
        </div>
    </Hint>;
}

/** Headphones: the track plays on the PC, through the simulated coils it is routed to */
function ListenButton(props: {model: ScreenModel, track: TrackInfo, isSid: boolean, routed: boolean}) {
    const {model, track} = props;
    const channel = typeof track.id === 'number' ? track.id : undefined;
    const on = channel !== undefined && model.preview.sync.listen.includes(channel);
    const problem = (() => {
        if (props.isSid || channel === undefined) {
            return 'SID tracks can\'t be listened to on the PC yet';
        } else if (!model.preview.available) {
            return 'Not available: the PC preview engine is not built yet ("npm run build-preview")';
        } else if (!props.routed) {
            return 'Route the track to a coil first: it plays through the simulated coils it is routed to';
        }
        return undefined;
    })();
    const hint = on ?
        'Listening on the PC. Click to stop.' :
        problem || 'Listen on the PC: only the listened tracks play there, simulated with the settings of the coils ' +
            'they are routed to, even if muted or not soloed. Doesn\'t change what the coils play.';
    return <Hint hint={hint}>
        <button
            type={'button'}
            className={'tt-mini' + (on ? ' tt-mini-preview' : '')}
            aria-label={'Listen on the PC'}
            aria-pressed={on}
            disabled={!on && !!problem}
            onClick={() => actions.setListen(channel, !on)}
        ><Icon name={'headphones'}/></button>
    </Hint>;
}

/** What plays on the PC right now, with the PC volume */
function PcChip(props: {model: ScreenModel}) {
    const {model} = props;
    const {sync, pcVolume} = model.preview;
    const tracks = model.mixer.tracks.filter((t) => typeof t.id === 'number' && sync.listen.includes(t.id));
    const coils = model.coils.filter((c) => sync.coils.includes(c.id));
    if (tracks.length === 0 && coils.length === 0) {
        return null;
    }
    const names = tracks.length > 0 ? tracks.map((t) => t.name) : coils.map((c) => coilName(c) + ' (preview)');
    return <span className={'tt-pc-chip'}>
        <Icon name={'headphones'}/>
        <Hint hint={tracks.length > 0 ?
            'Tracks being listened to on the PC' :
            'Coils in preview: they play on the PC and do not fire'}>
            <span className={'tt-pc-chip-names'}>PC: {names.join(', ')}</span>
        </Hint>
        <Hint hint={`Volume on the PC: ${Math.round(pcVolume * 100)} %`}>
            <input
                type={'range'}
                className={'form-range tt-pc-volume'}
                aria-label={'Volume on the PC'}
                min={0}
                max={1}
                step={0.01}
                value={pcVolume}
                onChange={(ev) => twinHost.setPcVolume(Number(ev.target.value))}
            />
        </Hint>
        {tracks.length > 0 && <Hint hint={'Stop listening to all tracks'}>
            <button
                type={'button'}
                className={'tt-chip-btn'}
                aria-label={'Stop listening'}
                onClick={() => tracks.forEach((t) => actions.setListen(t.id as number, false))}
            ><Icon name={'x-lg'}/></button>
        </Hint>}
    </span>;
}

// Tracks (song title and channel) whose file pan changes the user agreed to overwrite with the knob: asked once each
const panOverwriteConfirmed = new Set<string>();
// The question is open (the knob keeps sending values while it is dragged)
let panQuestionOpen = false;

function TrackRow(props: MusicPanelProps & {track: TrackInfo, isSid: boolean, view?: TrackViewWindow}) {
    const {track, model} = props;
    const config = useContext(UIConfigContext);
    const key = String(track.id);
    const ui = props.trackUI.get(key) || {muted: false, solo: false};
    const anySolo = [...props.trackUI.values()].some((t) => t.solo);
    const audible = !ui.muted && (!anySolo || ui.solo);
    const noise = track.id === 'sidSpecial';
    const routedCoils = noise ? [] : model.coils.filter((c) => !(track.perCoil[c.id] || DEFAULT_VOLUME).muted);
    const programs = config?.midiPrograms || [];
    const live = model.mode === 'live';
    // Track tools and program changes: MIDI songs only
    const midiChannel = !props.isSid && !live && typeof track.id === 'number' ? track.id : undefined;
    // Track tools menu (right-click), and the program at the play position (program changes after the start)
    const [menu, setMenu] = useState<TrackMenuPosition>();
    const editState = useMidiEditState();
    const stopped = !isPlaying(model.media) && !isPaused(model.media);
    const activeChange = midiChannel !== undefined ?
        programChangeAt(model.timeline, midiChannel, positionNow(model.media) ?? 0) : undefined;
    const programChanges = midiChannel !== undefined ? model.timeline?.programs?.[midiChannel]?.length ?? 0 : 0;
    // The file changes this track's pan during the song (bar under its notes); the knob replaces those changes
    const panChanges = midiChannel !== undefined ? (model.timeline?.pans?.[midiChannel]?.length ?? 1) - 1 : 0;
    const [panConfirm, askPan] = useConfirm();
    // Drawing the pan on the lane; "Record pan" armed (the knob's movements go into the file while playing)
    const [drawPan, setDrawPan] = useState(false);
    const panArmed = midiChannel !== undefined && editState.panRecord.includes(midiChannel);
    const setPan = (value: number) => {
        const key = `${model.media.title}:${midiChannel}`;
        if (panChanges === 0 || panArmed || panOverwriteConfirmed.has(key)) {
            actions.setPan(track.id as number, value);
        } else if (!panQuestionOpen) {
            panQuestionOpen = true;
            askPan({
                body: <>
                    <p>{track.name} changes its pan {panChanges} time{panChanges === 1 ? '' : 's'} in the file (the
                        coloured bar under its notes: blue left, orange right).</p>
                    <p>Turning the knob replaces all of them with one fixed pan for the whole song.</p>
                </>,
                confirmLabel: 'Overwrite the pan changes',
                title: 'Overwrite all existing pan data?',
            }).then((ok) => {
                panQuestionOpen = false;
                if (ok) {
                    panOverwriteConfirmed.add(key);
                    actions.setPan(track.id as number, value);
                }
            });
        }
    };
    // How loud each coil that plays this track plays it at the knob's pan (the UD3's stereo placement, Stereo.ts)
    const panLevels = routedCoils.filter((c) => c.stereo !== undefined).map((c) => `${coilName(c)} ` +
        (c.stereo ? `${Math.round(stereoGain(track.pan ?? 64, c.stereo) * 100)} %` : '100 % (no stereo settings)'));
    const shownProgram = activeChange ? activeChange.program : track.program;
    // A MIDI song: the program in effect at the play position (the file's program change there, also while playing,
    // else the program at the start; main/midi/MidiEdits.ts changeTrackProgram)
    const pickProgram = (program: number) => {
        if (midiChannel === undefined) {
            actions.setProgram(track.id as number, program);
        } else {
            sendMidiEdit({channel: midiChannel, kind: 'trackProgram', program});
        }
    };
    const programHint = live ? 'Sound preset (VMS program) for this channel: "Externally selected" plays the ' +
        'program the MIDI input chooses, a preset replaces the input\'s program changes' :
        programChanges === 0 ? 'Sound preset (VMS program) for this track' +
            (shownProgram === undefined ? '. Default: the program the file chooses at its start; without one, the ' +
                'coil keeps the program this channel had last.' : '') :
        `Sound preset (VMS program). This track also changes its program ${programChanges} time` +
        `${programChanges === 1 ? '' : 's'} in the file (marked P… on its lane): the list shows and changes the ` +
        (activeChange ? `program change at ${formatTime(activeChange.ms)}, the one at the play position.` :
            'program at the start, before the first change.') + ' Also while the song plays: the coils switch at ' +
        'once, the other program changes stay as they are. Right-click the track to add or remove program changes.';
    const openMenu = (ev: React.MouseEvent) => {
        if (midiChannel === undefined || model.showMode) {
            return;
        }
        ev.preventDefault();
        const canvas = (ev.target as Element).closest?.('.tt-lane');
        let atMs: number | undefined;
        let pxPerMs: number | undefined;
        if (canvas && props.view) {
            const rect = canvas.getBoundingClientRect();
            pxPerMs = rect.width / props.view.lengthMs;
            atMs = props.view.startMs + (ev.clientX - rect.left) / pxPerMs;
        }
        setMenu({atMs, channel: midiChannel, pxPerMs, x: ev.clientX, y: ev.clientY});
    };
    const lane = drawPan && midiChannel !== undefined && props.view && model.timeline ? <PanDrawLane
        timeline={model.timeline}
        channel={midiChannel}
        view={props.view}
        filePan={track.pan ?? 64}
        enabled={stopped && !model.showMode}
        onDrawn={(fromMs, toMs, points) => sendMidiEdit({channel: midiChannel, fromMs, kind: 'panRange', points, toMs})}
    /> : props.view && model.timeline && typeof track.id === 'number' ? (() => {
        const notes = <NoteLane
            timeline={model.timeline}
            channel={track.id}
            view={props.view}
            colors={routedCoils.slice(0, 2).map((c) => coilColor(c.index))}
        />;
        // Pan changes: a bar of its own under the notes
        return panChanges > 0 ? <div className={'tt-lane-stack'}>
            {notes}
            <PanBar timeline={model.timeline} channel={track.id} view={props.view}/>
        </div> : notes;
    })() : noise && props.view && model.timeline ? <NoiseLane
        timeline={model.timeline}
        view={props.view}
        dim={track.volume.volumePercent === 0}
    /> : undefined;
    return <div className={'tt-track' + (audible || noise ? '' : ' tt-track-silent') + (lane ? ' tt-track-with-lane' : '') +
        (menu ? ' tt-track-menu-open' : '')} onContextMenu={openMenu}>
        {menu && <TrackToolsMenu model={model} at={menu} pxPerMs={menu.pxPerMs} currentProgram={shownProgram}
            startGlide={track.glide ?? 0} glideCoils={routedCoils.length > 0 ? routedCoils : model.coils}
            close={() => setMenu(undefined)} onDrawPan={() => setDrawPan(true)}/>}
        <div className={'tt-track-main'}>
        <div className={'tt-track-buttons'}>
            <Hint hint={noise ? 'The noise channel can only be turned down (Hypervoice has its own row below)' :
                'Mute this track'}>
                <button
                    type={'button'}
                    className={'tt-mini' + (ui.muted ? ' tt-mini-warn' : '')}
                    aria-label={'Mute track'}
                    aria-pressed={ui.muted}
                    disabled={noise}
                    onClick={() => props.setTrackUI(key, {muted: !ui.muted})}
                >M</button>
            </Hint>
            <Hint hint={noise ? 'The noise channel can not be soloed' : 'Solo: only soloed tracks play'}>
                <button
                    type={'button'}
                    className={'tt-mini' + (ui.solo ? ' tt-mini-accent' : '')}
                    aria-label={'Solo track'}
                    aria-pressed={ui.solo}
                    disabled={noise}
                    onClick={() => props.setTrackUI(key, {solo: !ui.solo})}
                >S</button>
            </Hint>
            <ListenButton model={model} track={track} isSid={props.isSid} routed={routedCoils.length > 0}/>
        </div>
        <div className={'tt-track-info'}>
            <div className={'tt-track-line'}>
                <span className={'tt-track-name'} title={track.name}>{track.name}</span>
                {!noise && !live && <span className={'tt-track-sub'}>
                    {props.isSid ? 'SID voice' : `Channel ${(track.id as number) + 1}`}
                </span>}
                {panArmed && <Hint hint={'Record pan is on: while the song plays, turning this track\'s Pan knob ' +
                    '(or its X-Touch encoder) is recorded into the file, written when you stop. Click to switch it off.'}>
                    <button type={'button'} className={'tt-track-flag tt-track-flag-rec'}
                        onClick={() => sendMidiEdit({channel: midiChannel, kind: 'panRecord', on: false})}>
                        <Icon name={'record-fill'}/> Rec pan
                    </button>
                </Hint>}
                {drawPan && <Hint hint={'Drag over the tall lane to draw the pan (top left, centre line, bottom ' +
                    'right; it snaps to steps). Only while the song is stopped. Click to finish drawing.'}>
                    <button type={'button'} className={'tt-track-flag tt-track-flag-draw'}
                        onClick={() => setDrawPan(false)}>
                        <Icon name={'pencil'}/> Done drawing
                    </button>
                </Hint>}
                {panChanges > 0 && !drawPan && <Hint hint={`The file changes this track's pan ${panChanges} time` +
                    `${panChanges === 1 ? '' : 's'} during the song: the bar under its notes shows it (blue left, ` +
                    'grey centre, orange right). Turning the Pan knob replaces them with one fixed pan.'}>
                    <span className={'tt-track-flag'}>Pan changes</span>
                </Hint>}
                {midiChannel !== undefined && editState.sustainOff.includes(midiChannel) &&
                    <Hint hint={'The sustain pedal of this track is ignored (right-click the track to change it)'}>
                        <span className={'tt-track-flag'}>No sustain</span>
                    </Hint>}
                {noise && <span className={'tt-track-sub'}>not a real channel, applies to all voices</span>}
                {!props.isSid && programs.length > 0 && <Hint hint={programHint}>
                    <select
                        className={'form-select form-select-sm tt-program' + (activeChange ? ' tt-program-changed' : '')}
                        aria-label={'Sound preset'}
                        value={shownProgram ?? ''}
                        onChange={(ev) => ev.target.value === '' ? actions.setProgram(track.id as number, -1) :
                            pickProgram(Number(ev.target.value))}
                    >
                        {(live || shownProgram === undefined) &&
                            <option value={''}>{live ? 'Externally selected' : 'Default'}</option>}
                        {programs.map((name, i) => <option key={i} value={i}>{i + 1} · {name}</option>)}
                        {/* A program change of the file beyond the loaded presets: Teslaterm sends preset 1 instead
                            (MidiRedirector) */}
                        {shownProgram !== undefined && shownProgram >= programs.length &&
                            <option value={shownProgram}>
                                {shownProgram + 1} · not a loaded preset (plays preset 1)
                            </option>}
                    </select>
                </Hint>}
            </div>
            {!noise && <CoilRouting model={model} track={track}/>}
        </div>
        {!props.isSid && <Knob
            value={(track.pan ?? 64) - 64}
            defaultValue={0}
            min={-64}
            max={63}
            label={'Pan'}
            format={(v) => v === 0 ? 'C' : (v < 0 ? 'L' : 'R') + Math.abs(v)}
            hint={'Pan (MIDI CC 10, from the file). Each UD3 plays the pan against its stereo position' +
                (panLevels.length ? `; at this pan: ${panLevels.join(', ')}` : '') +
                '. Drag up or down, double-click centres it.'}
            onChange={(v) => setPan(v + 64)}
        />}
        {panConfirm}
        <Knob
            value={track.volume.volumePercent}
            defaultValue={100}
            label={'Track volume'}
            allowReset={model.allowReset}
            hint={noise ? 'Noise volume. Double-click resets.' : 'Track volume (from the file). Drag up or down, ' +
                'double-click resets to 100.'}
            onChange={(v) => actions.setVolume({channel: track.id}, {volumePercent: v})}
        />
        </div>
        {lane}
    </div>;
}

/**
 * The coils a track plays on (with more than one coil connected): a chip per coil, filled when the track plays on it;
 * click a chip to switch that coil on or off. Also for SID voices and Hypervoice. Not playing on a coil = muted on it.
 */
function CoilRouting(props: {model: ScreenModel, track: TrackInfo, what?: string}) {
    const {model, track} = props;
    if (model.coils.length < 2) {
        return null;
    }
    const routedCoils = model.coils.filter((c) => !(track.perCoil[c.id] || DEFAULT_VOLUME).muted);
    return <div className={'tt-track-line'}>
        {model.coils.map((coil) => {
            const on = routedCoils.includes(coil);
            const status = model.status(coil).ready ? '' : ` (${model.status(coil).label})`;
            return <Hint key={coil.id} hint={(on ? `${props.what ?? 'Plays'} on ${coilName(coil)}. Click to stop that.` :
                `Not on ${coilName(coil)}. Click to ${props.what ? 'switch it on there' : 'play it there'}.`) + status}>
                <button
                    type={'button'}
                    className={'tt-coil-chip tt-coil-toggle' + (on ? '' : ' tt-coil-toggle-off')}
                    style={on ? {background: coilColor(coil.index)} : {borderColor: coilColor(coil.index)}}
                    aria-pressed={on}
                    aria-label={`${coilName(coil)}: ${on ? 'on' : 'off'}`}
                    onClick={() => actions.setVolume({coil: coil.id, channel: track.id}, {muted: on})}
                >{coilShort(coil, model.coils)}</button>
            </Hint>;
        })}
        {routedCoils.length === 0 && <span className={'tt-pill-note'}>{props.what ? 'on no coil' : 'plays on no coil'}</span>}
    </div>;
}

/**
 * SID songs: Hypervoice as a channel of its own (lets a coil play more than one SID voice at once). Mute = Hypervoice
 * off; per coil with the coil selector. It is the "muted" part of the SID's special channel (the volume is the noise).
 */
function HypervoiceRow(props: {model: ScreenModel, track: TrackInfo}) {
    const {model, track} = props;
    const off = track.volume.muted;
    return <div className={'tt-track' + (off ? ' tt-track-silent' : '')}>
        <div className={'tt-track-main'}>
            <div className={'tt-track-buttons'}>
                <Hint hint={off ? 'Hypervoice is off: each coil plays one SID voice at a time. Click to switch it on.' :
                    'Mute Hypervoice: each coil then plays only one SID voice at a time'}>
                    <button
                        type={'button'}
                        className={'tt-mini' + (off ? ' tt-mini-warn' : '')}
                        aria-label={'Mute Hypervoice'}
                        aria-pressed={off}
                        onClick={() => actions.setVolume({channel: 'sidSpecial'}, {muted: !off})}
                    >M</button>
                </Hint>
            </div>
            <div className={'tt-track-info'}>
                <div className={'tt-track-line'}>
                    <span className={'tt-track-name'}>Hypervoice</span>
                    <span className={'tt-track-sub'}>{off ? 'off' : 'more than one SID voice per coil'}</span>
                </div>
                <CoilRouting model={model} track={track} what={'Hypervoice is on'}/>
            </div>
        </div>
    </div>;
}

// Jog wheel zoom (Scrub held): the visible length changes by this factor per tick
const JOG_ZOOM_PER_TICK = 1.08;

// The note lanes need at least this much width for the whole track list
const MIN_WIDTH_FOR_LANES = 720;
// Default width of the track names, channels, presets and knobs next to the lanes
const TRACK_HEAD_WIDTH = 470;

function useElementWidth(ref: React.RefObject<HTMLElement>) {
    const [width, setWidth] = useState(0);
    useLayoutEffect(() => {
        if (!ref.current) {
            return;
        }
        const observer = new ResizeObserver(() => setWidth(ref.current?.clientWidth || 0));
        observer.observe(ref.current);
        return () => observer.disconnect();
    }, []);
    return width;
}

function TrackList(props: MusicPanelProps) {
    const {model} = props;
    // Live mode: the input's 16 MIDI channels, without note lanes
    const live = model.mode === 'live';
    const isSid = !live && (model.media.type === MediaFileType.sid_dmp ||
        model.media.type === MediaFileType.sid_emulated);
    const sidSettings = model.mixer.tracks.find((t) => t.id === 'sidSpecial')?.volume;
    const sidInfo = model.media.sidInfo;
    const container = useRef<HTMLDivElement>(null);
    const ruler = useRef<HTMLDivElement>(null);
    const width = useElementWidth(container);
    // SID songs get their notes from a run through the emulator (main/sid/SidPreview.ts), once it is done
    const timeline = model.timeline;
    const [view, setView] = useState<TrackViewWindow>(() => defaultWindow(timeline));
    useEffect(() => setView(defaultWindow(timeline)), [timeline]);
    const lanes = !live && !!timeline && timeline.durationMs > 0 && width >= MIN_WIDTH_FOR_LANES;
    // X-Touch jog wheel (Scrub off): scrolls the lanes, 1/32 of the visible part per tick
    useSurfaceScroll((ticks) => setView((old) => clampWindow(timeline, {
        lengthMs: old.lengthMs, startMs: old.startMs + ticks * old.lengthMs / 32,
    })), lanes);
    // Jog wheel while Scrub is held: zooms (clockwise = in), around the play position if it is visible
    useSurfaceZoom((ticks) => setView((old) => {
        const position = positionNow(model.media);
        const center = position !== undefined && position >= old.startMs && position <= old.startMs + old.lengthMs ?
            position : undefined;
        return zoomWindow(timeline, old, Math.pow(JOG_ZOOM_PER_TICK, -ticks), center);
    }), lanes);
    // Scrubbing with the jog wheel moves by a step that fits the zoom (250 ms per tick at the default zoom)
    useEffect(() => {
        const defaultLength = defaultWindow(timeline).lengthMs;
        setSurfaceScrubStep(lanes && defaultLength > 0 ? 250 * view.lengthMs / defaultLength : 0);
    }, [lanes, view.lengthMs, timeline]);
    const [headWidth, setHeadWidth] = useStoredState('tt.tracks.headWidth', TRACK_HEAD_WIDTH);
    // Clicking or dragging over the lanes moves the song position (only while not playing; no sound)
    const playing = isPlaying(model.media);
    const canScrub = lanes && !!model.media.canSeek && !playing;
    const [scrubMs, setScrubMs] = useState<number>();
    const lastSeek = useRef(0);
    const timeAt = (clientX: number) => {
        const rect = ruler.current.getBoundingClientRect();
        const ms = view.startMs + (clientX - rect.left) / rect.width * view.lengthMs;
        return Math.max(0, Math.min(timeline.durationMs, ms));
    };
    const scrubTo = (clientX: number, final: boolean) => {
        const ms = timeAt(clientX);
        setScrubMs(final ? undefined : ms);
        if (final || Date.now() - lastSeek.current > 60) {
            lastSeek.current = Date.now();
            actions.seekMedia(ms);
        }
    };
    useEffect(() => {
        if (playing) {
            setScrubMs(undefined);
        }
    }, [playing]);
    // Mouse wheel over the lanes scrolls through the song, Ctrl + wheel zooms (around the pointer); + / - zoom too
    const latest = useRef({timeline, view});
    latest.current = {timeline, view};
    useEffect(() => {
        const element = container.current;
        if (!lanes || !element) {
            return;
        }
        const onWheel = (ev: WheelEvent) => {
            const target = ev.target as Element;
            const {timeline: tl, view: v} = latest.current;
            if (!target.closest?.('.tt-lane, .tt-ruler-wrap') || !ruler.current) {
                return;
            }
            ev.preventDefault();
            const rect = ruler.current.getBoundingClientRect();
            if (ev.ctrlKey) {
                const center = v.startMs + (ev.clientX - rect.left) / rect.width * v.lengthMs;
                setView(zoomWindow(tl, v, ev.deltaY > 0 ? 1.25 : 0.8, center));
            } else {
                const delta = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
                const pixels = ev.deltaMode === WheelEvent.DOM_DELTA_LINE ? delta * 16 : delta;
                setView(clampWindow(tl, {lengthMs: v.lengthMs, startMs: v.startMs + pixels / rect.width * v.lengthMs}));
            }
        };
        const onKey = (ev: KeyboardEvent) => {
            if (isTyping(ev.target) || ev.ctrlKey || ev.metaKey || ev.altKey || document.querySelector('.modal.show')) {
                return;
            }
            const {timeline: tl, view: v} = latest.current;
            if (isShortcut('zoomIn', ev)) {
                setView(zoomWindow(tl, v, 0.5));
            } else if (isShortcut('zoomOut', ev)) {
                setView(zoomWindow(tl, v, 2));
            }
        };
        element.addEventListener('wheel', onWheel, {passive: false});
        window.addEventListener('keydown', onKey);
        return () => {
            element.removeEventListener('wheel', onWheel);
            window.removeEventListener('keydown', onKey);
        };
    }, [lanes]);
    return <>
    <div
        className={'tt-tracks' + (lanes ? ' tt-tracks-lanes' : '') + (canScrub ? ' tt-tracks-scrub' : '')}
        ref={container}
        style={{'--tt-track-head-w': `${headWidth}px`} as React.CSSProperties}
        onPointerDown={(ev) => {
            // Not on a lane that is drawing the pan (that one takes the mouse itself)
            if (!canScrub || ev.button !== 0 || !(ev.target as Element).closest('.tt-lane, .tt-panbar, .tt-ruler') ||
                (ev.target as Element).closest('.tt-lane-draw')) {
                return;
            }
            ev.currentTarget.setPointerCapture(ev.pointerId);
            scrubTo(ev.clientX, false);
        }}
        onPointerMove={(ev) => {
            if (scrubMs !== undefined && !(ev.buttons & 1)) {
                setScrubMs(undefined);
            } else if (scrubMs !== undefined) {
                scrubTo(ev.clientX, false);
            }
        }}
        onPointerUp={(ev) => scrubMs !== undefined && scrubTo(ev.clientX, true)}
        onPointerCancel={() => setScrubMs(undefined)}
    >
        {lanes && <ResizeHandle
            className={'tt-track-head-resize'}
            width={headWidth}
            setWidth={setHeadWidth}
            min={300}
            max={Math.max(300, width - 260)}
            defaultWidth={TRACK_HEAD_WIDTH}
            label={'Drag to change the width of the track names'}
        />}
        {isSid && sidSettings && <div className={'tt-sid-bar'}>
            <span className={'tt-type-tag tt-type-sid'}>SID</span>
            <span className={'tt-sid-title'}>
                <span className={'tt-track-name'}>{model.media.title}</span>
                {sidInfo?.author && <span className={'tt-track-sub'}>{sidInfo.author}</span>}
                {sidInfo?.released && <span className={'tt-track-sub'}>{sidInfo.released}</span>}
            </span>
            <span className={'tt-spacer'}/>
            {sidInfo && sidInfo.songs > 1 && <Hint hint={'A SID file can hold several tunes. Switching stops the ' +
                'song; press Play to hear the chosen one.'}>
                <label className={'tt-sid-subtune'}>
                    <span className={'tt-field-label'}>Tune</span>
                    <select
                        className={'form-select form-select-sm'}
                        aria-label={'Subtune'}
                        value={sidInfo.subtune}
                        onChange={(ev) => actions.setSidSubtune(Number(ev.target.value))}
                    >
                        {Array.from({length: sidInfo.songs}, (_, i) => <option key={i} value={i}>
                            {i + 1} of {sidInfo.songs}
                        </option>)}
                    </select>
                </label>
            </Hint>}
        </div>}
        <div className={'tt-track-head'}>
            <div className={'tt-track-head-main'}>
                <span>{isSid ? 'SID voice · coils' : 'Track · channel · sound preset · coils'}</span>
                {!isSid && <span className={'tt-track-head-vol'}>Pan</span>}
                <span className={'tt-track-head-vol'}>Vol</span>
            </div>
            {lanes && <div className={'tt-ruler-wrap'} ref={ruler}>
                <BarRuler timeline={timeline} view={view} media={model.media}/>
            </div>}
        </div>
        {model.mixer.tracks.length === 0 && <div className={'tt-empty-note'}>This song has no tracks.</div>}
        {model.mixer.tracks.map((track) => <TrackRow
            {...props}
            key={String(track.id)}
            track={track}
            isSid={isSid}
            view={lanes ? view : undefined}
        />)}
        {isSid && model.mixer.tracks.filter((t) => t.id === 'sidSpecial').map((track) =>
            <HypervoiceRow key={'hypervoice'} model={model} track={track}/>)}
        {lanes && <CueLine media={model.media} view={view} lanes={ruler}/>}
        {lanes && <CueLine media={model.media} view={view} lanes={ruler} stop/>}
        {lanes && <Playhead
            media={model.media}
            timeline={timeline}
            view={view}
            scrubMs={scrubMs}
            lanes={ruler}
            onPage={(startMs) => setView((old) => clampWindow(timeline, {lengthMs: old.lengthMs, startMs}))}
        />}
    </div>
    {lanes && <ZoomBar timeline={timeline} view={view} setView={setView} media={model.media}/>}
    </>;
}

/** Playback tab in Music mode */
export function MusicPanel(props: MusicPanelProps) {
    const {model} = props;
    const config = useContext(UIConfigContext);
    // Undo / redo / save of the loaded MIDI file (track tools)
    useMidiEditHotkeys(model.media.type === MediaFileType.midi && !model.showMode);
    const [picker, openFiles] = useFilePicker();
    const narrow = useWindowWidth() < NARROW_WIDTH;
    const [listOpen, setListOpen] = useState(false);
    const [pinned, setPinned] = useStoredState('tt.playlist.pinned', true);
    const [listWidth, setListWidth] = useStoredState('tt.playlist.width', PLAYLIST_WIDTH);
    const overlayList = narrow || !pinned;
    const layout: PlaylistLayout = {
        canPin: !narrow,
        pinned: !overlayList,
        setPinned: (pin) => {
            setPinned(pin);
            setListOpen(false);
        },
        setWidth: setListWidth,
        width: overlayList ? PLAYLIST_WIDTH : listWidth,
    };
    const [vmsWarning, setVmsWarning] = useState(false);
    const [vmsWarningOff, setVmsWarningOff] = useState(false);
    const isSid = model.media.type === MediaFileType.sid_dmp || model.media.type === MediaFileType.sid_emulated;
    const hasSong = model.media.type !== MediaFileType.none;
    const railButton = (icon: string, label: string, hint: string, onClick: () => any, active = false,
                        disabled = false) =>
        <Hint hint={hint} placement={'right'}>
            <button type={'button'} className={'tt-rail-btn' + (active ? ' tt-rail-btn-on' : '')} onClick={onClick}
                disabled={disabled}>
                <Icon name={icon}/>{label}
            </button>
        </Hint>;
    return <div className={'tt-music'}>
        {picker}
        <div className={'tt-rail'}>
            {railButton('sliders2-vertical', 'VMS', model.showMode ? 'The VMS editor is locked in show mode' :
                'Edit the VMS sound presets', () => {
                if (isSid && !vmsWarningOff) {
                    setVmsWarning(!vmsWarning);
                } else {
                    props.openVMSEditor();
                }
            }, false, model.showMode)}
            {overlayList && railButton(
                'music-note-list', 'List', 'Show the playlist', () => setListOpen(!listOpen),
                listOpen,
            )}
            {railButton('folder2-open', 'Open', 'Open MIDI or SID files (adds them to the playlist)', openFiles)}
            {vmsWarning && <div className={'tt-callout tt-callout-warn'}>
                <div className={'tt-callout-title'}>VMS presets don't affect SID playback</div>
                <div className={'tt-callout-text'}>
                    The loaded song is a SID file. Changes to the VMS presets only change how MIDI songs sound.
                </div>
                <div className={'tt-callout-buttons'}>
                    <button type={'button'} className={'btn btn-primary btn-sm'} onClick={props.openVMSEditor}>
                        Open editor
                    </button>
                    <button
                        type={'button'}
                        className={'btn btn-outline-secondary btn-sm'}
                        onClick={() => {
                            setVmsWarningOff(true);
                            setVmsWarning(false);
                        }}
                    >Don't show again</button>
                    <button type={'button'} className={'btn btn-link btn-sm'} onClick={() => setVmsWarning(false)}>
                        Cancel
                    </button>
                </div>
            </div>}
        </div>
        {(!overlayList || listOpen) && model.mode !== 'live' &&
            <Playlist model={model} openFiles={openFiles} overlay={overlayList} layout={layout}/>}
        <div className={'tt-music-main'}>
            {model.mode === 'live' ? <>
                <LiveInputBar/>
                <TrackList {...props}/>
            </> : hasSong ? <>
                <Transport model={model}/>
                {model.media.type === MediaFileType.midi &&
                    <PresetOffer model={model} programs={config?.midiPrograms || []}/>}
                <TrackList {...props}/>
            </> : <div className={'tt-load-card'}>
                <Icon name={'music-note-beamed'} className={'tt-load-icon'}/>
                <div className={'tt-load-title'}>Load a song</div>
                <div className={'tt-load-text'}>
                    Open MIDI or SID files to add them to the playlist. You can also drop files anywhere on this
                    window.
                </div>
                <button type={'button'} className={'btn btn-primary'} onClick={openFiles}>Open file…</button>
            </div>}
        </div>
    </div>;
}
