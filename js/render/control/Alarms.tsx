import React from "react";
import {Button} from "react-bootstrap";
import {UD3AlarmLevel} from "../../common/constants";
import {UD3Alarm} from "../../common/IPCConstantsToRenderer";
import {TTComponent} from "../TTComponent";

export interface AlarmProps {
    alarms: UD3Alarm[];
    close: () => any;
}

type AlarmFilter = UD3AlarmLevel | 'all';

interface AlarmState {
    filter: AlarmFilter;
}

const ALARM_LEVELS: Array<{level: UD3AlarmLevel, label: string}> = [
    {level: UD3AlarmLevel.info, label: 'Info'},
    {level: UD3AlarmLevel.warn, label: 'Warning'},
    {level: UD3AlarmLevel.alarm, label: 'Alarm'},
    {level: UD3AlarmLevel.critical, label: 'Critical'},
];

export function getAlarmColor(severity: UD3AlarmLevel, classPrefix: string) {
    switch (severity) {
        case UD3AlarmLevel.info:
            return '';
        case UD3AlarmLevel.warn:
            return classPrefix + '-warning';
        case UD3AlarmLevel.alarm:
        case UD3AlarmLevel.critical:
            return classPrefix + '-danger';
        default:
            severity satisfies never;
    }
}

function getSeverityName(severity: UD3AlarmLevel) {
    switch (severity) {
        case UD3AlarmLevel.info:
            return 'Info';
        case UD3AlarmLevel.warn:
            return 'Warning';
        case UD3AlarmLevel.alarm:
            return 'Alarm';
        case UD3AlarmLevel.critical:
            return 'Critical';
        default:
            severity satisfies never;
    }
}

function getSeverityClass(severity: UD3AlarmLevel) {
    switch (severity) {
        case UD3AlarmLevel.info:
            return 'tt-alarm-info';
        case UD3AlarmLevel.warn:
            return 'tt-alarm-warn';
        case UD3AlarmLevel.alarm:
            return 'tt-alarm-alarm';
        case UD3AlarmLevel.critical:
            return 'tt-alarm-critical';
        default:
            severity satisfies never;
    }
}

function formatTimestamp(timestamp: number) {
    if (!Number.isFinite(timestamp)) {
        return '—';
    }
    const totalMs = Math.max(0, Math.floor(timestamp));
    const hours = Math.floor(totalMs / 3600000);
    const minutes = Math.floor((totalMs % 3600000) / 60000);
    const seconds = Math.floor((totalMs % 60000) / 1000);
    const millis = totalMs % 1000;
    const pad = (value: number, width = 2) => value.toString().padStart(width, '0');
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${pad(millis, 3)}`;
}

export class Alarms extends TTComponent<AlarmProps, AlarmState> {
    constructor(props: AlarmProps) {
        super(props);
        this.state = {filter: 'all'};
    }

    public render(): React.ReactNode {
        const alarms = [...this.props.alarms].sort((a, b) => b.timestamp - a.timestamp);
        const filtered = this.state.filter === 'all'
            ? alarms
            : alarms.filter(alarm => alarm.level === this.state.filter);
        const counts = new Map<AlarmFilter, number>();
        counts.set('all', alarms.length);
        for (const {level} of ALARM_LEVELS) {
            counts.set(level, alarms.filter(alarm => alarm.level === level).length);
        }

        return <div className={'tt-alarm-panel'}>
            <div className={'tt-alarm-toolbar'}>
                <div>
                    <div className={'tt-alarm-title'}>Alarm log</div>
                    <div className={'tt-alarm-subtitle'}>
                        {alarms.length === 0 ? 'No events recorded' : `${alarms.length} events · newest first`}
                    </div>
                </div>
                <Button size={'sm'} variant={'warning'} onClick={this.props.close}>Close</Button>
            </div>

            <div className={'tt-alarm-filters'}>
                <button
                    className={'tt-alarm-filter' + (this.state.filter === 'all' ? ' active' : '')}
                    onClick={() => this.setState({filter: 'all'})}
                >
                    All <span>{counts.get('all')}</span>
                </button>
                {ALARM_LEVELS.map(({level, label}) =>
                    <button
                        key={level}
                        className={'tt-alarm-filter ' + getSeverityClass(level) +
                            (this.state.filter === level ? ' active' : '')}
                        onClick={() => this.setState({filter: level})}
                    >
                        {label} <span>{counts.get(level) || 0}</span>
                    </button>,
                )}
            </div>

            <div className={'tt-alarm-list'}>
                {filtered.length === 0
                    ? <div className={'tt-alarm-empty'}>
                        {alarms.length === 0 ? 'No alarms have been recorded.' : 'No alarms match this filter.'}
                    </div>
                    : filtered.map((alarm, index) => this.makeRow(alarm, index))}
            </div>

            <div className={'tt-alarm-footer'}>
                <span>Timestamps are relative to controller boot.</span>
                <Button size={'sm'} onClick={this.props.close}>Close</Button>
            </div>
        </div>;
    }

    private makeRow(alarm: UD3Alarm, id: number) {
        const severityClass = getSeverityClass(alarm.level);
        return <div className={'tt-alarm-row ' + severityClass} key={id}>
            <div className={'tt-alarm-severity'}>
                <span className={'tt-alarm-severity-dot'}/>
                <span>{getSeverityName(alarm.level)}</span>
            </div>
            <div className={'tt-alarm-content'}>
                <div className={'tt-alarm-message'}>{alarm.message}</div>
                <div className={'tt-alarm-meta'}>
                    <span>T+{formatTimestamp(alarm.timestamp)}</span>
                    {alarm.value !== undefined &&
                        <span>Value: {typeof alarm.value === 'number'
                            ? alarm.value.toLocaleString()
                            : alarm.value}</span>}
                </div>
            </div>
        </div>;
    }
}
