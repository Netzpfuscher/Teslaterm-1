import React from "react";
import {
    ConnectionTarget,
    describeTarget,
    Favourite,
    getConnectionTypeInfo,
    getTargetProblem,
    targetsEqual,
} from "../../common/ConnectionConfig";
import {Hint, Icon, IconButton} from "../TTWidgets";
import {connectionTypeIcon, DeviceSuggestions, TargetForm} from "./TargetForm";

export interface CoilEntry {
    // Stable identity for React and selection; not saved
    key: string;
    target: ConnectionTarget;
    // Freshly added and not edited yet: loading a favourite fills this entry instead of adding a new one
    pristine: boolean;
}

export function findFavourite(favourites: Favourite[], target: ConnectionTarget): Favourite | undefined {
    return favourites.find((fav) => targetsEqual(fav.target, target));
}

/** Name shown for a coil in the list: the favourite's name if it is one, otherwise where it connects to */
export function entryDisplayName(favourites: Favourite[], target: ConnectionTarget) {
    return findFavourite(favourites, target)?.name || describeTarget(target);
}

export interface CoilListProps {
    entries: CoilEntry[];
    selectedKey: string;
    select: (key: string) => any;
    setTarget: (key: string, target: ConnectionTarget) => any;
    remove: (key: string) => any;
    add: () => any;
    toggleFavourite: (entry: CoilEntry) => any;
    favourites: Favourite[];
    suggestions: DeviceSuggestions;
}

function CoilListItem(props: CoilListProps & {entry: CoilEntry, index: number}) {
    const {entry, favourites} = props;
    const selected = entry.key === props.selectedKey;
    const favourite = findFavourite(favourites, entry.target);
    const typeInfo = getConnectionTypeInfo(entry.target.type);
    const problem = getTargetProblem(entry.target);
    const subtitle = favourite ? `${typeInfo.label} · ${describeTarget(entry.target)}` : typeInfo.label;
    const header = <div
        className={'tt-coil-header'}
        onClick={() => props.select(entry.key)}
        role={'button'}
        tabIndex={selected ? -1 : 0}
        aria-expanded={selected}
        onKeyDown={(ev) => {
            if (!selected && (ev.key === 'Enter' || ev.key === ' ')) {
                ev.preventDefault();
                props.select(entry.key);
            }
        }}
    >
        <span className={'tt-coil-icon'}><Icon name={connectionTypeIcon(entry.target.type)}/></span>
        <span className={'tt-coil-titles'}>
            <span className={'tt-coil-name'}>{entryDisplayName(favourites, entry.target)}</span>
            <span className={'tt-coil-subtitle'}>{subtitle}</span>
        </span>
        {problem && <Hint hint={problem}>
            <span className={'tt-coil-problem'}><Icon name={'exclamation-triangle-fill'}/> Incomplete</span>
        </Hint>}
        <IconButton
            icon={favourite ? 'heart-fill' : 'heart'}
            active={!!favourite}
            className={'tt-heart'}
            hint={favourite ?
                `Saved in favourites as "${favourite.name}". Click to remove it from the favourites.` :
                problem ?
                    'Complete the settings first to save this coil as a favourite' :
                    'Save this coil to the favourites, to quickly add it again later'}
            disabled={!favourite && !!problem}
            onClick={() => props.toggleFavourite(entry)}
        />
        {props.entries.length > 1 && <IconButton
            icon={'x-lg'}
            hint={'Remove this coil from the list'}
            onClick={() => props.remove(entry.key)}
        />}
    </div>;
    return <li className={'tt-coil' + (selected ? ' tt-coil-selected' : '')}>
        {header}
        {selected && <div className={'tt-coil-body'}>
            <TargetForm
                target={entry.target}
                setTarget={(target) => props.setTarget(entry.key, target)}
                suggestions={props.suggestions}
                idPrefix={`coil-${entry.key}`}
            />
        </div>}
    </li>;
}

/** The coils that "Connect" will connect to. The selected one is expanded to show its settings. */
export function CoilList(props: CoilListProps) {
    return <div className={'tt-coil-list-wrapper'}>
        <ul className={'tt-coil-list'}>
            {props.entries.map((entry, i) => <CoilListItem {...props} entry={entry} index={i} key={entry.key}/>)}
        </ul>
        <Hint hint={'Connect to several coils at once. With more than one coil Teslaterm starts in show mode.'}
              className={'tt-block'}>
            <button type={'button'} className={'tt-add-coil'} onClick={props.add}>
                <Icon name={'plus-lg'}/> Add another coil
            </button>
        </Hint>
    </div>;
}
