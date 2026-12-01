import React, {useRef, useState} from "react";
import {Overlay, Popover} from "react-bootstrap";
import {ConnectionSetup} from "../../common/ConnectionConfig";
import {Hint, Icon, IconButton, InlineRename} from "../TTWidgets";

export interface SetupPickerProps {
    setups: ConnectionSetup[];
    activeId?: string;
    // The coil list / options differ from the active setup
    modified: boolean;
    canSave: boolean;
    load: (setup: ConnectionSetup) => any;
    connect: (setup: ConnectionSetup) => any;
    overwrite: (setup: ConnectionSetup) => any;
    rename: (setup: ConnectionSetup, name: string) => any;
    remove: (setup: ConnectionSetup) => any;
    // Saves the current list as a new setup and returns its ID
    saveNew: () => string;
}

function SetupRow(props: SetupPickerProps & {setup: ConnectionSetup, renaming: boolean, setRenaming: (on: boolean) => any}) {
    const {setup} = props;
    const active = setup.id === props.activeId;
    const coils = setup.targets.length === 1 ? '1 coil' : `${setup.targets.length} coils`;
    return <li className={'tt-setup' + (active ? ' tt-setup-active' : '')}>
        <Hint
            hint={props.renaming ? undefined : 'Load this setup: replaces the list of coils and the advanced options'}
            placement={'left'}
            className={'tt-setup-main'}
        >
            <div
                role={'button'}
                tabIndex={0}
                className={'tt-setup-load'}
                onClick={() => !props.renaming && props.load(setup)}
                onKeyDown={(ev) => {
                    if (!props.renaming && ev.key === 'Enter') {
                        props.load(setup);
                    } else if (!props.renaming && ev.key === 'F2') {
                        props.setRenaming(true);
                    }
                }}
            >
                <span className={'tt-coil-titles'}>
                    <InlineRename
                        value={setup.name}
                        editing={props.renaming}
                        className={'tt-coil-name'}
                        onCommit={(name) => props.rename(setup, name)}
                        onStopEditing={() => props.setRenaming(false)}
                    />
                    <span className={'tt-coil-subtitle'}>{coils}{active && ' · currently loaded'}</span>
                </span>
            </div>
        </Hint>
        <IconButton
            icon={'lightning-charge-fill'}
            className={'tt-setup-connect'}
            hint={`Connect now to all ${coils} of this setup`}
            onClick={() => props.connect(setup)}
        />
        <IconButton
            icon={'arrow-repeat'}
            hint={'Update: replace what is saved in this setup with the current list of coils and advanced options'}
            disabled={!props.canSave}
            onClick={() => props.overwrite(setup)}
        />
        <IconButton icon={'pencil'} hint={'Rename'} onClick={() => props.setRenaming(true)}/>
        <IconButton icon={'trash'} hint={'Delete this setup'} danger onClick={() => props.remove(setup)}/>
    </li>;
}

/**
 * Saved setups: complete lists of coils plus advanced options, e.g. for starting a show quickly.
 * Shown as a dropdown above the coil list.
 */
export function SetupPicker(props: SetupPickerProps) {
    const [open, setOpen] = useState(false);
    const [renamingId, setRenamingId] = useState<string>();
    const toggleRef = useRef<HTMLButtonElement>(null);
    const active = props.setups.find((setup) => setup.id === props.activeId);
    const label = active ? active.name : 'Saved setups';
    const list = props.setups.length === 0 ?
        <div className={'tt-empty tt-empty-small'}>
            <div className={'tt-empty-text'}>
                No setups saved yet. A setup remembers the whole list of coils and the advanced options, so a show
                can be started with a single click.
            </div>
        </div> :
        <ul className={'tt-setup-list'}>
            {props.setups.map((setup) => <SetupRow
                {...props}
                setup={setup}
                key={setup.id}
                renaming={renamingId === setup.id}
                setRenaming={(on) => setRenamingId(on ? setup.id : undefined)}
                load={(s) => {
                    props.load(s);
                    setOpen(false);
                }}
                connect={(s) => {
                    setOpen(false);
                    props.connect(s);
                }}
                // These ask for confirmation in a dialog, which should not be covered by this popup
                overwrite={(s) => {
                    setOpen(false);
                    props.overwrite(s);
                }}
                remove={(s) => {
                    setOpen(false);
                    props.remove(s);
                }}
            />)}
        </ul>;
    return <>
        <Hint hint={'Setups save the complete list of coils with all options, e.g. for a show'} placement={'bottom'}>
            <button
                type={'button'}
                ref={toggleRef}
                className={'btn btn-outline-secondary tt-setup-toggle' + (open ? ' active' : '')}
                onClick={() => setOpen(!open)}
                aria-expanded={open}
            >
                <Icon name={'collection'}/>
                <span className={'tt-setup-toggle-label'}>
                    {label}{active && props.modified && <span className={'tt-modified'}> (changed)</span>}
                </span>
                <Icon name={'chevron-down'} className={'tt-setup-chevron'}/>
            </button>
        </Hint>
        <Overlay
            target={toggleRef.current}
            show={open}
            placement={'bottom-end'}
            rootClose
            onHide={() => {
                setOpen(false);
                setRenamingId(undefined);
            }}
        >
            <Popover className={'tt-setup-popover'}>
                <Popover.Header>Saved setups</Popover.Header>
                <Popover.Body>
                    {list}
                    <Hint
                        hint={props.canSave ? undefined : 'Complete the settings of all coils first'}
                        className={'tt-block'}
                    >
                        <button
                            type={'button'}
                            className={'tt-add-coil tt-setup-save'}
                            disabled={!props.canSave}
                            onClick={() => setRenamingId(props.saveNew())}
                        >
                            <Icon name={'plus-lg'}/> Save current list as new setup
                        </button>
                    </Hint>
                </Popover.Body>
            </Popover>
        </Overlay>
    </>;
}
