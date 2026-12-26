import React, {useEffect, useState} from "react";
import ReactDOM from "react-dom/client";
import {CoilID} from "../common/constants";
import {IPC_CONSTANTS_TO_MAIN} from "../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../common/IPCConstantsToRenderer";
import {FibernetRecoveryTarget} from "../common/FibernetTypes";
import {TTConfig} from "../common/TTConfig";
import {ColorPalette, SyncedUIConfig} from "../common/UIConfig";
import {ConnectScreen} from "./connect/ConnectScreen";
import {MainScreen} from "./control/MainScreen";
import {DarkModeContext, UIConfigContext} from "./Contexts";
import {FlightRecordingScreen} from "./flightrecord/FlightRecordingScreen";
import {processIPC} from "./ipc/IPCProvider";
import {useIPCListener} from "./TTComponent";
import {VmsEditorScreen} from "./vms/editor/VmsEditorScreen";
import {AppQuestionHost} from "./AppQuestionHost";
import {currentPlayMode} from "./control/MainScreen";
import {initHangWatch} from "./HangWatch";

export enum TopScreen {
    connect,
    control,
    flight_recording,
    vms_edit,
}

export type ExtraScreen = TopScreen.flight_recording | TopScreen.vms_edit;

export function App() {
    const [screen, setScreen] = useState(TopScreen.connect);
    const [ttConfig, setTtConfig] = useState<TTConfig>(undefined);
    const [uiConfig, setUiConfig] = useState<SyncedUIConfig>(undefined);
    const [coils, setCoils] = useState<CoilID[]>([]);
    const [multicoil, setMulticoil] = useState(false);
    // "Close session and update firmware" of the update notice: the connect screen opens the firmware update window
    const [firmwareRequested, setFirmwareRequested] = useState(false);
    // "Try firmware recovery" of the recovery popup: the Fibernets whose UD3 didn't answer
    const [firmwareRecover, setFirmwareRecover] = useState<FibernetRecoveryTarget[]>([]);
    // "Close session and update Fibernet" of the Fibernet firmware notice
    const [firmwareFibernet, setFirmwareFibernet] = useState(false);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.ttConfig, setTtConfig);
    useIPCListener(
        IPC_CONSTANTS_TO_RENDERER.uiConfig, (cfg) => {
            setUiConfig(cfg);
            document.documentElement.setAttribute('data-bs-theme', cfg.darkMode ? 'dark' : 'light');
            document.documentElement.setAttribute('data-tt-palette', cfg.colorPalette || 'standard');
        },
    );
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.registerCoil, ([coil, multicoil]) => {
        setMulticoil(multicoil);
        setCoils((oldCoils) => {
            if (!oldCoils.includes(coil)) {
                return [...oldCoils, coil]
            } else {
                return oldCoils;
            }
        });
        setScreen(TopScreen.control);
    });
    useEffect(() => processIPC.send(IPC_CONSTANTS_TO_MAIN.requestFullSync, undefined), []);
    const setDarkMode = (dark: boolean) => processIPC.send(IPC_CONSTANTS_TO_MAIN.setUIConfig, {darkMode: dark});
    const setColorPalette = (colorPalette: ColorPalette) =>
        processIPC.send(IPC_CONSTANTS_TO_MAIN.setUIConfig, {colorPalette});
    const mainElement = (() => {
        if (!ttConfig || !uiConfig) {
            return <>Initializing...</>;
        }
        switch (screen) {
            case TopScreen.connect:
                return <ConnectScreen
                    config={uiConfig}
                    connecting={false/*TODO*/}
                    setDarkMode={setDarkMode}
                    openExtraScreen={setScreen}
                    openFirmwareNow={firmwareRequested}
                    firmwareRecover={firmwareRecover}
                    firmwareFibernet={firmwareFibernet}
                    firmwareOpened={() => setFirmwareRequested(false)}
                />;
            case TopScreen.control:
                return <MainScreen
                    ttConfig={ttConfig}
                    returnToConnect={(
                        openFirmware?: boolean, recover?: FibernetRecoveryTarget[], fibernetRelease?: boolean,
                    ) => {
                        processIPC.send(IPC_CONSTANTS_TO_MAIN.songSettingsCheckpoint, undefined);
                        processIPC.send(IPC_CONSTANTS_TO_MAIN.clearCoils, undefined);
                        setFirmwareRequested(openFirmware === true);
                        setFirmwareRecover(openFirmware === true && recover ? recover : []);
                        setFirmwareFibernet(openFirmware === true && fibernetRelease === true);
                        setScreen(TopScreen.connect);
                        setCoils([]);
                    }}
                    config={uiConfig}
                    coils={coils}
                    multicoil={multicoil}
                    openVMSEditor={() => {
                        processIPC.send(IPC_CONSTANTS_TO_MAIN.songSettingsCheckpoint, undefined);
                        setScreen(TopScreen.vms_edit);
                    }}
                    setDarkMode={setDarkMode}
                    setColorPalette={setColorPalette}
                    setView={(mainView) => processIPC.send(IPC_CONSTANTS_TO_MAIN.setUIConfig, {mainView})}
                />;
            case TopScreen.flight_recording:
                return <FlightRecordingScreen close={() => setScreen(TopScreen.connect)}/>;
            case TopScreen.vms_edit:
                return <VmsEditorScreen
                    live={currentPlayMode() === 'live'}
                    exit={() => setScreen(coils.length > 0 ? TopScreen.control : TopScreen.connect)}
                    canSend={coils.length > 0}
                />;
        }
        screen satisfies never;
    })();
    return <div className={'tt-root'}>
        <DarkModeContext.Provider value={uiConfig && uiConfig.darkMode}>
            <UIConfigContext.Provider value={uiConfig}>
                {mainElement}
                <AppQuestionHost/>
            </UIConfigContext.Provider>
        </DarkModeContext.Provider>
    </div>;
}

/** Errors of the window go to the main process's error log (main/ErrorLog.ts) */
function reportError(source: string, error: unknown, componentStack?: string) {
    const text = (error instanceof Error ? (error.stack || error.message) : String(error)) +
        (componentStack ? '\nComponents:' + componentStack : '');
    try {
        processIPC.send(IPC_CONSTANTS_TO_MAIN.reportError, {message: text, source});
    } catch (e) {
        // The error log is a help, never a new problem
    }
}

export function init() {
    window.addEventListener('error', (ev) => reportError('uncaught', ev.error ?? ev.message));
    window.addEventListener('unhandledrejection', (ev) => reportError('unhandled rejection', ev.reason));
    initHangWatch();
    document.addEventListener('DOMContentLoaded', () => {
        const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement, {
            onCaughtError: (error, info) => reportError('React, caught', error, info.componentStack),
            onRecoverableError: (error, info) => reportError('React, recoverable', error, info.componentStack),
            onUncaughtError: (error, info) => reportError('React, uncaught', error, info.componentStack),
        });
        root.render(<React.StrictMode><App/></React.StrictMode>);
    });
}
