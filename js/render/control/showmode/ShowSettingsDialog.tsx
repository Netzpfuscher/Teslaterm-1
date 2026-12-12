import {Button, Form, FormCheck, Modal, OverlayTrigger, Tooltip} from "react-bootstrap";
import {IPC_CONSTANTS_TO_MAIN} from "../../../common/IPCConstantsToMain";
import {PRIMARY_RMS_DEFAULT_TIME_S, PrecountSettings, ShowModeOptions} from "../../../common/UIConfig";
import {KeyOfType, makeFieldUpdater} from "../../../common/helper";
import {processIPC} from "../../ipc/IPCProvider";
import {TTComponent} from "../../TTComponent";
import {SimpleSlider} from "../sliders/SimpleSlider";

export interface ShowSettingsProps {
    visible: boolean;
    close: () => any;
    darkMode: boolean;
    globalShowSettings: ShowModeOptions;
}

interface ShowSettingsState {
    currentSettings?: ShowModeOptions;
}

export class ShowSettingsDialog extends TTComponent<ShowSettingsProps, ShowSettingsState> {
    constructor(props: ShowSettingsProps) {
        super(props);
        this.state = {currentSettings: undefined};
    }

    public render() {
        return <Modal
            show={this.props.visible}
            className={this.props.darkMode && 'tt-dark-modal-root'}
            onHide={() => this.close()}
        >
            <Modal.Header closeButton>
                <div>
                    <Modal.Title>Playback options</Modal.Title>
                    <div className={'tt-settings-subtitle'}>Playback, control surface and gauges</div>
                </div>
            </Modal.Header>
            <Modal.Body>{this.buildForm()}</Modal.Body>
            <Modal.Footer>
                <Button variant={'secondary'} onClick={() => this.close()}>Cancel</Button>
                <Button variant={'primary'} onClick={() => this.saveAndClose()}>Save changes</Button>
            </Modal.Footer>
        </Modal>;
    }

    private saveAndClose() {
        processIPC.send(IPC_CONSTANTS_TO_MAIN.setUIConfig, {showmodeOptions: this.getSettings()});
        this.close();
    }

    private close() {
        this.setState({currentSettings: undefined});
        this.props.close();
    }

    private buildForm() {
        const settings = this.getSettings();
        const precountTooltip = (<Tooltip>
            Before starting a song, fire a few individual pulses to synchronize with e.g. a performer in a Faraday suit.
        </Tooltip>);
        const startSilenceTooltip = (<Tooltip>
            Some MIDI files start with a few seconds of silence. This can be skipped to improve synchronization.
        </Tooltip>);
        const faderTouchTooltip = (<Tooltip>
            The X-Touch's faders normally only count while they sense a finger, so a bumped fader changes nothing.
            Running coils can disturb that sensing so much that the faders can't be used at all. Switched on, every
            fader move counts, touched or not; the display then doesn't show the fader's value.
        </Tooltip>);
        const rmsTooltip = (<Tooltip>
            The primary RMS current gauge is calculated from the peak current of the pulses and the measured duty
            cycle, as if every pulse were a pure sine. It is averaged over this time.
        </Tooltip>);
        // TODO tooltip for MIDI mixer save
        return <div className={'tt-show-settings'}>
            <div className={'tt-settings-section'}>
                <div className={'tt-settings-section-heading'}>Playback</div>
                <div className={'tt-setting-card'}>
                    <OverlayTrigger overlay={startSilenceTooltip} placement={'bottom'}>
                        <Form.Check
                            type={'switch'}
                            checked={settings.skipInitialSilence}
                            onChange={(ev) => this.setSettings({skipInitialSilence: ev.target.checked})}
                            label={'Skip initial silence in MIDI'}
                        />
                    </OverlayTrigger>
                </div>
            </div>

            <div className={'tt-settings-section'}>
                <div className={'tt-settings-section-heading'}>Control surface</div>
                <div className={'tt-setting-card'}>
                    <OverlayTrigger overlay={faderTouchTooltip} placement={'bottom'}>
                        <Form.Check
                            type={'switch'}
                            checked={settings.ignoreFaderTouch === true}
                            onChange={(ev) => this.setSettings({ignoreFaderTouch: ev.target.checked})}
                            label={'X-Touch: faders move without a touch'}
                        />
                    </OverlayTrigger>
                </div>
            </div>

            <div className={'tt-settings-section'}>
                <div className={'tt-settings-section-heading'}>Gauges</div>
                <OverlayTrigger overlay={rmsTooltip} placement={'bottom'}>
                    <div className={'tt-setting-card'}>
                        <SimpleSlider
                            title={'Primary RMS current: averaging time'}
                            unit={'s'}
                            min={0.5}
                            max={30}
                            step={0.5}
                            value={settings.primaryRmsTimeS ?? PRIMARY_RMS_DEFAULT_TIME_S}
                            setValue={(primaryRmsTimeS) => this.setSettings({primaryRmsTimeS})}
                            visuallyEnabled={true}
                            disabled={false}
                        />
                    </div>
                </OverlayTrigger>
            </div>

            <div className={'tt-settings-section'}>
                <div className={'tt-settings-section-heading'}>Precount</div>
                <div className={'tt-setting-card'}>
                    <OverlayTrigger overlay={precountTooltip} placement={'bottom'}>
                        <Form.Check
                            type={'switch'}
                            checked={settings.precount.enabled}
                            onChange={(ev) => this.setSettings({
                                precount: {...settings.precount, enabled: ev.target.checked},
                            })}
                            label={'Enable precount before songs'}
                        />
                    </OverlayTrigger>
                    {settings.precount.enabled && <div className={'tt-precount-options'}>
                        <Form.Check
                            type={'switch'}
                            checked={settings.precount.useMIDIQuarters}
                            onChange={(ev) => this.setSettings({
                                precount: {...settings.precount, useMIDIQuarters: ev.target.checked},
                            })}
                            label={'Use MIDI tempo as period for MIDI files'}
                        />
                        {this.makePrecountSlider('Ontime', '%', 1, 100, 'ontimePercent')}
                        {this.makePrecountSlider('Volume', '%', 1, 100, 'volumePercent')}
                        {this.makePrecountSlider('Period', 'ms', 100, 1000, 'delayMs')}
                        {this.makePrecountSlider('Count', '', 1, 10, 'numBeats')}
                    </div>}
                </div>
            </div>
        </div>;
    }

    private makePrecountSlider(
        title: string, unit: string, min: number, max: number, key: KeyOfType<PrecountSettings, number>
    ) {
        ;
        return <SimpleSlider
            title={title}
            unit={unit}
            min={min}
            max={max}
            value={this.getSettings().precount[key] as number}
            setValue={makeFieldUpdater(
                (s: PrecountSettings) => this.setSettings({precount: s}), this.getSettings().precount, key,
            )}
            visuallyEnabled={true}
            disabled={false}
        />;
    }

    private getSettings(): ShowModeOptions {
        return this.state.currentSettings || this.props.globalShowSettings;
    }

    private setSettings(update: Partial<ShowModeOptions>) {
        this.setState({currentSettings: {...this.getSettings(), ...update}});
    }
}
