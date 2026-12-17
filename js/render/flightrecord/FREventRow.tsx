import React, {memo} from "react";
import {FRDisplayEventType, getEventTypeDesc, ParsedEvent} from "../../common/FlightRecorderTypes";
import {UD3AlarmLevel} from "../../common/constants";

export interface FREventRowProps {
    event: ParsedEvent;
    endTime: number;
    // Position in the shown (filtered) list, for measuring the row
    position: number;
}

interface MessageText {
    // First line (wraps when long)
    desc: string;
    // Multi-line text below it, shown as it is (terminal output, UD3 info)
    below?: string;
    className?: string;
}

function alarmClass(level: UD3AlarmLevel) {
    switch (level) {
        case UD3AlarmLevel.info:
            return undefined;
        case UD3AlarmLevel.warn:
            return 'tt-fr-alarm-warn';
        case UD3AlarmLevel.alarm:
        case UD3AlarmLevel.critical:
            return 'tt-fr-alarm-danger';
        default:
            level satisfies never;
    }
}

/** What the message column shows for an event (also used to estimate the row's height) */
export function messageText(event: ParsedEvent): MessageText {
    if (event.type === FRDisplayEventType.terminal_data) {
        return {desc: event.desc, below: event.printed};
    } else if (event.type === FRDisplayEventType.event_info && event.infoObject) {
        return {desc: event.desc, below: JSON.stringify(event.infoObject, undefined, '    ')};
    } else if (event.type === FRDisplayEventType.alarm) {
        const data = event.data;
        let text = data.message;
        if (data.value !== undefined) {
            text += ` (${data.value})`;
        }
        return {desc: text, className: alarmClass(data.level)};
    } else {
        return {desc: event.desc};
    }
}

export const FREventRow = memo(function FREventRow(props: FREventRowProps) {
    const time = ((props.event.time - props.endTime) / 1e6).toFixed(4);
    const direction = props.event.toUD3 ? 'TT → UD3' : 'UD3 → TT';
    const message = messageText(props.event);
    return (
        <div className={'tt-fr-row'} data-pos={props.position}>
            <div className={'tt-fr-cell tt-fr-time'}>{time}</div>
            <div className={'tt-fr-cell'}>{getEventTypeDesc(props.event.type)}</div>
            <div className={'tt-fr-cell'}>{direction}</div>
            <div className={'tt-fr-cell tt-fr-message ' + (message.className ?? '')}>
                {message.desc}
                {message.below !== undefined && <pre>{message.below}</pre>}
            </div>
        </div>
    );
});
