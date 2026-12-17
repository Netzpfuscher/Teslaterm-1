import React, {useEffect, useMemo, useState} from "react";
import {Button, ButtonGroup, Col, Nav, Row, Tab} from "react-bootstrap";
import {
    decodeMemory,
    FRDisplayEventType,
    InitialFRState,
    mapScopeMemories,
    ParsedEvent,
    StoredScopeSnapshot,
} from "../../common/FlightRecorderTypes";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {SavedScope} from "../control/scope/Oscilloscope";
import {BLOCK} from "../control/scope/ScopeMemory";
import {ScopeStore} from "../control/scope/ScopeStore";
import {uploadFileRaw} from "../FileHelper";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";
import {EventListTab} from "./EventListTab";
import {TelemetryTab} from "./TelemetryTab";

function fromBase64(text: string) {
    const chars = atob(text);
    const bytes = new Uint8Array(chars.length);
    for (let i = 0; i < chars.length; ++i) {
        bytes[i] = chars.charCodeAt(i);
    }
    return bytes;
}

function formatSavedAt(savedAt: number) {
    return new Date(savedAt).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'medium'});
}

/** The scope's memory saved in the file (newer black box files), shown on the normal scope screen */
function SavedScopeTab(props: {scope: StoredScopeSnapshot}) {
    const store = useMemo(
        () => ScopeStore.fromSnapshot(mapScopeMemories(props.scope, (memory) => decodeMemory(memory, fromBase64))),
        [props.scope],
    );
    return <div className={'tt-fr-saved-scope'}>
        <div className={'tt-fr-saved-scope-note'}>
            Saved on {formatSavedAt(props.scope.savedAt)}: the right edge of the scope is that moment. Every
            telemetry value is in it (pick one with a channel's name): up to an hour at full resolution, older values
            as the lowest, highest and mean value of each {(BLOCK / props.scope.rate).toFixed(1)} s.
        </div>
        <SavedScope store={store} rate={props.scope.rate}/>
    </div>;
}

export function FlightRecordingScreen(props: { close: () => any; }) {
    const [events, setEvents] = useState<ParsedEvent[]>([]);
    const [scope, setScope] = useState<StoredScopeSnapshot | undefined>(undefined);
    const [tab, setTab] = useState('list');
    const [initial, setInitial] = useState<InitialFRState>({
        meterConfigs: [],
        traceConfigs: [],
    });
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.flightRecorder.fullList, (frData) => {
        setEvents(frData.events);
        setInitial(frData.initial);
        setScope(frData.scope);
        setTab(frData.scope ? 'scope' : 'list');
    });
    // Once per file: a new array on every render would make the event list rebuild everything
    const listEvents = useMemo(
        () => events.filter((event: ParsedEvent) => event.type !== FRDisplayEventType.telemetry),
        [events],
    );
    const endTime = events.length === 0 ? 0 : events[events.length - 1].time;
    return (
        <div className={'tt-fr-toplevel'}>
            <Tab.Container activeKey={tab} onSelect={(key) => setTab(key ?? 'list')}>
                <Col className={'tt-fr-shell'}>
                    <Row sm={3} className={'tt-fr-toolbar'}>
                        <Nav variant="tabs" className="flex-row">
                            {scope && <Nav.Item>
                                <Nav.Link eventKey="scope">Scope</Nav.Link>
                            </Nav.Item>}
                            <Nav.Item>
                                <Nav.Link eventKey="list">Event list</Nav.Link>
                            </Nav.Item>
                            <Nav.Item>
                                <Nav.Link eventKey="telemetry">Telemetry</Nav.Link>
                            </Nav.Item>
                        </Nav>
                        <ButtonGroup className={'tt-fr-actions'}>
                            <Button onClick={selectFileForFRViewer}>Load file</Button>
                            <Button onClick={props.close} variant={'warning'}>Close</Button>
                        </ButtonGroup>
                    </Row>
                    <Row sm={9} className={'tt-fr-body'}>
                        <Tab.Content className={'tt-fr-tab-content'}>
                            {scope && <Tab.Pane eventKey="scope">
                                <SavedScopeTab scope={scope}/>
                            </Tab.Pane>}
                            <Tab.Pane eventKey="list" style={{height: '100%', width: '100%'}}>
                                <EventListTab events={listEvents} endTime={endTime}/>
                            </Tab.Pane>
                            <Tab.Pane eventKey="telemetry">
                                <TelemetryTab events={events} initial={initial} endTime={endTime}/>
                            </Tab.Pane>
                        </Tab.Content>
                    </Row>
                </Col>
            </Tab.Container>
        </div>);
}

export function selectFileForFRViewer() {
    uploadFileRaw(['.zip']).then((file) => {
        if (file) {
            processIPC.send(IPC_CONSTANTS_TO_MAIN.loadFlightRecording, new Uint8Array(file.content));
        }
    }).catch((e) => console.error('Loading the black box recording', e));
}
