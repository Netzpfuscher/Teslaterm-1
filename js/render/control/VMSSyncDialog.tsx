import React, {useState} from "react";
import {Modal} from "react-bootstrap";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER, VMSSyncQuestion} from "../../common/IPCConstantsToRenderer";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";
import {Hint, Icon} from "../TTWidgets";

/**
 * Asked when a coil connects that may hold other VMS presets than Teslaterm's (docs 04: Teslaterm assumes the coils
 * hold its presets). "Load from the UD3" reads the coil's VMS flash back over MIN and makes it the session preset set.
 */
export function VMSSyncDialog() {
    const [questions, setQuestions] = useState<VMSSyncQuestion[]>([]);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.vms.syncQuestion, (question) => setQuestions((old) => [
        ...old.filter((q) => q.coil !== question.coil), question,
    ]));
    const current = questions[0];
    const answer = (send: boolean) => {
        processIPC.send(IPC_CONSTANTS_TO_MAIN.vms.syncAnswer, [current.coil, send]);
        setQuestions((old) => old.slice(1));
    };
    return <Modal show={!!current} onHide={() => answer(false)} centered>
        {current && <>
            <Modal.Header closeButton>
                <Modal.Title>VMS presets on {current.coilName}</Modal.Title>
            </Modal.Header>
            <Modal.Body>
                <p>
                    {current.known ?
                        `${current.coilName} has other VMS presets than Teslaterm ("${current.vmsName}"): the presets ` +
                        'changed since Teslaterm last sent them to it.' :
                        `Teslaterm hasn't sent its VMS presets ("${current.vmsName}") to ${current.coilName} from this ` +
                        'PC yet, so it can\'t tell which presets the coil holds.'}
                </p>
                <p className={'tt-note'}>
                    Teslaterm assumes the coils hold its presets: the sound preset list and the PC preview use them.
                </p>
            </Modal.Body>
            <Modal.Footer>
                <button
                    type={'button'}
                    className={'btn btn-outline-secondary'}
                    onClick={() => {
                        processIPC.send(IPC_CONSTANTS_TO_MAIN.vms.loadFromCoil, current.coil);
                        setQuestions((old) => old.slice(1));
                    }}
                >
                    <Icon name={'download'}/> Load from the UD3
                </button>
                <Hint hint={'Leave the presets on the coil as they are. Teslaterm asks again at the next connect.'}>
                    <button type={'button'} className={'btn btn-outline-secondary'} onClick={() => answer(false)}>
                        Keep the coil's presets
                    </button>
                </Hint>
                <button type={'button'} className={'btn btn-primary'} onClick={() => answer(true)}>
                    <Icon name={'upload'}/> Send Teslaterm's presets
                </button>
            </Modal.Footer>
        </>}
    </Modal>;
}
