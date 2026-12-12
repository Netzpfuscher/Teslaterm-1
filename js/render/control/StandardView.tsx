import React from "react";
import {MediaFileType} from "../../common/MediaTypes";
import {DEFAULT_VOLUME} from "../../common/MixerTypes";
import {Hint, Icon} from "../TTWidgets";
import {actions} from "./Actions";
import {
    busVoltage,
    CoilInfo,
    coilColor,
    coilName,
    findMeter,
    meterDecimals,
    meterUnit,
    isArmed,
    isConnected,
    isHot,
    temperature,
} from "./CoilModel";
import {ArcGauge, HFader, HoldButton, isKeyboardClick, StatusPill} from "./Controls";
import {Playlist, useFilePicker} from "./playback/MusicPanel";
import {coilDuty, formatTime, isPaused, isPlaying, positionNow, ScreenModel, useOptimistic, useTicker} from "./ScreenModel";
import {PlayPauseButton} from "./playback/MusicPanel";
import {SeekBar} from "./playback/SeekBar";
import {LiveInputBar} from "./playback/LivePanel";
import {useMidiEditState} from "./playback/TrackTools";
import {shortcutText} from "./Shortcuts";
import {PreviewToggle} from "./FaderBank";
import {BurstControls} from "./playback/TRPanel";

/**
 * Simplified view of the same state for beginners and single-coil users (docs 03). Safety controls are the same as in
 * the advanced view; scope, gauge sidebar, sound presets, SID details and the X-Touch stay in Advanced.
 */
export interface StandardViewProps {
    model: ScreenModel;
    trRunning: boolean;
    // Resets track volumes/mutes for this session without saving it as the song's setting
    ignoreCustomSettings: () => any;
}

const SINGLE_ARM_MS = 600;

function powerLabel(model: ScreenModel) {
    return model.mode !== 'tr' ? 'Power (duty cycle)' : 'Ontime limit';
}

/** Music mode: duty cycle of one coil. With one coil it sets the coil and the master together (master at 100 %). */
function DutyPower(props: {model: ScreenModel, coil: CoilInfo, single: boolean}) {
    const {model, coil} = props;
    const duty = coilDuty(model, coil);
    const shown = props.single ? duty.real : duty.value;
    const [value, setValue] = useOptimistic(shown);
    return <HFader
        label={powerLabel(model)}
        unit={duty.known ? '%' : '% of max'}
        value={value}
        min={0}
        max={duty.max}
        step={duty.known ? 0.1 : 1}
        defaultValue={0}
        allowReset={model.allowReset}
        disabled={!isConnected(coil)}
        color={coilColor(coil.index)}
        format={(v) => v.toFixed(duty.known ? 1 : 0)}
        hint={'Power: the share of time the coil is switched on (duty cycle), ' +
            (duty.known ? `up to the coil's limit of ${duty.max} %.` : 'in % of the coil\'s limit.') +
            (props.single ? '' : ' "Power, all coils" scales it.') + ' Double-click resets to 0.'}
        onChange={(v) => {
            setValue(v);
            actions.setCoilDuty(coil.id, duty.max > 0 ? v / duty.max : 0);
            if (props.single) {
                model.setMasterDuty(1);
            }
        }}
    />;
}

/** With one coil, the power fader sets coil ontime and master limit together, so it is the real ontime */
function SingleCoilPower(props: {model: ScreenModel, coil: CoilInfo, label: string}) {
    const {model, coil} = props;
    if (model.mode !== 'tr') {
        return <DutyPower model={model} coil={coil} single={true}/>;
    }
    const max = coil.sliders?.maxOntime || 0;
    const real = Math.min(coil.sliders?.ontimeAbs || 0, model.masterOntime);
    const [value, setValue] = useOptimistic(real);
    return <HFader
        label={props.label}
        unit={'µs'}
        value={value}
        min={0}
        max={max}
        defaultValue={0}
        allowReset={model.allowReset}
        disabled={!isConnected(coil) || max === 0}
        color={coilColor(coil.index)}
        format={(v) => v.toFixed(0)}
        hint={`Power: how long each pulse lasts (ontime), up to the coil's limit of ${max} µs. ` +
            'Double-click resets to 0.'}
        onChange={(v) => {
            setValue(v);
            actions.setCoilOntime(coil.id, v);
            model.setMasterOntime(v);
        }}
    />;
}

function CoilPower(props: {model: ScreenModel, coil: CoilInfo}) {
    const {model, coil} = props;
    if (model.mode !== 'tr') {
        return <DutyPower model={model} coil={coil} single={false}/>;
    }
    const max = coil.sliders?.maxOntime || 0;
    const [value, setValue] = useOptimistic(coil.sliders?.ontimeAbs || 0);
    return <HFader
        label={powerLabel(model)}
        unit={'µs'}
        value={value}
        min={0}
        max={max}
        defaultValue={0}
        allowReset={model.allowReset}
        disabled={!isConnected(coil) || max === 0}
        color={coilColor(coil.index)}
        format={(v) => v.toFixed(0)}
        hint={`Power: ontime of this coil, up to its limit of ${max} µs. "Power, all coils" limits it further.`}
        onChange={(v) => {
            setValue(v);
            actions.setCoilOntime(coil.id, v);
        }}
    />;
}

function CoilCard(props: {model: ScreenModel, coil: CoilInfo}) {
    const {model, coil} = props;
    const ui = model.ui(coil.id);
    const armed = isArmed(coil);
    const problem = !isConnected(coil) ? 'Not connected' :
        !coil.ud.busControllable ? 'This UD3 has no bus control' :
        coil.ud.killBitSet ? 'Reset the kill bit first' :
        ui.keptOff ? 'Kept off (switch it back on in the Advanced view)' : undefined;
    return <div className={'tt-std-card'} style={{borderLeftColor: coilColor(coil.index)}}>
        <div className={'tt-std-card-name'}>
            <div className={'tt-std-card-title'}>{model.single ? 'Coil' : coilName(coil)}</div>
            <StatusPill status={model.status(coil)}/>
        </div>
        <div className={'tt-grow'}>
            {model.single ?
                <SingleCoilPower model={model} coil={coil} label={powerLabel(model)}/> :
                <CoilPower model={model} coil={coil}/>}
        </div>
        <PreviewToggle model={model} coil={coil} big/>
        <Hint hint={'Mute: this coil stays silent'}>
            <button
                type={'button'}
                className={'tt-square tt-square-big' + (ui.muted ? ' tt-square-on tt-square-warn' : '')}
                aria-pressed={ui.muted}
                aria-label={'Mute'}
                onClick={() => model.setUI(coil.id, {muted: !ui.muted})}
            >M</button>
        </Hint>
        {armed ?
            <Hint hint={'Armed (bus charged). Use "Disarm all" in the top bar or the E-stop to disarm.'}>
                <span
                    className={'tt-square tt-square-big tt-square-on tt-square-live tt-square-indicator'}
                    role={'img'}
                    aria-label={'Armed'}
                ><Icon name={'lightning-charge-fill'}/></span>
            </Hint> :
            <HoldButton
                holdMs={SINGLE_ARM_MS}
                className={'tt-square tt-square-big tt-square-arm'}
                fill={'up'}
                label={'Hold to arm'}
                hint={problem || 'Hold to arm: charges the bus so the coil can fire'}
                disabled={!!problem}
                onTooShort={() => model.flash('Hold the button to arm')}
                onComplete={() => {
                    actions.arm(coil.id);
                    model.log('info', 'Armed', coil.id);
                }}
            ><Icon name={'lightning-charge'}/></HoldButton>}
    </div>;
}

function MasterCard(props: {model: ScreenModel}) {
    const {model} = props;
    return <div className={'tt-std-card tt-std-master'}>
        <div className={'tt-std-card-name'}><div className={'tt-std-card-title tt-text-accent'}>Master</div></div>
        <div className={'tt-grow'}>
            {model.mode !== 'tr' ? <HFader
                label={'Power, all coils'}
                unit={'%'}
                value={model.masterDuty * 100}
                min={0}
                max={100}
                defaultValue={0}
                allowReset={model.allowReset}
                format={(v) => v.toFixed(0)}
                hint={'Scales the power (duty cycle) of every coil: 100 % = each coil\'s own fader. ' +
                    'Double-click resets to 0.'}
                onChange={(v) => model.setMasterDuty(v / 100)}
            /> : <HFader
                label={'Ontime limit, all coils'}
                unit={'µs'}
                value={model.masterOntime}
                min={0}
                max={model.maxOntime}
                defaultValue={0}
                allowReset={model.allowReset}
                disabled={model.maxOntime === 0}
                format={(v) => v.toFixed(0)}
                hint={'No coil fires longer than this, whatever its own fader says. Double-click resets to 0.'}
                onChange={model.setMasterOntime}
            />}
        </div>
    </div>;
}

function GaugeGroup(props: {model: ScreenModel, coil: CoilInfo}) {
    const {model, coil} = props;
    const color = coilColor(coil.index);
    const bus = busVoltage(coil);
    const temp = temperature(coil);
    const primary = findMeter(coil, 'Primary');
    const power = findMeter(coil, 'Power');
    const realOntime = Math.min(coil.sliders?.ontimeAbs || 0, model.masterOntime);
    return <div className={'tt-std-gauges'} style={{borderColor: color}}>
        <div className={'tt-std-gauges-title'} style={{color}}>{model.single ? 'Coil' : coilName(coil)}</div>
        <div className={'tt-std-gauge-row'}>
            <ArcGauge name={'Bus voltage'} unit={meterUnit(bus) ?? 'V'} decimals={meterDecimals(bus)} color={color}
                value={bus?.value || 0} min={0} max={bus?.config.max || 400}/>
            <ArcGauge name={'Temperature'} unit={meterUnit(temp) ?? '°C'} decimals={meterDecimals(temp)} color={color}
                arcColor={isHot(coil) ? 'var(--tt-warn-strong)' : undefined}
                value={temp?.value || 0} min={0} max={temp?.config.max || 100}/>
            <ArcGauge name={'Primary current'} unit={meterUnit(primary) ?? 'A'} decimals={meterDecimals(primary)}
                color={color} value={primary?.value || 0} min={0} max={primary?.config.max || 1000}/>
            {model.mode !== 'tr' ?
                <ArcGauge name={'Power'} unit={meterUnit(power) ?? 'kW'} decimals={meterDecimals(power)} color={color}
                    value={power?.value || 0} min={0} max={power?.config.max || 1}/> :
                <ArcGauge name={'Ontime'} unit={'µs'} decimals={0} color={color} value={realOntime} min={0}
                    max={coil.sliders?.maxOntime || 400}/>}
        </div>
    </div>;
}

function Transport(props: {model: ScreenModel}) {
    const {media} = props.model;
    const playing = isPlaying(media);
    useTicker(playing);
    const position = positionNow(media);
    return <div className={'tt-std-panel'}>
        <div className={'tt-std-transport'}>
            <PlayPauseButton media={media} className={'tt-transport-big'}/>
            <Hint hint={'Stop'}>
                <button
                    type={'button'}
                    className={'tt-transport-btn tt-transport-big'}
                    aria-label={'Stop'}
                    disabled={!playing && !isPaused(media)}
                    onClick={actions.stopMedia}
                ><Icon name={'stop-fill'}/></button>
            </Hint>
            <div className={'tt-std-song'}>
                <div className={'tt-std-song-name'}>{media.type === MediaFileType.none ? 'No song loaded' : media.title}</div>
                <div className={'tt-mono tt-text-muted'}>
                    {formatTime(position)} / {formatTime(media.durationMs)}{isPaused(media) ? ' · paused' : ''}
                </div>
            </div>
        </div>
        <SeekBar media={media}/>
    </div>;
}

function WhoPlaysWhat(props: {model: ScreenModel}) {
    const {model} = props;
    const tracks = model.mixer.tracks.filter((t) => t.id !== 'sidSpecial');
    if (model.media.type === MediaFileType.none) {
        return null;
    }
    return <div className={'tt-std-panel'}>
        <div className={'tt-section-row'}>
            <span className={'tt-panel-title'}>{model.single ? 'Tracks to play' : 'Who plays what'}</span>
            <span className={'tt-note'}>{model.media.type === MediaFileType.midi && !model.media.presetProblem ?
                'Tracks play their VMS presets' : 'All tracks play as a plain square wave'}</span>
        </div>
        {tracks.length === 0 && <div className={'tt-empty-note'}>This song has no tracks.</div>}
        {tracks.map((track) => <div className={'tt-std-track'} key={String(track.id)}>
            <span className={'tt-grow'}>{track.name}</span>
            {model.coils.map((coil) => {
                const on = !(track.perCoil[coil.id] || DEFAULT_VOLUME).muted;
                const label = model.single ? (on ? 'Plays' : 'Silent') : coilName(coil);
                return <Hint
                    key={coil.id}
                    hint={on ? `${track.name} plays on ${coilName(coil)}. Click to silence it there.` :
                        `${track.name} is silent on ${coilName(coil)}. Click to let it play there.`}
                >
                    <button
                        type={'button'}
                        className={'tt-std-route' + (on ? ' tt-std-route-on' : '')}
                        aria-pressed={on}
                        onClick={() => actions.setVolume({coil: coil.id, channel: track.id}, {muted: on})}
                    >
                        <span
                            className={'tt-check' + (on ? ' tt-check-on' : '')}
                            style={{borderColor: coilColor(coil.index), background: on ? coilColor(coil.index) : ''}}
                        >{on && <Icon name={'check-lg'}/>}</span>
                        {label}
                    </button>
                </Hint>;
            })}
        </div>)}
    </div>;
}

function TRControls(props: {model: ScreenModel, trRunning: boolean}) {
    const {model} = props;
    const sliders = model.coils.find((c) => c.sliders)?.sliders;
    const [bps, setBps] = useOptimistic(sliders?.bps ?? 20);
    const usable = model.coils.filter((c) => !model.ui(c.id).keptOff);
    const start = () => {
        model.setMasterOntime(0);
        if (model.single) {
            model.coils.forEach((c) => actions.setCoilOntime(c.id, 0));
        }
        model.coils.forEach((c) => actions.setTR(c.id, !model.ui(c.id).keptOff));
        model.log('info', 'TR started');
    };
    return <div className={'tt-std-panel tt-std-tr'}>
        <div className={'tt-std-tr-faders'}>
        <HFader
            label={'Frequency'}
            unit={'Hz'}
            value={bps}
            min={20}
            max={sliders?.maxBPS || 1000}
            defaultValue={20}
            allowReset={model.allowReset}
            format={(v) => v.toFixed(0)}
            hint={'How often the coil fires per second. Double-click resets to 20 Hz.'}
            onChange={(v) => {
                setBps(v);
                actions.setBPS(v);
            }}
        />
        {model.single ?
            <SingleCoilPower model={model} coil={model.coils[0]} label={'Ontime'}/> :
            <HFader
                label={'Ontime, all coils'}
                unit={'µs'}
                value={model.masterOntime}
                min={0}
                max={model.maxOntime}
                defaultValue={0}
                allowReset={model.allowReset}
                format={(v) => v.toFixed(0)}
                hint={'How long each pulse lasts at most, for all coils. Double-click resets to 0.'}
                onChange={model.setMasterOntime}
            />}
        </div>
        <div className={'tt-std-tr-side'}>
        <BurstControls model={model}/>
        <div className={'tt-tr-start'}>
            {props.trRunning ?
                <Hint hint={`Stop TR (${shortcutText('playPause')})`} className={'tt-grow'}>
                    <button
                        type={'button'}
                        className={'btn btn-secondary tt-big-btn w-100'}
                        onClick={() => model.coils.forEach((c) => actions.setTR(c.id, false))}
                    ><Icon name={'stop-fill'}/> Stop TR <span className={'tt-kbd'}>Space</span></button>
                </Hint> :
                <Hint hint={'Start TR. The ontime is set to 0 µs first; then bring it up.'} className={'tt-grow'}>
                    <button
                        type={'button'}
                        className={'btn btn-outline-primary tt-big-btn w-100'}
                        disabled={usable.length === 0}
                        onClick={(ev) => !isKeyboardClick(ev) && start()}
                    ><Icon name={'play-fill'}/> Start TR</button>
                </Hint>}
        </div>
        <div className={'tt-note'}>Start TR sets the ontime to 0 µs, then bring it up.</div>
        </div>
    </div>;
}

export function StandardView(props: StandardViewProps) {
    const {model} = props;
    const [picker, openFiles] = useFilePicker();
    // Song settings only the Advanced view can change (track volumes usually come from the file itself): named in a
    // banner, since they still apply here
    const editState = useMidiEditState();
    const tracks = model.media.type !== MediaFileType.none ? model.mixer.tracks.filter((t) => t.id !== 'sidSpecial') : [];
    const mutedTracks = tracks.filter((t) => t.volume.muted).length;
    const perCoilVolumes = tracks.some((t) => Object.values(t.perCoil).some((v) => !v.muted && v.volumePercent !== 100));
    const sustainOff = model.media.type === MediaFileType.midi ? editState.sustainOff.length : 0;
    const customParts = [
        mutedTracks > 0 ? `${mutedTracks} muted track${mutedTracks === 1 ? '' : 's'}` : undefined,
        perCoilVolumes ? 'track volumes per coil' : undefined,
        sustainOff > 0 ? `sustain pedal ignored on ${sustainOff} track${sustainOff === 1 ? '' : 's'}` : undefined,
    ].filter((p) => p !== undefined);
    const custom = customParts.length > 0;
    return <div className={'tt-standard'}>
        {picker}
        {model.mode === 'music' && custom && <div className={'tt-log-prompt'}>
            This song has settings from the Advanced view that still apply here: {customParts.join(', ')}.
            <span className={'tt-spacer'}/>
            {mutedTracks > 0 && <Hint hint={'Let all tracks play for now. The saved settings of the song stay as ' +
                'they are.'}>
                <button type={'button'} className={'btn btn-outline-primary btn-sm'} onClick={props.ignoreCustomSettings}>
                    Unmute for now
                </button>
            </Hint>}
        </div>}
        {model.mode === 'music' && model.media.type === MediaFileType.midi && model.media.presetProblem &&
            <div className={'tt-log-prompt'}>
                This MIDI file isn't prepared for the loaded VMS presets ({model.media.presetProblem}), so all tracks
                play the default preset. Choose presets for its tracks in the Advanced view to prepare it.
            </div>}
        <div className={'tt-std-top'}>
            {model.mode === 'music' && <Playlist model={model} openFiles={openFiles}/>}
            <div className={'tt-std-main'}>
                {model.mode === 'live' ? <LiveInputBar/> : model.mode === 'music' ? <>
                    <Transport model={model}/>
                    {model.media.type === MediaFileType.none ?
                        <div className={'tt-load-card'}>
                            <Icon name={'music-note-beamed'} className={'tt-load-icon'}/>
                            <div className={'tt-load-title'}>Load a song</div>
                            <div className={'tt-load-text'}>
                                Open MIDI or SID files to add them to the playlist. You can also drop files anywhere
                                on this window.
                            </div>
                            <button type={'button'} className={'btn btn-primary'} onClick={openFiles}>Open file…</button>
                        </div> :
                        <WhoPlaysWhat model={model}/>}
                </> : <TRControls model={model} trRunning={props.trRunning}/>}
            </div>
        </div>
        <div className={'tt-std-row'}>
            {model.coils.map((coil) => <CoilCard key={coil.id} model={model} coil={coil}/>)}
            {!model.single && model.mode !== 'tr' && <MasterCard model={model}/>}
        </div>
        <div className={'tt-std-row'}>
            {model.coils.map((coil) => <GaugeGroup key={coil.id} model={model} coil={coil}/>)}
            {!model.single && model.mode !== 'tr' && <div className={'tt-std-spacer'}/>}
        </div>
    </div>;
}
