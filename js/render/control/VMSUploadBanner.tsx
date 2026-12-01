import React, {useEffect, useState} from "react";
import {CoilID} from "../../common/constants";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER, VMSUploadProblem} from "../../common/IPCConstantsToRenderer";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";
import {Hint, Icon} from "../TTWidgets";

/**
 * Coils that don't hold the session's VMS presets because sending them didn't happen (coil armed) or failed. Shown
 * at the top of the main screen until the presets are sent or the coil disconnects: the sound presets Teslaterm shows
 * may not be what the coil plays.
 */
export function VMSUploadBanner() {
    const [problems, setProblems] = useState<VMSUploadProblem[]>([]);
    const [retrying, setRetrying] = useState<Set<CoilID>>(new Set());
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.vms.uploadProblems, (list) => {
        setProblems(list);
        setRetrying(new Set());
    });
    useEffect(() => processIPC.send(IPC_CONSTANTS_TO_MAIN.vms.requestState, undefined), []);
    const retry = (coil: CoilID) => {
        setRetrying((old) => new Set(old).add(coil));
        processIPC.send(IPC_CONSTANTS_TO_MAIN.vms.retryUpload, coil);
    };
    return <>
        {problems.map((problem) => {
            const armed = problem.reason === 'armed';
            return <div key={problem.coil} className={'tt-log-prompt'} role={'alert'}>
                <Icon name={'exclamation-triangle'}/>
                <span>
                    {armed ?
                        <>VMS presets not sent to <b>{problem.coilName}</b>: it is armed. They are sent as soon as it
                            is disarmed.</> :
                        <>Sending the VMS presets to <b>{problem.coilName}</b> failed
                            {problem.detail ? ` (${problem.detail})` : ''}. It may play other sounds than the
                            presets Teslaterm shows.</>}
                </span>
                <span className={'tt-spacer'}/>
                <Hint hint={armed ?
                    'Disarms the coil, then sends the presets' :
                    'Sends the presets to the coil again'}>
                    <button
                        type={'button'}
                        className={'btn btn-warning btn-sm'}
                        disabled={retrying.has(problem.coil)}
                        onClick={() => retry(problem.coil)}
                    >
                        <Icon name={'upload'}/> {armed ? 'Disarm and send' : 'Retry now'}
                    </button>
                </Hint>
            </div>;
        })}
    </>;
}
