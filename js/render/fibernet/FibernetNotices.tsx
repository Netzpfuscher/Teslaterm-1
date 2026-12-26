import React, {useContext, useEffect, useState} from "react";
import {Button, Modal} from "react-bootstrap";
import {CoilID} from "../../common/constants";
import {FibernetCoilState, needsRecovery} from "../../common/FibernetTypes";
import {StickyToast, StickyToastAction} from "../control/Toasts";
import {OverlayContainerContext} from "../PopOutWindow";
import {Hint, Icon} from "../TTWidgets";
import {useFibernetStates} from "./FibernetStore";

/*
 * What Teslaterm says when a Fibernet (the UD3's network interface) answers but the UD3 behind it doesn't:
 * - On connect, when the UD3 never answered its Fibernet or runs only its bootloader: one popup per coil that offers
 *   a firmware recovery (the firmware update window, where Fibernet writes the firmware to the UD3 again).
 * - When a UD3 goes silent during the session: a notice top right that stays while that lasts. No popup.
 */

// A UD3 that never answered its Fibernet may still connect (older UD3 firmware): the popup waits this long for that.
// Connecting takes about 2 s longer with such firmware (the handshake it doesn't answer)
const SILENT_POPUP_AFTER_MS = 5000;

export interface FibernetCoil {
    id: CoilID;
    name: string;
    connected: boolean;
}

function withNames(states: FibernetCoilState[], coils: FibernetCoil[]) {
    return states
        .map((state) => ({coil: coils.find((c) => c.id === state.coil), state}))
        .filter((entry) => entry.coil !== undefined);
}

export interface FibernetRecoveryProps {
    coils: FibernetCoil[];
    // Closes the session and opens the firmware update window with these Fibernets set to recovery
    recover: (states: FibernetCoilState[]) => any;
    openTerminal: (coil: CoilID) => any;
}

export function FibernetRecoveryDialog(props: FibernetRecoveryProps) {
    const states = useFibernetStates();
    const container = useContext(OverlayContainerContext);
    // Asked once per coil and state. A coil that connected in between is asked again if its UD3 fails later (a
    // UD3 that goes silent during the session and then shows up in its bootloader)
    const [answered, setAnswered] = useState<Set<string>>(new Set());
    const connectedCoils = props.coils.filter((c) => c.connected).map((c) => c.id).join();
    useEffect(() => {
        const connected = props.coils.filter((c) => c.connected).map((c) => `${c.id} `);
        setAnswered((old) => {
            const kept = [...old].filter((entry) => !connected.some((prefix) => entry.startsWith(prefix)));
            return kept.length === old.size ? old : new Set(kept);
        });
    }, [connectedCoils]);
    const [now, setNow] = useState(Date.now());
    const key = (state: FibernetCoilState) => `${state.coil} ${state.ud3State}`;
    const candidates = withNames(states, props.coils).filter(({coil, state}) =>
        needsRecovery(state) && !coil.connected && state.open && !answered.has(key(state)));
    const due = candidates.filter(({state}) =>
        state.ud3State === 'bootloader' || now - state.since >= SILENT_POPUP_AFTER_MS);
    const waiting = candidates.length > due.length;
    useEffect(() => {
        if (waiting) {
            const timer = window.setInterval(() => setNow(Date.now()), 500);
            return () => window.clearInterval(timer);
        }
        return undefined;
    }, [waiting]);
    if (due.length === 0) {
        return null;
    }
    const close = () => setAnswered((old) => new Set([...old, ...due.map(({state}) => key(state))]));
    const anySilent = due.some(({state}) => state.ud3State === 'noid');
    const anyBootloader = due.some(({state}) => state.ud3State === 'bootloader');
    const terminalCoil = due.find(({state}) => state.fiberTerm);
    const title = due.length > 1 ? `${due.length} UD3s can't be reached` :
        anyBootloader ? 'This UD3 is waiting in its bootloader' : 'This UD3 does not answer';
    return <Modal show onHide={close} centered className={'tt-confirm tt-fibernet-recovery'} container={container}>
        <Modal.Header closeButton>
            <Modal.Title><Icon name={'exclamation-triangle'}/> {title}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
            <ul className={'tt-fibernet-list'}>
                {due.map(({coil, state}) => <li key={coil.id}>
                    <strong>{coil.name}</strong> <span className={'tt-muted-text'}>({state.address})</span>: {
                        state.ud3State === 'bootloader' ?
                            'its Fibernet (the network interface) answers, but the UD3 behind it runs only its ' +
                            'bootloader, the small program that waits for new firmware. The firmware itself is not ' +
                            'running.' :
                            'its Fibernet (the network interface) answers, but the UD3 behind it has not answered ' +
                            'the Fibernet since it was switched on.'}
                </li>)}
            </ul>
            {anySilent && <p>
                First check that the UD3 has power and that the cable between Fibernet and UD3 is plugged in. If both
                are fine, the UD3's firmware may be damaged, for example by an interrupted update.
            </p>}
            {anyBootloader && <p>
                This usually happens when a firmware update was interrupted.
            </p>}
            <p>
                A firmware recovery can bring the UD3 back: Teslaterm closes this session and opens the firmware
                update window, set up so that Fibernet writes the firmware to the UD3 again. If you have no firmware
                file, "Get latest release from GitHub" there fetches one. Nothing is written until you start the
                update in that window.
            </p>
            {terminalCoil && <p className={'tt-note'}>
                Without a recovery the coil stays in the session and keeps waiting for its UD3. Fibernet's own
                terminal is in the coil's "Fibernet" tab.
            </p>}
        </Modal.Body>
        <Modal.Footer>
            <Hint hint={'Close this message. The coil stays in the session and keeps waiting for its UD3; you are ' +
                'not asked again unless the UD3 connects and fails again.'}>
                <Button variant={'outline-secondary'} onClick={close}>Not now</Button>
            </Hint>
            {terminalCoil && <Hint hint={'Close this message and show the terminal of the Fibernet itself. It ' +
                'works without the UD3.'}>
                <Button variant={'outline-secondary'} onClick={() => {
                    close();
                    props.openTerminal(terminalCoil.coil.id);
                }}><Icon name={'hdd-network'}/> Open Fibernet terminal</Button>
            </Hint>}
            <Hint hint={'Disconnects all coils and opens the firmware update window. Nothing is written to a UD3 ' +
                'until you start the update there.'}>
                <Button variant={'primary'} autoFocus onClick={() => {
                    close();
                    props.recover(due.map(({state}) => state));
                }}><Icon name={'cpu'}/> Try firmware recovery…</Button>
            </Hint>
        </Modal.Footer>
    </Modal>;
}

export interface FibernetLostProps {
    coils: FibernetCoil[];
    openTerminal: (coil: CoilID) => any;
}

/** Goes into <Toasts>: stays while a UD3 that had answered its Fibernet is silent */
export function FibernetLostNotice(props: FibernetLostProps) {
    const states = useFibernetStates();
    // Only while the connection is open: Fibernet isn't asked any more once the coil was disconnected by hand
    const lost = withNames(states, props.coils).filter(({state}) => state.ud3State === 'lost' && state.open);
    const lostKey = lost.map(({coil}) => coil.id).join();
    // "Hide" lasts until the list of silent UD3s changes
    const [hidden, setHidden] = useState<string>();
    useEffect(() => {
        if (hidden !== undefined && hidden !== lostKey) {
            setHidden(undefined);
        }
    }, [lostKey]);
    if (lost.length === 0 || hidden === lostKey) {
        return null;
    }
    const terminalCoil = lost.find(({state}) => state.fiberTerm);
    const actions: StickyToastAction[] = [];
    if (terminalCoil) {
        actions.push({
            hint: 'Shows the terminal of the Fibernet itself. It works without the UD3.',
            icon: 'hdd-network',
            label: 'Open Fibernet terminal',
            onClick: () => props.openTerminal(terminalCoil.coil.id),
        });
    }
    actions.push({
        hint: 'Hides this notice. It comes back if another UD3 goes silent.',
        label: 'Hide',
        onClick: () => setHidden(lostKey),
    });
    const names = lost.map(({coil}) => coil.name).join(', ');
    return <StickyToast
        title={lost.length === 1 ? 'A UD3 stopped answering' : `${lost.length} UD3s stopped answering`}
        icon={'exclamation-triangle-fill'}
        actions={actions}
    >
        <div>
            <strong>{names}</strong>: the Fibernet (network interface) still answers, but the UD3 behind it has gone
            silent. Check the UD3's power and the cable between Fibernet and UD3.
        </div>
        <div className={'tt-note'}>This notice goes away when the UD3 answers its Fibernet again.</div>
    </StickyToast>;
}
