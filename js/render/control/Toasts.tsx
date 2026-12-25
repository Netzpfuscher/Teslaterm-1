import React from "react";
import {Toast, ToastContainer} from "react-bootstrap";
import {ToastSeverity} from "../../common/IPCConstantsToRenderer";
import {TTComponent} from "../TTComponent";
import {Hint, Icon} from "../TTWidgets";
import {ShownToastData} from "./ToastManager";

export interface ToastsProps {
    closeToast: (toast: ShownToastData) => any;
    toasts: ShownToastData[];
    // Notices that stay until they are answered (StickyToast), shown above the passing ones
    children?: React.ReactNode;
}

export interface StickyToastAction {
    label: string;
    // What the button does, shown on hover
    hint?: string;
    icon?: string;
    // The suggested answer (accent colour); the others are outlined
    primary?: boolean;
    onClick: () => any;
}

export interface StickyToastProps {
    title: string;
    // Bootstrap icon name
    icon?: string;
    // For information only: muted instead of the accent colour
    quiet?: boolean;
    children: React.ReactNode;
    actions: StickyToastAction[];
}

/**
 * A toast that stays until one of its buttons is pressed (the passing toasts disappear after a few seconds and have
 * no buttons). Goes into <Toasts> as a child, so it sits in the same place and looks the same.
 */
export function StickyToast(props: StickyToastProps) {
    return <Toast className={'me-2 tt-sticky-toast' + (props.quiet ? ' tt-sticky-toast-quiet' : '')} animation={false}>
        <Toast.Header closeButton={false}>
            {props.icon && <Icon name={props.icon} className={'tt-sticky-toast-icon'}/>}
            <div className={'me-auto'}>{props.title}</div>
        </Toast.Header>
        <Toast.Body>
            {props.children}
            <div className={'tt-sticky-toast-actions'}>
                {props.actions.map((action) => <Hint key={action.label} hint={action.hint} placement={'bottom'}>
                    <button
                        type={'button'}
                        className={'btn btn-sm ' + (action.primary ? 'btn-primary' : 'btn-outline-secondary')}
                        onClick={action.onClick}
                    >
                        {action.icon && <><Icon name={action.icon}/> </>}{action.label}
                    </button>
                </Hint>)}
            </div>
        </Toast.Body>
    </Toast>;
}

export class Toasts extends TTComponent<ToastsProps, {}> {
    public componentDidMount() {
    }

    public render() {
        return <ToastContainer position={'bottom-end'}>
            {this.props.children}
            {this.props.toasts.map((d, i) => this.makeToast(d))}
        </ToastContainer>;
    }

    private makeToast(data: ShownToastData) {
        return <Toast
            onClose={() => this.props.closeToast(data)}
            bg={this.getStyleFor(data.level)}
            key={data.uniqueIndex}
            className={'me-2'}
        >
            <Toast.Header>
                <div className={'me-auto'}>{data.title}</div>
                {data.occurrences > 1 && <small>Seen {data.occurrences} times</small>}
            </Toast.Header>
            <Toast.Body>{data.message}</Toast.Body>
        </Toast>;
    }

    private getStyleFor(level: ToastSeverity) {
        switch (level) {
            case ToastSeverity.info:
                return undefined;
            case ToastSeverity.warning:
                return 'warning';
            case ToastSeverity.error:
                return 'danger';
        }
    }
}
