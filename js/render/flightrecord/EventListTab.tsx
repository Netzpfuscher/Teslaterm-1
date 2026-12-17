import React, {useCallback, useMemo, useState} from "react";
import {
    allFREvents,
    FRDisplayEventType,
    FREventSet,
    makeEmptyEventSet,
    ParsedEvent
} from "../../common/FlightRecorderTypes";
import {EventFilter, FRFilter} from "./EventFilter";
import {countShownEvents, FREventList} from "./EventList";

export interface FREventsTabProps {
    events: ParsedEvent[];
    endTime: number;
}

function allExceptTelemetry() {
    const result = makeEmptyEventSet();
    for (const key of allFREvents) {
        if (key !== FRDisplayEventType.telemetry) {
            result[key] = true;
        }
    }
    return result;
}

export function EventListTab(props: FREventsTabProps) {
    const [filter, setFilterState] = useState<FRFilter>({
        selectedTypes: allExceptTelemetry(),
        showToTT: true,
        showToUD3: true,
    });
    const setFilter = useCallback((f: Partial<FRFilter>) => setFilterState((old) => ({...old, ...f})), []);
    const presentTypes: FREventSet = useMemo(() => {
        const result = makeEmptyEventSet();
        for (const event of props.events) {
            if (event.type !== FRDisplayEventType.telemetry) {
                result[event.type] = true;
            }
        }
        return result;
    }, [props.events]);
    const shownCount = useMemo(() => countShownEvents(filter, props.events), [filter, props.events]);
    return (
        <div className={'tt-fr-list-tab'}>
            <EventFilter
                availableTypes={presentTypes}
                filter={filter}
                setFilter={setFilter}
                shownCount={shownCount}
                totalCount={props.events.length}
            />
            <FREventList
                filter={filter}
                events={props.events}
                endTime={props.endTime}
            />
        </div>
    );
}
