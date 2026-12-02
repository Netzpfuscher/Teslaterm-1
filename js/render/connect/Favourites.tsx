import React, {useEffect, useState} from "react";
import {Button, Form, Modal} from "react-bootstrap";
import Dropdown from "react-bootstrap/Dropdown";
import {
    ConnectionTarget,
    describeTarget,
    Favourite,
    getConnectionTypeInfo,
    getTargetProblem,
    targetsEqual,
} from "../../common/ConnectionConfig";
import {TTDropdown} from "../TTDropdown";
import {Hint, Icon, InlineRename} from "../TTWidgets";
import {connectionTypeIcon, DeviceSuggestions, TargetForm} from "./TargetForm";

export interface FavouritesProps {
    favourites: Favourite[];
    // Targets currently in the coil list, to mark favourites that are already in it
    listTargets: ConnectionTarget[];
    renamingId?: string;
    setRenamingId: (id: string | undefined) => any;
    addToList: (fav: Favourite) => any;
    connectOnly: (fav: Favourite) => any;
    update: (fav: Favourite) => any;
    remove: (fav: Favourite) => any;
    suggestions: DeviceSuggestions;
}

const CLICK_HINT = <>
    <div><strong>Click:</strong> add to the list of coils</div>
    <div><strong>Ctrl + click:</strong> connect to only this coil right away</div>
</>;

function FavouriteEditor(props: {
    favourite?: Favourite,
    close: () => any,
    save: (fav: Favourite) => any,
    suggestions: DeviceSuggestions,
}) {
    const [draft, setDraft] = useState<Favourite>(props.favourite);
    useEffect(() => setDraft(props.favourite), [props.favourite]);
    const problem = draft && (draft.name.trim().length === 0 ? 'Enter a name' : getTargetProblem(draft.target));
    return <Modal show={props.favourite !== undefined} onHide={props.close} centered className={'tt-fav-editor'}>
        <Modal.Header closeButton>
            <Modal.Title>Edit favourite</Modal.Title>
        </Modal.Header>
        {draft && <Modal.Body>
            <div className={'tt-target-form'}>
                <div className={'tt-field tt-field-wide'}>
                    <Form.Label htmlFor={'fav-edit-name'} className={'tt-field-label'}>Name</Form.Label>
                    <Form.Control
                        id={'fav-edit-name'}
                        value={draft.name}
                        onChange={(ev) => setDraft({...draft, name: ev.target.value})}
                    />
                </div>
            </div>
            <TargetForm
                target={draft.target}
                setTarget={(target) => setDraft({...draft, target})}
                suggestions={props.suggestions}
                idPrefix={'fav-edit'}
            />
        </Modal.Body>}
        <Modal.Footer>
            <Button variant={'outline-secondary'} onClick={props.close}>Cancel</Button>
            <Hint hint={problem}>
                <Button
                    disabled={!!problem}
                    onClick={() => {
                        props.save({...draft, name: draft.name.trim()});
                        props.close();
                    }}
                >Save</Button>
            </Hint>
        </Modal.Footer>
    </Modal>;
}

function FavouriteRow(props: FavouritesProps & {fav: Favourite, edit: () => any}) {
    const {fav} = props;
    const inList = props.listTargets.some((target) => targetsEqual(target, fav.target));
    const renaming = props.renamingId === fav.id;
    const activate = (ctrl: boolean) => {
        if (renaming) {
            return;
        }
        if (ctrl) {
            props.connectOnly(fav);
        } else {
            props.addToList(fav);
        }
    };
    const menu = <span onClick={(ev) => ev.stopPropagation()} onKeyDown={(ev) => ev.stopPropagation()}>
        <TTDropdown
            title={<Icon name={'three-dots'}/>}
            variant={'link'}
            className={'tt-icon-btn tt-no-caret'}
            menuMinWidth={230}
            ariaLabel={`Actions for ${fav.name}`}
        >
            <Dropdown.Item onClick={() => props.addToList(fav)}>
                <Icon name={'plus-lg'}/> Add to the list
            </Dropdown.Item>
            <Dropdown.Item onClick={() => props.connectOnly(fav)}>
                <Icon name={'lightning-charge'}/> Connect to only this coil
            </Dropdown.Item>
            <Dropdown.Divider/>
            <Dropdown.Item onClick={props.edit}>
                <Icon name={'sliders'}/> Edit settings…
            </Dropdown.Item>
            <Dropdown.Item onClick={() => props.setRenamingId(fav.id)}>
                <Icon name={'pencil'}/> Rename <span className={'tt-shortcut'}>F2</span>
            </Dropdown.Item>
            <Dropdown.Item onClick={() => props.remove(fav)} className={'tt-danger-item'}>
                <Icon name={'trash'}/> Delete <span className={'tt-shortcut'}>Del</span>
            </Dropdown.Item>
        </TTDropdown>
    </span>;
    return <li
        className={'tt-fav' + (renaming ? ' tt-fav-renaming' : '')}
        tabIndex={0}
        onClick={(ev) => activate(ev.ctrlKey || ev.metaKey)}
        onKeyDown={(ev) => {
            if (renaming) {
                return;
            }
            if (ev.key === 'Enter') {
                activate(ev.ctrlKey || ev.metaKey);
            } else if (ev.key === 'F2') {
                ev.preventDefault();
                props.setRenamingId(fav.id);
            } else if (ev.key === 'Delete') {
                props.remove(fav);
            }
        }}
    >
        <Hint hint={renaming ? undefined : CLICK_HINT} placement={'left'} className={'tt-fav-main'}>
            <span className={'tt-coil-icon'}><Icon name={connectionTypeIcon(fav.target.type)}/></span>
            <span className={'tt-coil-titles'}>
                <InlineRename
                    value={fav.name}
                    editing={renaming}
                    className={'tt-coil-name'}
                    onCommit={(name) => props.update({...fav, name})}
                    onStopEditing={() => props.setRenamingId(undefined)}
                />
                <span className={'tt-coil-subtitle'}>
                    {getConnectionTypeInfo(fav.target.type).label} · {describeTarget(fav.target)}
                </span>
            </span>
        </Hint>
        {inList && <Hint hint={'This coil is already in the list of coils to connect'}>
            <span className={'tt-badge'}><Icon name={'check2'}/><span className={'tt-badge-text'}> In list</span></span>
        </Hint>}
        {menu}
    </li>;
}

/** Saved single coils. Clicking one adds it to the coil list. */
export function Favourites(props: FavouritesProps) {
    const [editing, setEditing] = useState<Favourite>();
    const list = props.favourites.length === 0 ?
        <div className={'tt-empty'}>
            <Icon name={'heart'} className={'tt-empty-icon'}/>
            <div className={'tt-empty-title'}>No favourites yet</div>
            <div className={'tt-empty-text'}>
                Click the <Icon name={'heart'}/> next to a coil to save it here. Favourites can then be added to
                the list with one click.
            </div>
        </div> :
        <ul className={'tt-fav-list'}>
            {props.favourites.map((fav) => <FavouriteRow {...props} fav={fav} key={fav.id} edit={() => setEditing(fav)}/>)}
        </ul>;
    return <>
        {list}
        <FavouriteEditor
            favourite={editing}
            close={() => setEditing(undefined)}
            save={props.update}
            suggestions={props.suggestions}
        />
    </>;
}
