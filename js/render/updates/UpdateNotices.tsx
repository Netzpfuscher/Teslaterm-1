import React, {useEffect, useRef} from "react";
import {CoilID} from "../../common/constants";
import {describeFirmware, describeHardware, FirmwareNoticeLine} from "../../common/UpdateTypes";
import {StickyToast, StickyToastAction} from "../control/Toasts";
import {Hint, Icon, IconButton} from "../TTWidgets";
import {updateActions, useUpdateState} from "./UpdateStore";

/*
 * The update notices, top right where the passing messages show up (children of <Toasts>). They stay until answered.
 * - Firmware: one notice once the session's coils are connected, listing the UD3s with something pending.
 * - Teslaterm: one notice per start if a newer release exists.
 * Nothing is downloaded, flashed or disconnected by showing them.
 */

const WHERE_TO_UNDO = 'You can take this back under "Updates and versions" in the top bar menu.';

function lineIcon(line: FirmwareNoticeLine) {
    return line.kind === 'update' ? 'arrow-up-circle-fill' : 'info-circle';
}

export interface FirmwareNoticeProps {
    // Show mode: nothing pops up during a show (the notice appears when show mode ends)
    hidden: boolean;
    // One line for the alarm log when the notice appears
    log: (text: string) => any;
    // "Close session and update firmware" (asks first)
    closeSessionAndUpdate: () => any;
}

export function FirmwareUpdateNotice(props: FirmwareNoticeProps) {
    const state = useUpdateState();
    const notice = props.hidden ? undefined : state?.firmwareNotice;
    // Logged and reported once per notice (not again when a UD3 is taken off the list)
    const reported = useRef(new Set<string>());
    useEffect(() => {
        if (notice) {
            const fresh = notice.lines.filter((line) => !reported.current.has(`${notice.version} ${line.key}`));
            if (fresh.length > 0) {
                fresh.forEach((line) => reported.current.add(`${notice.version} ${line.key}`));
                props.log('Firmware: ' + fresh.map((line) => line.text).join('. '));
                updateActions.firmwareNoticeShown();
            }
        } else if (!state?.firmwareNotice) {
            reported.current.clear();
        }
    }, [notice, state?.firmwareNotice]);
    if (!notice) {
        return null;
    }
    const anyUpdate = notice.lines.some((line) => line.kind === 'update');
    const onlyCustom = notice.lines.every((line) => line.kind === 'newerBase');
    const single = notice.lines.length === 1;
    const actions: StickyToastAction[] = [];
    if (!onlyCustom) {
        actions.push({
            hint: 'Asks first. Then all coils are disconnected and the firmware update window opens with release ' +
                `${notice.version}. Nothing is written to a UD3 until you start the update there.`,
            icon: 'cpu',
            label: 'Close session and update firmware',
            onClick: props.closeSessionAndUpdate,
            primary: anyUpdate,
        });
    }
    actions.push({
        hint: 'Closes this until the next session',
        label: 'Later',
        onClick: updateActions.firmwareLater,
    });
    if (single) {
        actions.push({
            hint: `Firmware releases are not mentioned for ${notice.lines[0].name} again. ${WHERE_TO_UNDO}`,
            label: 'Not for this UD3',
            onClick: () => updateActions.dismissUD3(notice.lines[0].key),
        });
    }
    actions.push({
        hint: `Release ${notice.version} is not mentioned again, on any UD3. The next release is. ${WHERE_TO_UNDO}`,
        label: 'Ignore this version',
        onClick: updateActions.skipFirmware,
    });
    return <StickyToast
        title={anyUpdate ? 'Firmware update available' : 'Firmware information'}
        icon={anyUpdate ? 'arrow-up-circle-fill' : 'info-circle'}
        quiet={!anyUpdate}
        actions={actions}
    >
        <ul className={'tt-update-lines'}>
            {notice.lines.map((line) => <li key={line.key} className={`tt-update-line tt-update-line-${line.kind}`}>
                <Icon name={lineIcon(line)} className={'tt-update-line-icon'}/>
                <span className={'tt-update-line-text'}>{line.text}</span>
                {!single && <IconButton
                    icon={'bell-slash'}
                    hint={`Not for this UD3: firmware releases are not mentioned for ${line.name} again. ` +
                        WHERE_TO_UNDO}
                    label={`Not for ${line.name}`}
                    onClick={() => updateActions.dismissUD3(line.key)}
                />}
            </li>)}
        </ul>
        {notice.lines.some((line) => line.kind === 'newerBase') && <div className={'tt-update-note'}>
            Custom firmware is your own build: this is only for information, in case you want to bring it up to
            date with the new release.
        </div>}
    </StickyToast>;
}

/** "Teslaterm X.Y.Z is available". hidden: show mode */
export function AppUpdateNotice(props: {hidden?: boolean}) {
    const state = useUpdateState();
    const release = props.hidden ? undefined : state?.appNotice;
    if (!release) {
        return null;
    }
    return <StickyToast
        title={`Teslaterm ${release.version} is available`}
        icon={'arrow-up-circle-fill'}
        actions={[
            {
                hint: `Opens the release's page on github.com (${state.appRepo}) in your web browser. Teslaterm ` +
                    'does not download or install anything by itself.',
                icon: 'box-arrow-up-right',
                label: 'Open release page',
                onClick: updateActions.openAppRelease,
                primary: true,
            },
            {hint: 'Closes this until Teslaterm is started again', label: 'Later', onClick: updateActions.appLater},
            {
                hint: `Teslaterm ${release.version} is not mentioned again. The next release is. ${WHERE_TO_UNDO}`,
                label: 'Skip this version',
                onClick: updateActions.skipApp,
            },
        ]}
    >
        You are using Teslaterm {state.appVersion}.
    </StickyToast>;
}

/** Hover explanation with what a coil's UD3 reports about its firmware and hardware (around the coil's name) */
export function CoilVersionHint(props: {coil: CoilID, children: React.ReactNode}) {
    const state = useUpdateState();
    const info = state?.coils.find((coil) => coil.coil === props.coil);
    if (!info || !info.connected) {
        return <>{props.children}</>;
    }
    return <Hint
        placement={'bottom'}
        hint={<>
            {describeFirmware(info.version)}<br/>
            {describeHardware(info.version)}
        </>}
    >
        {props.children}
    </Hint>;
}
