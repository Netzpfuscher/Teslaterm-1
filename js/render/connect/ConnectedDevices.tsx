import {Button, Modal, Table} from "react-bootstrap";

export interface DeviceInfo {
    columns: string[];
    key: string;
    select: () => any;
}

export interface ConnectedDevicesProps {
    title: string;
    emptyText: string;
    columnTitles: string[];
    rows: DeviceInfo[];
    shown: boolean;
    close: () => any;
}

/** Table of detected devices (serial ports or UD3s on the network); picking one fills in the connection form. */
export function ConnectedDevices(props: ConnectedDevicesProps) {
    const body = props.rows.length === 0 ?
        <p className={'tt-muted-text'}>{props.emptyText}</p> :
        <Table hover className={'tt-device-table'}>
            <thead>
                <tr>
                    {props.columnTitles.map((col) => <th key={col}>{col}</th>)}
                    <th/>
                </tr>
            </thead>
            <tbody>
                {props.rows.map((row) => <tr key={row.key}>
                    {row.columns.map((col, i) => <td key={i}>{col}</td>)}
                    <td className={'tt-device-table-action'}>
                        <Button size={'sm'} onClick={() => {
                            row.select();
                            props.close();
                        }}>Use this</Button>
                    </td>
                </tr>)}
            </tbody>
        </Table>;
    return <Modal show={props.shown} onHide={props.close} size={'lg'} centered>
        <Modal.Header closeButton>
            <Modal.Title>{props.title}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
            {body}
            <p className={'tt-muted-text tt-small'}>The list refreshes every few seconds.</p>
        </Modal.Body>
        <Modal.Footer>
            <Button variant={'outline-secondary'} onClick={props.close}>Close</Button>
        </Modal.Footer>
    </Modal>;
}
