import { Form } from "react-bootstrap";
import {allFREvents, FREventSet, FRDisplayEventType, getEventTypeDesc} from "../../common/FlightRecorderTypes";
import {TTComponent} from "../TTComponent";

export interface FRFilter {
    selectedTypes: FREventSet;
    showToUD3: boolean;
    showToTT: boolean;
}

export interface EventSelectorProps {
    availableTypes: FREventSet;
    filter: FRFilter;
    setFilter: (ev: Partial<FRFilter>) => any;
    // Events the list shows with this filter, and in all
    shownCount: number;
    totalCount: number;
}

export class EventFilter extends TTComponent<EventSelectorProps, {}> {
    public constructor(props) {
        super(props);
    }

    public render() {
        const shownEvents = allFREvents.filter(e => this.props.availableTypes[e]);
        return (
            <Form>
                <div className={'tt-fr-filter-count'}>
                    Showing {this.props.shownCount.toLocaleString()} of {this.props.totalCount.toLocaleString()} events
                </div>
                <Form.Label>Type</Form.Label>
                <Form.Group>
                    {shownEvents.map((ev, i) => <Form.Check
                        id={'tt-fr-type-' + ev}
                        label={getEventTypeDesc(ev)}
                        title={`Show or hide the events of type "${getEventTypeDesc(ev)}" in the list`}
                        checked={this.props.filter.selectedTypes[ev]}
                        onChange={() => this.toggleType(ev)}
                        key={i}
                    />)}
                </Form.Group>
                <Form.Label>Direction</Form.Label>
                <Form.Group>
                    <Form.Check
                        id={'tt-fr-to-ud3'}
                        label={'To UD3'}
                        title={'Show what Teslaterm sent to the UD3 (the coil\'s controller)'}
                        checked={this.props.filter.showToUD3}
                        onChange={ev => this.props.setFilter({showToUD3: ev.currentTarget.checked})}
                    />
                    <Form.Check
                        id={'tt-fr-from-ud3'}
                        label={'From UD3'}
                        title={'Show what the UD3 (the coil\'s controller) sent to Teslaterm'}
                        checked={this.props.filter.showToTT}
                        onChange={ev => this.props.setFilter({showToTT: ev.currentTarget.checked})}
                    />
                </Form.Group>
            </Form>
        );
    }

    private toggleType(type: FRDisplayEventType) {
        const oldTypes = this.props.filter.selectedTypes;
        this.props.setFilter({selectedTypes: {...oldTypes, [type]: !oldTypes[type]}});
    }
}
