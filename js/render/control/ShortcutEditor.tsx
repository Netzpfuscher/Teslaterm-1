import React, {useEffect, useState} from "react";
import {Modal} from "react-bootstrap";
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

/** Top bar menu "Keyboard shortcuts…": the keys of every action, change them like in a DAW's shortcut editor */
export function ShortcutEditor(props: {show: boolean, onHide: () => any}) {
    useShortcuts();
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
            <Modal.Title>Keyboard shortcuts</Modal.Title>
        </Modal.Header>
        <Modal.Body>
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
