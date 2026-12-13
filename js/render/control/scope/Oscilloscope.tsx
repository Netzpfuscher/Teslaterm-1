import React, {useEffect, useRef, useState} from "react";
import {CloseButton, Nav, Tab} from "react-bootstrap";
import {CoilID} from "../../../common/constants";
import {NumericTelemetryMetadata} from "../../../common/TelemetryTypes";
import {
    getToRenderIPCPerCoil,
    IPC_CONSTANTS_TO_RENDERER,
    MediaState,
    ScopeLine,
    ScopeText,
} from "../../../common/IPCConstantsToRenderer";
import {MediaFileType, PlayerActivity} from "../../../common/MediaTypes";
import {useIPCListener} from "../../TTComponent";
import {ControlledDraw, ControlledDrawProps, DrawCommand} from "./ControlledDraw";
import {MediaProgress} from "./MediaProgress";
import {QCWRamp} from "./QCWRamp";
import {ScopeSettings} from "./ScopeSettings";
import {CursorOverlay, CursorState, MeasurementPanel, useMeasurementSettings} from "./Measurements";
import {MemoryOverview} from "./MemoryOverview";
import {DEFAULT_VIEW, isDefaultView, ScopeView, withClampedView, xToSample} from "./ScopeView";
import {ScopeStore, useScopeStore, useStoredRef, useStoredState} from "./ScopeStore";
import {NUM_HORIZONTAL_DIVS, OscilloscopeTrace} from "./Trace";
import {Traces} from "./Traces";
import {
    formatTimebase, RunState, RunStopButton, TriggerControls, TriggerSettings, useTickRate, useTrigger,
} from "./Trigger";
import {Hint, Icon} from "../../TTWidgets";

export const TRACE_COLORS: string[] = [
    "#f8fafc",
    "#fb7185",
    "#60a5fa",
    "#34d399",
    "#fbbf24",
    "#c084fc",
    "#22d3ee",
    "#f472b6",
    "#64748b",
];

export type ScopeState = 'live' | 'idle' | 'nolink';

export interface OscilloscopeProps {
    coil: CoilID;
    isQCW: boolean;
    // Shown as a pill in the toolbar
    state?: ScopeState;
}

const STATE_LABEL: {[state in ScopeState]: string} = {idle: 'IDLE', live: 'LIVE', nolink: 'NO LINK'};

function useControlledDraw(
    coil: CoilID, setTab: (newTab: number) => void,
): [ControlledDrawProps[], (toDelete: number) => void] {
    const [controlledDraws, setControlledDraws] = useState<ControlledDrawProps[]>([]);
    const channels = getToRenderIPCPerCoil(coil);
    useIPCListener(channels.scope.startControlled, (title) => {
        setTab(-1);
        setControlledDraws((old) => [...old, {commandList: [], title}]);
    });
    const addDrawCommand = (newCommand: DrawCommand) => setControlledDraws((oldDraws) => {
        const newControlled = [...oldDraws];
        const oldProps = newControlled[newControlled.length - 1];
        const withNewCommand = [...oldProps.commandList, newCommand];
        newControlled[newControlled.length - 1] = {commandList: withNewCommand, title: oldProps.title};
        return newControlled;
    });
    useIPCListener(channels.scope.drawString, (data: ScopeText) => addDrawCommand({data, type: "text"}));
    useIPCListener(channels.scope.drawLine, (data: ScopeLine) => addDrawCommand({data, type: "line"}));
    const deleteIndex = (toDelete: number) => {
        setControlledDraws(controlledDraws.filter((_, i) => toDelete !== i));
    };
    return [controlledDraws, deleteIndex];
}

interface TitledTab {
    content: React.ReactNode;
    title: string;
    closeTab?: () => void;
}

function TabContentWrapper(props: {content: TitledTab[]}) {
    return <div className={'tt-tabs-body'}>
        <Tab.Content>
            {props.content.map((child, i) => <Tab.Pane eventKey={i} className={'tt-tabs-body-inner'} key={i}>
                {child.content}
            </Tab.Pane>)}
        </Tab.Content>
    </div>;
}

function TabHeaderWrapper(props: {content: TitledTab[]}) {
    return <div className={'tt-tabs-top'}>
        <Nav variant="tabs">{props.content.map((tab, i) => <Nav.Item key={i}>
            <Nav.Link eventKey={i} href="#">
                {tab.title}
                {tab.closeTab && <CloseButton onClick={(ev) => {
                    ev.stopPropagation();
                    tab.closeTab();
                }}/>}
            </Nav.Link>
        </Nav.Item>)}</Nav>
    </div>;
}

function TabWrapper(props: {tabs: TitledTab[], currentTab: number, setTab: (t: number) => void}) {
    if (props.tabs.length === 1) {
        return props.tabs[0].content;
    }
    return <Tab.Container
        defaultActiveKey={0}
        transition={false}
        onSelect={(key) => props.setTab(parseInt(key, 10))}
        activeKey={props.currentTab}
    >
        <div className={'tt-tabs-full'}>
            <TabHeaderWrapper content={props.tabs}/>
            <TabContentWrapper content={props.tabs}/>
        </div>
    </Tab.Container>;
}

function MainOscilloscope(props: {
    traces: OscilloscopeTrace[], media: MediaState, clearStats: () => void, state: ScopeState, totalTicks: number,
    sources?: NumericTelemetryMetadata[], selected?: string[], onSelectSource?: (channel: number, name: string) => any,
    // Keeps the samples and the state of the screen, so popping the scope out or back in loses nothing
    store: ScopeStore,
}) {
    const store = props.store;
    const [hidden, setHidden] = useStoredState(store, 'hidden', new Set<string>());
    const [cursors, setCursors] = useStoredState<CursorState>(store, 'cursors', {});
    const measureSettings = useMeasurementSettings();
    const [view, setRawView] = useStoredState<ScopeView>(store, 'view', DEFAULT_VIEW);
    // STOP pressed: the picture is held (the memory keeps recording)
    const [stopped, setStopped] = useStoredState(store, 'stopped', false);
    // Size of the picture in pixels
    const [size, setSize] = useState({height: 400, width: 600});
    const realTraces = props.traces.filter(t => t !== undefined);
    const history = realTraces.reduce((most, t) => Math.max(most, t.history), 0);
    const setView = (next: ScopeView) => setRawView(withClampedView(next, size.width, history));
    const resetView = () => setRawView(DEFAULT_VIEW);
    const trigger = useTrigger(realTraces, props.totalTicks, store);
    const tickRate = useTickRate(props.totalTicks);
    const held = stopped || trigger.state.phase === 'triggered';
    const runState: RunState = held ? 'stop' : trigger.state.phase === 'armed' ? 'wait' :
        trigger.state.phase === 'capturing' ? 'triggered' : 'run';
    // A held picture, or one scrolled back: the picture (and the cursors) stay on the samples they show instead of
    // rolling
    const lastTicks = useStoredRef(store, 'view-ticks', props.totalTicks);
    useEffect(() => {
        const added = props.totalTicks - lastTicks.current;
        lastTicks.current = props.totalTicks;
        if (added > 0 && (view.panSamples > 0 || held)) {
            setRawView((old) => withClampedView({...old, panSamples: old.panSamples + added}, size.width, history));
            setCursors((old) => old.time ? {...old, time: [old.time[0] + added, old.time[1] + added]} : old);
        }
    }, [props.totalTicks]);
    const runOrStop = () => {
        if (runState === 'stop') {
            // Run: back to the newest values
            setStopped(false);
            trigger.off();
            setRawView((old) => ({...old, panSamples: 0}));
        } else {
            setStopped(true);
            if (trigger.state.phase !== 'off') {
                trigger.off();
            }
        }
    };
    const single = (settings: TriggerSettings) => {
        setStopped(false);
        setRawView((old) => ({...old, panSamples: 0}));
        // The trigger point ends up in the middle of the screen
        trigger.arm(settings, size.width * view.samplesPerPixel / 2);
    };
    // Oldest and newest sample on the screen, in samples from the newest sample
    const screen: [number, number] = [view.panSamples, Math.max(view.panSamples, xToSample(0, size.width, view))];
    const shown = realTraces.filter((t) => !hidden.has(t.config.name));
    const triggerTrace = trigger.state.settings && trigger.state.phase !== 'off' ?
        shown.find((t) => t.config.name === trigger.state.settings.channel) : undefined;
    const markerFromRight = trigger.state.markerTick !== undefined && trigger.state.phase !== 'off' &&
        trigger.state.phase !== 'armed' ? props.totalTicks - 1 - trigger.state.markerTick : undefined;
    const latest = new Map<string, number>();
    realTraces.forEach((t) => t.latest !== undefined && latest.set(t.config.name, t.latest));
    const toggle = (name: string) => {
        const next = new Set(hidden);
        if (next.has(name)) {
            next.delete(name);
        } else {
            next.add(name);
        }
        setHidden(next);
    };
    const samplesPerDiv = size.width / NUM_HORIZONTAL_DIVS * view.samplesPerPixel;
    // Dark like an instrument screen in both themes: the controls inside follow (Bootstrap colour mode per element)
    return <div className={'tt-scope'} data-bs-theme={'dark'}>
        <div className={'tt-scope-toolbar'}>
            <div className={'tt-scope-brand'}>
                <span className={'tt-scope-title'}>Scope</span>
                <span className={'tt-scope-live-label tt-scope-state-' + props.state}>{STATE_LABEL[props.state]}</span>
            </div>
            <RunStopButton state={runState} onClick={runOrStop}/>
            <Hint hint={'Horizontal: time per division (the screen is 10 divisions wide), from the telemetry rate ' +
                'of the UD3. Zoom with the mouse wheel in the picture, scroll by dragging it.'}>
                <span className={'tt-scope-box'}>
                    <span className={'tt-scope-box-tag'}>H</span>
                    <span className={'tt-scope-box-value'}>{formatTimebase(samplesPerDiv, tickRate)}</span>
                    <span className={'tt-scope-box-sub'}>{tickRate ? `${tickRate.toFixed(1)} Sa/s` : ''}</span>
                </span>
            </Hint>
            <div className={'tt-scope-toolbar-meta'}>
                <MediaProgress {...props.media}/>
            </div>
            <Hint hint={isDefaultView(view) ? 'Default scale. Zoom with the mouse wheel in the picture ' +
                '(Ctrl+wheel: levels), scroll by dragging it or with Shift+wheel.' :
                'Back to the default scale: the newest samples at the right edge, one sample per pixel, each ' +
                'channel over its full range (or double-click the picture)'}>
                <button
                    type={'button'}
                    className={'tt-scope-box tt-scope-box-btn-wide' + (isDefaultView(view) ? '' : ' tt-scope-box-on')}
                    onClick={resetView}
                    aria-label={'Default scale'}
                ><Icon name={'aspect-ratio'}/> Default</button>
            </Hint>
            <TriggerControls traces={realTraces} trigger={trigger} onSingle={single}/>
        </div>
        <MemoryOverview
            traces={shown}
            view={view}
            screenWidth={size.width}
            history={history}
            setView={setView}
            markerFromRight={markerFromRight}
            ticksPerSecond={tickRate}
        />
        <div className={'tt-scope-middle-row'}>
            <div className={'tt-scope-canvas-panel'}>
                <Traces
                    traces={shown}
                    markerFromRight={markerFromRight}
                    level={triggerTrace ? {config: triggerTrace.config, value: trigger.state.settings.level} : undefined}
                    cursors={cursors}
                    view={view}
                    onSize={(width, height) => {
                        if (width !== size.width || height !== size.height) {
                            setSize({height, width});
                        }
                    }}
                />
                <CursorOverlay
                    cursors={cursors}
                    setCursors={setCursors}
                    traces={shown}
                    view={view}
                    setView={setView}
                    resetView={resetView}
                    ticksPerSecond={tickRate}
                    history={history}
                />
            </div>
            <MeasurementPanel
                traces={shown}
                cursors={cursors}
                setCursors={setCursors}
                settings={measureSettings}
                screen={screen}
                ticksPerSecond={tickRate}
                clearStats={props.clearStats}
            />
        </div>
        <ScopeSettings
            variant={'bar'}
            configs={realTraces.map((t) => t.config)}
            hidden={hidden}
            toggle={toggle}
            latest={latest}
            sources={props.sources}
            selected={props.selected}
            onSelectSource={props.onSelectSource}
        />
    </div>;
}

export function Oscilloscope(props: OscilloscopeProps) {
    const store = useScopeStore(props.coil);
    const [currentTabWrapping, setCurrentTab] = useState(0);
    const [mediaState, setMediaState] = useState<MediaState>(
        {progressPercent: 0, state: PlayerActivity.idle, title: "", type: MediaFileType.none},
    );
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.redrawMedia, setMediaState);
    const tabContents: TitledTab[] = [{
        content: <MainOscilloscope
            traces={store.traces}
            media={mediaState}
            clearStats={() => store.clearStats()}
            state={props.state || 'idle'}
            totalTicks={store.totalTicks}
            sources={store.sources}
            selected={store.usesTelemetry ? store.selected : undefined}
            onSelectSource={(channel, name) => store.selectSource(channel, name)}
            store={store}
        />,
        title: "Telemetry",
    }];
    const [qcwRamp, setQcwRamp] = useState<number[]>(undefined);
    useIPCListener(getToRenderIPCPerCoil(props.coil).qcwRamp, setQcwRamp);
    if (qcwRamp !== undefined && props.isQCW) {
        tabContents.push({content: <QCWRamp points={qcwRamp}/>, title: 'QCW ramp'});
    }
    const fixedTabs = tabContents.length;
    const [controlledDraws, deleteDraw] = useControlledDraw(props.coil, setCurrentTab);
    controlledDraws.forEach((draw, i) => tabContents.push({
        closeTab: () => closeTab(i + fixedTabs),
        content: <div className={'tt-controlled-draw'}><ControlledDraw {...draw}/></div>,
        title: draw.title,
    }));
    const currentTab = (currentTabWrapping + tabContents.length) % tabContents.length;
    const closeTab = (toClose: number) => {
        deleteDraw(toClose - fixedTabs);
        setCurrentTab(toClose < currentTab ? currentTab - 1 : currentTab);
    };
    return <TabWrapper tabs={tabContents} currentTab={currentTab} setTab={setCurrentTab}/>;
}
