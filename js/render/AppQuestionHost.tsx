import React, {useState} from "react";
import {Modal} from "react-bootstrap";
import {AppQuestion} from "../common/AppQuestion";
import {IPC_CONSTANTS_TO_MAIN} from "../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../common/IPCConstantsToRenderer";
import {processIPC} from "./ipc/IPCProvider";
import {useIPCListener} from "./TTComponent";

/** Shows the main process's questions (main/ipc/AppQuestion.ts) one after the other, in Teslaterm's own style */
export function AppQuestionHost() {
    const [queue, setQueue] = useState<AppQuestion[]>([]);
    const [checked, setChecked] = useState(false);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.askQuestion, (question: AppQuestion) => {
        processIPC.send(IPC_CONSTANTS_TO_MAIN.questionAnswer, {id: question.id});
        setQueue((old) => [...old, question]);
    });
    const current = queue[0];
    const answer = (response: number) => {
        if (!current) {
            return;
        }
        processIPC.send(IPC_CONSTANTS_TO_MAIN.questionAnswer, {checked, id: current.id, response});
        setChecked(false);
        setQueue((old) => old.slice(1));
    };
    return <Modal show={!!current} onHide={() => answer(current?.cancelId ?? 0)} centered backdrop={'static'}>
        {current && <>
            <Modal.Header>
                <Modal.Title>{current.message}</Modal.Title>
            </Modal.Header>
            {(current.detail || current.checkboxLabel) && <Modal.Body>
                {current.detail && <p className={'tt-question-detail'}>{current.detail}</p>}
                {current.checkboxLabel && <label className={'tt-check-row'}>
                    <input type={'checkbox'} className={'form-check-input'} checked={checked}
                        onChange={() => setChecked(!checked)}/>
                    <span>{current.checkboxLabel}</span>
                </label>}
            </Modal.Body>}
            <Modal.Footer>
                {current.buttons.map((label, i) => <button
                    key={i}
                    type={'button'}
                    className={'btn ' + (i === current.defaultId ? 'btn-primary' : 'btn-outline-secondary')}
                    autoFocus={i === current.defaultId}
                    onClick={() => answer(i)}
                >{label}</button>)}
            </Modal.Footer>
        </>}
    </Modal>;
}
