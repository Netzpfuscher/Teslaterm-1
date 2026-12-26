import React from "react";
import {Form, Modal} from "react-bootstrap";
import {
    describeFibernetFirmware,
    describeFibernetHardware,
    describeFirmware,
    describeHardware,
    FibernetVersionState,
    ForgetRequest,
    ReleaseInfo,
} from "../../common/UpdateTypes";
import {Hint, Icon} from "../TTWidgets";
import {formatDate, updateActions, useUpdateState} from "./UpdateStore";

/*
 * "Updates and versions" (top bar menu of the main screen, button on the connect screen): the switch for the online
 * checks, what was found, what the connected UD3s and Teslaterm report, and the remembered choices of the update
 * notices with a way to take each one back.
 */

function releaseText(release: ReleaseInfo | undefined, none: string) {
    if (!release) {
        return none;
    }
    const date = formatDate(release.publishedAt);
    return `${release.version}${date ? ` (released ${date})` : ''}`;
}

/** What the network interface of a coil reports about its own firmware */
function FibernetLines(props: {fibernet: FibernetVersionState}) {
    const {fibernet} = props;
    const hardware = describeFibernetHardware(fibernet);
    return <Hint hint={'Fibernet is the network interface between this computer and the UD3. It has its own firmware, ' +
        'which is updated in the firmware update window like the UD3\'s.'}>
        <div className={'tt-update-fibernet'}>
            <div>
                <Icon name={'hdd-network'}/> Network interface ({fibernet.address}):{' '}
                {describeFibernetFirmware(fibernet.version)}
                {fibernet.version.fwCommit && <span className={'tt-muted-text'}>
                    {' '}· commit {fibernet.version.fwCommit}</span>}
                {fibernet.version.fwVersion && fibernet.version.buildTime && <span className={'tt-muted-text'}>
                    {' '}· built {fibernet.version.buildTime}</span>}
            </div>
            {hardware && <div className={'tt-muted-text'}>{hardware}</div>}
        </div>
    </Hint>;
}

function Remembered(props: {text: string, hint: string, request: ForgetRequest}) {
    return <li className={'tt-update-remembered'}>
        <span>{props.text}</span>
        <Hint hint={props.hint}>
            <button type={'button'} className={'btn btn-outline-secondary btn-sm'}
                onClick={() => updateActions.forget(props.request)}>
                <Icon name={'arrow-counterclockwise'}/> Mention again
            </button>
        </Hint>
    </li>;
}

export function UpdateSettingsDialog(props: {show: boolean, onHide: () => any}) {
    const state = useUpdateState();
    if (!state) {
        return null;
    }
    const nothingRemembered = state.skippedFirmware.length + state.skippedApp.length + state.dismissedUD3.length +
        state.noVersionShown.length + state.skippedFibernet.length + state.dismissedFibernet.length +
        state.fibernetNoVersionShown.length === 0;
    // Coils whose UD3 isn't listed (yet) but whose Fibernet answers are listed by their Fibernet
    const fibernetOnly = state.fibernets.filter((f) => !state.coils.some((coil) => coil.coil === f.coil));
    return <Modal show={props.show} onHide={props.onHide} centered size={'lg'} scrollable>
        <Modal.Header closeButton>
            <Modal.Title>Updates and versions</Modal.Title>
        </Modal.Header>
        <Modal.Body className={'tt-update-settings'}>
            <section>
                <h3 className={'tt-update-heading'}>Online check</h3>
                <Form.Check
                    type={'switch'}
                    id={'tt-update-enabled'}
                    label={'Look for new releases on github.com'}
                    checked={state.enabled}
                    onChange={(ev) => updateActions.setEnabled(ev.target.checked)}
                />
                <div className={'tt-update-explain'}>
                    While this is on, Teslaterm asks github.com at most once a day for the newest release of the UD3
                    firmware ({state.firmwareRepo}), of the Fibernet firmware ({state.fibernetRepo}; Fibernet is the
                    UD3's network interface) and of Teslaterm ({state.appRepo}). The question contains nothing
                    about you, your computer or your coils. Nothing is downloaded or installed unless you ask for it:
                    Teslaterm only tells you that something newer exists. Switched off, Teslaterm never contacts the
                    internet.
                </div>
                <div className={'tt-update-status'}>
                    <div>
                        <div>Newest UD3 firmware: <b>{releaseText(state.firmwareLatest, 'not known yet')}</b></div>
                        <div>
                            Newest Fibernet firmware: <b>{releaseText(state.fibernetLatest,
                                state.lastCheck ? 'no release published yet' : 'not known yet')}</b>
                        </div>
                        <div>
                            Newest Teslaterm: <b>{releaseText(state.appLatest,
                                state.lastCheck ? 'no release published yet' : 'not known yet')}</b>
                            {' '}· this is Teslaterm <b>{state.appVersion}</b>
                        </div>
                        <div className={'tt-muted-text'}>
                            {state.lastCheck ? `Last checked ${new Date(state.lastCheck).toLocaleString()}` :
                                'Not checked yet'}
                        </div>
                        {state.lastError && <div className={'tt-update-error'}>
                            <Icon name={'exclamation-triangle'}/> {state.lastError}
                        </div>}
                    </div>
                    <Hint hint={state.enabled ? 'Asks github.com now (three requests)' :
                        'Switch the online check on first'}>
                        <button type={'button'} className={'btn btn-outline-secondary btn-sm'}
                            disabled={!state.enabled || state.checking} onClick={updateActions.checkNow}>
                            {state.checking ?
                                <><span className={'spinner-border spinner-border-sm'} role={'status'}/> Checking…</> :
                                <><Icon name={'arrow-repeat'}/> Check now</>}
                        </button>
                    </Hint>
                </div>
            </section>
            <section>
                <h3 className={'tt-update-heading'}>Connected UD3s</h3>
                {state.coils.length + fibernetOnly.length === 0 ?
                    <div className={'tt-muted-text'}>No coils are connected.</div> :
                    <ul className={'tt-update-coils'}>
                        {state.coils.map((coil) => <li key={coil.coil}>
                            <div className={'tt-update-coil-name'}>
                                {coil.name}
                                {!coil.connected && <span className={'tt-muted-text'}> · not connected</span>}
                            </div>
                            <div>
                                {describeFirmware(coil.version)}
                                {coil.version.fwCommit && <span className={'tt-muted-text'}>
                                    {' '}· commit {coil.version.fwCommit}</span>}
                                {coil.version.fwVersion && coil.version.buildTime && <span className={'tt-muted-text'}>
                                    {' '}· built {coil.version.buildTime}</span>}
                            </div>
                            <div>{describeHardware(coil.version)}</div>
                            {coil.uid && <div className={'tt-muted-text'}>Unique ID {coil.uid}</div>}
                            {state.fibernets.filter((f) => f.coil === coil.coil).map((f) =>
                                <FibernetLines key={f.key} fibernet={f}/>)}
                        </li>)}
                        {fibernetOnly.map((f) => <li key={'fn' + f.key}>
                            <div className={'tt-update-coil-name'}>
                                {f.name}<span className={'tt-muted-text'}> · UD3 not connected</span>
                            </div>
                            <FibernetLines fibernet={f}/>
                        </li>)}
                    </ul>}
            </section>
            <section>
                <h3 className={'tt-update-heading'}>Remembered choices</h3>
                {nothingRemembered ?
                    <div className={'tt-muted-text'}>
                        Nothing yet. Versions you ignore and UD3s or Fibernets you set to "Not for this UD3" /
                        "Not for this Fibernet" in an update notice are listed here, and can be taken back.
                    </div> :
                    <ul className={'tt-update-remembered-list'}>
                        {state.skippedFirmware.map((version) => <Remembered
                            key={'fw' + version}
                            text={`UD3 firmware ${version} is ignored on every UD3`}
                            hint={`Firmware ${version} shows up in update notices again`}
                            request={{kind: 'firmwareVersion', value: version}}
                        />)}
                        {state.skippedApp.map((version) => <Remembered
                            key={'app' + version}
                            text={`Teslaterm ${version} is skipped`}
                            hint={`Teslaterm ${version} is mentioned again at the next start`}
                            request={{kind: 'appVersion', value: version}}
                        />)}
                        {state.dismissedUD3.map((ud3) => <Remembered
                            key={'ud3' + ud3.key}
                            text={`${ud3.name}: no firmware notices ("Not for this UD3")`}
                            hint={`New firmware releases are mentioned for ${ud3.name} again`}
                            request={{kind: 'ud3', value: ud3.key}}
                        />)}
                        {state.noVersionShown.map((ud3) => <Remembered
                            key={'nv' + ud3.key}
                            text={`${ud3.name}: was told once that its firmware has no version number`}
                            hint={`${ud3.name} is told once more`}
                            request={{kind: 'noVersion', value: ud3.key}}
                        />)}
                        {state.skippedFibernet.map((version) => <Remembered
                            key={'fnv' + version}
                            text={`Fibernet firmware ${version} is ignored on every Fibernet`}
                            hint={`Fibernet firmware ${version} shows up in update notices again`}
                            request={{kind: 'fibernetVersion', value: version}}
                        />)}
                        {state.dismissedFibernet.map((fibernet) => <Remembered
                            key={'fn' + fibernet.key}
                            text={`Fibernet of ${fibernet.name}: no firmware notices ("Not for this Fibernet")`}
                            hint={`New Fibernet firmware releases are mentioned for the Fibernet of ${fibernet.name} again`}
                            request={{kind: 'fibernet', value: fibernet.key}}
                        />)}
                        {state.fibernetNoVersionShown.map((fibernet) => <Remembered
                            key={'fnnv' + fibernet.key}
                            text={`Fibernet of ${fibernet.name}: was told once that its firmware has no version number`}
                            hint={`The Fibernet of ${fibernet.name} is told once more`}
                            request={{kind: 'fibernetNoVersion', value: fibernet.key}}
                        />)}
                    </ul>}
            </section>
        </Modal.Body>
        <Modal.Footer>
            <button type={'button'} className={'btn btn-primary'} onClick={props.onHide}>Close</button>
        </Modal.Footer>
    </Modal>;
}
