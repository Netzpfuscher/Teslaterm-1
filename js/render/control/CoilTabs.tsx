import React, {useRef, useState} from "react";
import {Overlay, Popover} from "react-bootstrap";
import {Hint, Icon} from "../TTWidgets";
import {actions} from "./Actions";
import {CoilInfo, coilColor, coilName, isConnected, statusIcon, temperature} from "./CoilModel";
import {MediaState} from "../../common/IPCConstantsToRenderer";
import {MediaFileType} from "../../common/MediaTypes";
import {isPaused, isPlaying, ScreenModel, TabKey} from "./ScreenModel";
import {useUnsentSettings} from "./settings/SettingsStore";

function CoilTab(props: {model: ScreenModel, coil: CoilInfo, active: boolean}) {
    const {coil, model} = props;
    const [open, setOpen] = useState(false);
    const badgeRef = useRef<HTMLButtonElement>(null);
    const status = model.status(coil);
    const connected = isConnected(coil);
    const temp = temperature(coil);
    const unsentSettings = useUnsentSettings(coil.id);
    return <div className={'tt-tab' + (props.active ? ' tt-tab-active' : '') +
        (model.preview.sync.simulated.includes(coil.id) ? ' tt-tab-simulated' :
            model.inPreview(coil.id) ? ' tt-tab-preview' : '')}>
        <button type={'button'} className={'tt-tab-main'} onClick={() => model.openTab(coil.id)}>
            <span className={'tt-color-bar'} style={{background: coilColor(coil.index)}}/>
            {coilName(coil)}
            {unsentSettings > 0 && !model.showMode && <Hint hint={`${unsentSettings} setting` +
                `${unsentSettings === 1 ? ' was' : 's were'} changed in this coil's Settings tab but not sent to the ` +
                'UD3 yet'}>
                <span className={'tt-dirty-dot tt-tab-unsent'}/>
            </Hint>}
            <Hint hint={connected ? 'Connected' : 'Not connected'}>
                <span className={'tt-badge'} style={{background: connected ? 'var(--tt-ok)' : 'var(--tt-live)'}}>
                    <Icon name={connected ? 'plug-fill' : 'x-lg'}/>
                </span>
            </Hint>
        </button>
        <Hint hint={`${status.label}: ${status.reason}. Click for details.`}>
            <button
                type={'button'}
                ref={badgeRef}
                className={'tt-badge tt-badge-btn'}
                style={{background: status.color}}
                aria-label={'Coil status'}
                onClick={() => setOpen(!open)}
            ><Icon name={statusIcon(status.shape)}/></button>
        </Hint>
        <Overlay target={badgeRef.current} show={open} placement={'bottom-end'} rootClose onHide={() => setOpen(false)}>
            <Popover className={'tt-status-popover'}>
                <Popover.Body>
                    <div className={'tt-detail-row'}>
                        <span className={'tt-dot'} style={{background: connected ? 'var(--tt-ok)' : 'var(--tt-live)'}}/>
                        {connected ? 'Connected' : 'Not connected'}
                    </div>
                    <div className={'tt-detail-row'}>
                        <span className={'tt-dot'} style={{background: status.color}}/>
                        {status.label}: {status.reason}
                    </div>
                    {temp && <div className={'tt-detail-row'}>
                        <span className={'tt-dot'} style={{background: 'var(--tt-muted)'}}/>
                        Temperature {temp.value.toFixed(0)} °C (limit {temp.config.max} °C)
                    </div>}
                    {connected && coil.ud.killBitSet && <button
                        type={'button'}
                        className={'btn btn-danger btn-sm w-100 mt-2'}
                        onClick={() => {
                            actions.setKill(coil.id, false);
                            model.log('info', 'Kill bit reset', coil.id);
                            setOpen(false);
                        }}
                    >Reset kill bit</button>}
                    <button
                        type={'button'}
                        className={'btn btn-outline-secondary btn-sm w-100 mt-2'}
                        onClick={() => {
                            model.openTab(coil.id);
                            setOpen(false);
                        }}
                    >Open coil</button>
                </Popover.Body>
            </Popover>
        </Overlay>
    </div>;
}

/** Icon and hover text of the Playback tab: the state of the song player and the song */
function playbackTabState(media: MediaState): {icon: string, hint: string, playing: boolean} {
    if (media.type === MediaFileType.none) {
        return {hint: 'No song loaded', icon: 'stop-fill', playing: false};
    } else if (isPlaying(media)) {
        return {hint: `Playing: ${media.title}`, icon: 'play-fill', playing: true};
    } else if (isPaused(media)) {
        return {hint: `Paused: ${media.title}`, icon: 'pause-fill', playing: false};
    } else {
        return {hint: `Stopped: ${media.title}`, icon: 'stop-fill', playing: false};
    }
}

/** The Playback tab and one tab per coil */
export function CoilTabs(props: {model: ScreenModel, tab: TabKey}) {
    const playback = playbackTabState(props.model.media);
    return <div className={'tt-tabs'} role={'tablist'}>
        <div className={'tt-tab' + (props.tab === 'play' ? ' tt-tab-active' : '') +
            (playback.playing ? ' tt-tab-playing' : '')}>
            <Hint hint={playback.hint}>
                <button type={'button'} className={'tt-tab-main'} onClick={() => props.model.openTab('play')}>
                    <Icon name={playback.icon} className={'tt-tab-state-icon'}/>Playback
                </button>
            </Hint>
        </div>
        {props.model.coils.map((coil) => <CoilTab
            key={coil.id}
            model={props.model}
            coil={coil}
            active={props.tab === coil.id}
        />)}
    </div>;
}
