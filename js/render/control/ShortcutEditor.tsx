import React, {useContext, useEffect, useState} from "react";
import {Form, Modal} from "react-bootstrap";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER, MediaKeyState} from "../../common/IPCConstantsToRenderer";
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

const MEDIA_KEYS_HINT = 'The Play/Pause, Stop, Next track and Previous track keys of your keyboard control the player, ' +
    'also while another window is in front: Play/Pause like the Space key, Stop like the Stop button, Next and ' +
    'Previous change the song. They only start a song in Music mode. While this is on, other programs (music ' +
    'players, browsers) don\'t get these keys.';

/** The switch for the keyboard's media keys (main/MediaKeys.ts), with a note if another program holds them */
function MediaKeysSwitch() {
    const config = useContext(UIConfigContext);
    const [state, setState] = useState<MediaKeyState>();
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.mediaKeyState, setState);
    // Asked for whenever the dialog opens
    useEffect(() => processIPC.send(IPC_CONSTANTS_TO_MAIN.requestMediaKeyState, undefined), []);
    const on = state?.on ?? config?.mediaKeys === true;
    const failed = on ? state?.failed ?? [] : [];
    return <div className={'tt-media-keys'}>
        <Hint hint={MEDIA_KEYS_HINT}>
            <Form.Check
                type={'switch'}
                id={'tt-media-keys'}
                label={'Use the keyboard\'s media keys'}
                checked={on}
                onChange={(ev) => processIPC.send(IPC_CONSTANTS_TO_MAIN.setUIConfig, {mediaKeys: ev.target.checked})}
            />
        </Hint>
        <div className={'tt-note'}>
            {on ? 'On: the Play/Pause, Stop, Next and Previous keys control Teslaterm, also from other windows. ' +
                'Other programs don\'t get them until this is switched off or Teslaterm is closed.' :
                'Off: the Play/Pause, Stop, Next and Previous keys are left to other programs (music players, ' +
                'browsers).'}
        </div>
        {failed.length > 0 && <div className={'tt-note tt-media-keys-problem'} role={'alert'}>
            <Icon name={'exclamation-triangle'}/> Another program is using {failed.length === 1 ? 'this key' :
                'these keys'}, so {failed.length === 1 ? 'it doesn\'t' : 'they don\'t'} control
            Teslaterm: {failed.join(', ')}. Close that program (often a music player), then switch this off and on
            again.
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
            <MediaKeysSwitch/>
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
