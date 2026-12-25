import React, {useContext, useEffect, useState} from "react";
import {Modal} from "react-bootstrap";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER, MediaKeyState} from "../../common/IPCConstantsToRenderer";
import {MediaKeyMode, mediaKeyMode} from "../../common/UIConfig";
import {UIConfigContext} from "../Contexts";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";
import {Hint, Icon} from "../TTWidgets";
import {
    actionOfKey,
    assignShortcut,
    keyName,
    removeShortcut,
    resetShortcuts,
    SHORTCUT_ORDER,
    ShortcutAction,
    shortcutKeys,
    SHORTCUTS,
    useShortcuts,
} from "./Shortcuts";

const MEDIA_KEYS_HINT = 'What the Play/Pause, Stop, Next track and Previous track keys of your keyboard do in ' +
    'Teslaterm. While Teslaterm uses them they also work when another window is in front, and other programs ' +
    '(music players, browsers) don\'t get them. "Pause and stop only" can never start anything.';

const MEDIA_KEY_MODES: Array<{mode: MediaKeyMode, label: string, note: string}> = [
    {
        label: 'Off (left to other programs)',
        mode: 'off',
        note: 'Off: the Play/Pause, Stop, Next and Previous keys are left to other programs (music players, ' +
            'browsers).',
    },
    {
        label: 'Pause and stop only',
        mode: 'stopOnly',
        note: 'Pause and stop only: Play/Pause pauses the song or stops TR, Stop stops. The keys never start ' +
            'anything (no play, no continue, no next song, no TR start). Other programs don\'t get Play/Pause and ' +
            'Stop until this is set to Off or Teslaterm is closed; Next and Previous are left to them.',
    },
    {
        label: 'All keys (play, pause, stop, next, previous)',
        mode: 'all',
        note: 'All keys: Play/Pause works like the Space key (Music mode: play / pause, TR mode: start / stop TR), ' +
            'Stop like the Stop button, Next and Previous change the song. Other programs don\'t get these keys ' +
            'until this is set to Off or Teslaterm is closed.',
    },
];

/** The setting for the keyboard's media keys (main/MediaKeys.ts), with a note if another program holds them */
function MediaKeysSetting() {
    const config = useContext(UIConfigContext);
    const [state, setState] = useState<MediaKeyState>();
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.mediaKeyState, setState);
    // Asked for whenever the dialog opens
    useEffect(() => processIPC.send(IPC_CONSTANTS_TO_MAIN.requestMediaKeyState, undefined), []);
    const mode = state?.mode ?? mediaKeyMode(config);
    const failed = mode !== 'off' ? state?.failed ?? [] : [];
    // Setting the same mode again tries to get the keys again
    const setMode = (mediaKeys: MediaKeyMode) => processIPC.send(IPC_CONSTANTS_TO_MAIN.setUIConfig, {mediaKeys});
    return <div className={'tt-media-keys'}>
        <div className={'tt-media-keys-row'}>
            <label htmlFor={'tt-media-keys'}>Media keys of the keyboard</label>
            <Hint hint={MEDIA_KEYS_HINT}>
                <select
                    id={'tt-media-keys'}
                    className={'form-select form-select-sm'}
                    value={mode}
                    onChange={(ev) => setMode(ev.target.value as MediaKeyMode)}
                >
                    {MEDIA_KEY_MODES.map((m) => <option key={m.mode} value={m.mode}>{m.label}</option>)}
                </select>
            </Hint>
        </div>
        <div className={'tt-note'}>{MEDIA_KEY_MODES.find((m) => m.mode === mode).note}</div>
        {mode === 'all' && <div className={'tt-note tt-media-keys-problem'}>
            <Icon name={'exclamation-triangle'}/> Careful: some devices press Play by themselves, for example
            Bluetooth headsets when they connect, or remote controls. With a song loaded and the coils armed, that
            starts the coils. "Pause and stop only" can't do that.
        </div>}
        {failed.length > 0 && <div className={'tt-note tt-media-keys-problem'} role={'alert'}>
            <Icon name={'exclamation-triangle'}/> Another program is using {failed.length === 1 ? 'this key' :
                'these keys'}, so {failed.length === 1 ? 'it doesn\'t' : 'they don\'t'} control
            Teslaterm: {failed.join(', ')}. Close that program (often a music player), then{' '}
            <button type={'button'} className={'tt-chip-btn'} onClick={() => setMode(mode)}>Try again</button>
        </div>}
    </div>;
}

/** Top bar menu "Keyboard Settings…": the keys of every action, change them like in a DAW's shortcut editor */
export function ShortcutEditor(props: {show: boolean, onHide: () => any}) {
    useShortcuts();
    // The main screen is there: media keys another program held at startup are reported now (a warning in the alarms)
    useEffect(() => processIPC.send(IPC_CONSTANTS_TO_MAIN.requestMediaKeyState, undefined), []);
    // The action waiting for a key press, and a note about the last assignment
    const [listening, setListening] = useState<ShortcutAction>();
    const [note, setNote] = useState<string>();
    useEffect(() => {
        if (!listening) {
            return;
        }
        const onKey = (ev: KeyboardEvent) => {
            const name = keyName(ev);
            if (!name) {
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();
            if (name === 'Escape' && listening !== 'estop') {
                // Esc cancels (it stays the E-stop)
                setListening(undefined);
                return;
            }
            const before = actionOfKey(name);
            assignShortcut(listening, name);
            setNote(before && before !== listening ?
                `${name} was taken from "${SHORTCUTS[before].label}"` : undefined);
            setListening(undefined);
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [listening]);
    return <Modal show={props.show} onHide={() => {
        setListening(undefined);
        props.onHide();
    }} centered size={'lg'}>
        <Modal.Header closeButton>
            <Modal.Title>Keyboard Settings</Modal.Title>
        </Modal.Header>
        <Modal.Body>
            <MediaKeysSetting/>
            <div className={'tt-section-label'}>Shortcuts</div>
            <div className={'tt-note'}>
                Click "+" and press a key (with Ctrl / Alt if you like) to add it to an action; a key used elsewhere
                moves here. Esc always stays the E-stop. The shortcuts don't act while you type, or while a fader,
                list or menu has the focus.
            </div>
            {note && <div className={'tt-note tt-shortcut-note'}>{note}</div>}
            <table className={'tt-shortcut-table'}>
                <tbody>
                    {SHORTCUT_ORDER.map((action) => <tr key={action}>
                        <td>{SHORTCUTS[action].label}</td>
                        <td>
                            {shortcutKeys(action).map((key) => {
                                const fixed = SHORTCUTS[action].fixed?.includes(key);
                                return <span key={key} className={'tt-kbd tt-shortcut-key'}>
                                    {key}
                                    {!fixed && <button type={'button'} className={'tt-shortcut-remove'}
                                        aria-label={`Remove ${key}`} onClick={() => removeShortcut(action, key)}>
                                        <Icon name={'x'}/>
                                    </button>}
                                </span>;
                            })}
                            {listening === action ?
                                <span className={'tt-shortcut-listen'}>Press a key… (Esc: cancel)</span> :
                                <Hint hint={'Add a key'}>
                                    <button type={'button'} className={'tt-chip-btn'} aria-label={'Add a key'}
                                        onClick={() => setListening(action)}><Icon name={'plus'}/></button>
                                </Hint>}
                        </td>
                    </tr>)}
                </tbody>
            </table>
        </Modal.Body>
        <Modal.Footer>
            <button type={'button'} className={'btn btn-outline-secondary'} onClick={() => {
                resetShortcuts();
                setNote('Back to the default keys');
            }}>Reset to defaults</button>
            <button type={'button'} className={'btn btn-primary'} onClick={props.onHide}>Done</button>
        </Modal.Footer>
    </Modal>;
}
