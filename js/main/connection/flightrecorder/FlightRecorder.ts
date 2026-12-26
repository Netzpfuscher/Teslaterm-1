import {dialog} from "electron";
import * as path from "path";
import {Worker} from "worker_threads";
import {CoilID} from "../../../common/constants";
import {
    FlightEventType,
    FlightRecordingBuffer,
    FR_HEADER_BYTES,
    ScopeSnapshot,
} from "../../../common/FlightRecorderTypes";
import {ToastSeverity} from "../../../common/IPCConstantsToRenderer";
import {ipcs} from "../../ipc/IPCProvider";
import {mainWindow} from "../../main_electron";
import * as microtime from "../../microtime";
import {makeFlightRecorderWorker} from "./FlightRecordingWorker";

export interface FlightRecorderEvent {
    type: FlightEventType;
    data: Uint8Array;
    time_us: number;
}

const MAX_STORED_BYTES = 5e6;

// The folder the last black box file went to: the next save dialog opens there (until then the system picks, usually
// the folder used last time)
let lastExportFolder: string | undefined;
// Save dialogs come one after another ("save" with several coils connected asks once per coil)
let exportQueue: Promise<void> = Promise.resolve();

function makeFlightRecordingBuffer(coil: CoilID): FlightRecordingBuffer {
    return {
        buffer: new SharedArrayBuffer(MAX_STORED_BYTES),
        initialMeterConfig: ipcs.meters(coil).getCurrentConfigs(),
        initialScopeConfig: ipcs.scope(coil).getCurrentConfigs(),
        writeIndex: 0,
    };
}

function addEventTo(buffer: FlightRecordingBuffer, type: FlightEventType, data: ArrayLike<number>): boolean {
    const totalBytes = FR_HEADER_BYTES + data.length;
    const newWriterIndex = buffer.writeIndex + totalBytes;
    if (newWriterIndex > buffer.buffer.byteLength) {
        return false;
    }
    const bufferView = new DataView(buffer.buffer, buffer.writeIndex, totalBytes);
    bufferView.setUint8(0, type);
    bufferView.setUint32(1, microtime.now());
    bufferView.setUint32(5, data.length);
    for (let i = 0; i < data.length; ++i) {
        bufferView.setUint8(FR_HEADER_BYTES + i, data[i]);
    }
    buffer.writeIndex = newWriterIndex;
    return true;
}

export class FlightRecorder {
    private readonly worker: Worker;
    private readonly coil: CoilID;
    private activeBuffer: FlightRecordingBuffer;
    private oldBuffer: FlightRecordingBuffer;

    public constructor(coil: CoilID) {
        this.coil = coil;
        this.worker = makeFlightRecorderWorker(toast => {
            ipcs.coilMisc(coil).openToast('Black box recording', toast.text, toast.level || ToastSeverity.info, 'flight-record');
        });
        this.activeBuffer = makeFlightRecordingBuffer(coil);
        this.oldBuffer = makeFlightRecordingBuffer(coil);
    }

    public addEventString(type: FlightEventType, data: string) {
        this.addEvent(type, new TextEncoder().encode(data));
    }

    public addEvent(type: FlightEventType, data?: ArrayLike<number>) {
        if (!addEventTo(this.activeBuffer, type, data || [])) {
            this.oldBuffer = this.activeBuffer;
            this.activeBuffer = makeFlightRecordingBuffer(this.coil);
            addEventTo(this.activeBuffer, type, data || []) ;
        }
    }

    /**
     * Asks where to save, then writes the recorded events, and the scope's memory if given, to that file (in a worker
     * thread). Cancelling the dialog saves nothing.
     */
    public exportAsFile(scope?: ScopeSnapshot) {
        const now = new Date();
        const two = (n: number) => n.toString().padStart(2, '0');
        const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}_` +
            `${two(now.getHours())}-${two(now.getMinutes())}-${two(now.getSeconds())}`;
        const name = `tt-black-box-${stamp}-coil${this.coil + 1}.zip`;
        exportQueue = exportQueue.then(async () => {
            const target = await dialog.showSaveDialog(mainWindow, {
                defaultPath: lastExportFolder ? path.join(lastExportFolder, name) : name,
                filters: [{extensions: ['zip'], name: 'Teslaterm black box recording'}],
                title: `Save the black box recording of coil ${this.coil + 1}`,
            });
            if (target.canceled || !target.filePath) {
                return;
            }
            lastExportFolder = path.dirname(target.filePath);
            // The buffers as they are now: what happened while the dialog was open is in the file too
            this.worker.postMessage([this.oldBuffer, this.activeBuffer, target.filePath, scope]);
        }).catch((error) => {
            console.error('While asking where to save the black box recording', error);
            ipcs.coilMisc(this.coil).openToast(
                'Black box recording', 'Could not save the black box recording!', ToastSeverity.error, 'flight-record',
            );
        });
    }
}

const flightRecorder = new Map<CoilID, FlightRecorder>();

export function getFlightRecorder(coil: CoilID) {
    if (!flightRecorder.has(coil)) {
        flightRecorder.set(coil, new FlightRecorder(coil));
    }
    return flightRecorder.get(coil);
}
