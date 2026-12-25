import React, {useEffect, useRef, useState} from "react";
import {Dropdown, Modal, Overlay, Popover} from "react-bootstrap";
import {webUtils} from "electron";
import {IPC_CONSTANTS_TO_MAIN} from "../../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER, VMSSessionState} from "../../../common/IPCConstantsToRenderer";
import {Block, BlockId, BlockMap, FullVMSData} from "../../../common/vms/VMS";
import {applyLayout} from "../../../common/vms/VMSLayout";
import {findFreeId} from "../../../common/vms/VMSOperations";
import {builtInDefaultMap, makeRange, TEMPLATES} from "../../../common/vms/VMSTemplates";
import {noteName} from "../../../common/vms/VMSUnits";
import {computeRoles, findIn, Issue, normalizeMap, validateProgram} from "../../../common/vms/VMSValidation";
import {ContextMenu, ContextMenuEntry, ContextMenuState, openContextMenu} from "../../ContextMenu";
import {processIPC} from "../../ipc/IPCProvider";
import {useDropCallback} from "../../ScreenWithDrop";
import {useIPCListener} from "../../TTComponent";
import {TTDropdown} from "../../TTDropdown";
import {Hint, Icon, useConfirm} from "../../TTWidgets";
import {BlockGraph, BlockMove, ConnectionKind, GraphSelection, Point, selectedBlockIds} from "./BlockGraph";
import {VoiceOverlay} from "./VoiceOverlay";
import {PreviewEngine} from "../preview/PreviewEngine";
import {Inspector} from "./Inspector";
import {RangeBar} from "./RangeBar";
import {RangeList} from "./RangeList";
import {PreviewBar} from "../preview/PreviewBar";

export interface VmsEditorScreenProps {
    exit: () => any;
    // Coils are connected: leaving the editor sends changes to them
    canSend: boolean;
    // Opened from Live mode: a note that editing is not live
    live?: boolean;
}

// Edits go to the main process after this long without further changes (it keeps the session presets, for the
// "unsaved changes" question when Teslaterm is closed)
const EDIT_SYNC_MS = 400;

const MAX_HISTORY = 200;

// Checks per program object (an edit makes new objects): re-renders, e.g. from the preview's running blocks, don't
// run the stuck-note simulation again
const issueCache = new WeakMap<object, Issue[]>();

function cachedIssues(program: FullVMSData[number]): Issue[] {
    let issues = issueCache.get(program);
    if (!issues) {
        issues = validateProgram(program);
        issueCache.set(program, issues);
    }
    return issues;
}

/** Gives every block of a copied range a new ID, keeping the connections between them */
function copyRange(map: BlockMap, firstId: BlockId): BlockMap {
    const ids = new Map<BlockId, BlockId>();
    map.blocks.forEach((b, i) => ids.set(b.uid, firstId + i));
    const remap = (id: BlockId | undefined) => id === undefined ? undefined : ids.get(id) ?? id;
    return {
        blocks: map.blocks.map((b) => ({
            ...structuredClone(b),
            offBlock: remap(b.offBlock),
            outputBlocks: b.outputBlocks.map(remap),
            uid: ids.get(b.uid),
        })),
        options: {...map.options},
        startBlock: remap(map.startBlock),
    };
}

function IssueChip(props: {issues: Issue[], onPick: (issue: Issue) => any}) {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLButtonElement>(null);
    const errors = props.issues.filter((i) => i.level === 'error').length;
    const warnings = props.issues.length - errors;
    const label = errors > 0 ? `${errors} error${errors > 1 ? 's' : ''}` :
        warnings > 0 ? `${warnings} warning${warnings > 1 ? 's' : ''}` : 'Valid';
    return <>
        <Hint hint={'Checks of this program. Click for the list.'} placement={'bottom'}>
            <button
                type={'button'}
                ref={ref}
                className={'tt-vchip ' + (errors > 0 ? 'tt-vchip-error' : warnings > 0 ? 'tt-vchip-warn' : 'tt-vchip-ok')}
                onClick={() => setOpen(!open)}
            >
                <Icon name={errors > 0 ? 'x-circle-fill' : warnings > 0 ? 'exclamation-triangle-fill' : 'check-circle-fill'}/>
                {label}
            </button>
        </Hint>
        <Overlay target={ref.current} show={open} placement={'bottom-start'} rootClose onHide={() => setOpen(false)}>
            <Popover className={'tt-vissues'}>
                <Popover.Body>
                    {props.issues.length === 0 && <div>No problems found.</div>}
                    {props.issues.map((issue, i) => <button
                        type={'button'}
                        key={i}
                        className={'tt-vissue'}
                        onClick={() => {
                            props.onPick(issue);
                            setOpen(false);
                        }}
                    >
                        <span className={'tt-dot'} style={{
                            background: issue.level === 'error' ? 'var(--tt-live-line)' : 'var(--tt-warn-strong)',
                        }}/>
                        {issue.message}
                    </button>)}
                </Popover.Body>
            </Popover>
        </Overlay>
    </>;
}

/** VMS preset editor (docs 04): programs, note ranges, block graph and inspector */
export function VmsEditorScreen(props: VmsEditorScreenProps) {
    const [liveNote, setLiveNote] = useState(!!props.live);
    const [programs, setPrograms] = useState<FullVMSData>(builtInDefaultMap);
    // The session presets in the main process (file name, saved state); the editor works on `programs`
    const [session, setSession] = useState<VMSSessionState>();
    const fileName = session?.name || 'Built-in default';
    const readOnly = false;
    const loadedId = useRef(-1);
    // The presets as they came from the main process: no need to send them back
    const fromMain = useRef<FullVMSData>(undefined);
    // The presets when the editor was opened: leaving it only sends presets to the coils if they changed
    const openedWith = useRef<string>(undefined);
    const [programIndex, setProgramIndex] = useState(0);
    const [mapIndex, setMapIndex] = useState(0);
    const [selection, setSelection] = useState<GraphSelection>();
    // The open right-click menu (block graph, note ranges)
    const [menu, setMenu] = useState<ContextMenuState>();
    const [status, setStatus] = useState<string>();
    const [playingNote, setPlayingNote] = useState<number>();
    const [runningBlocks, setRunningBlocks] = useState(new Set<number>());
    const [undoStack, setUndoStack] = useState<FullVMSData[]>([]);
    const [redoStack, setRedoStack] = useState<FullVMSData[]>([]);
    const gestureStart = useRef<FullVMSData>(undefined);
    // Copied blocks (Ctrl+C), pasted without their connections
    const clipboard = useRef<Block[]>([]);
    const [previewEngine, setPreviewEngine] = useState<PreviewEngine>();
    // Always the latest presets: edits that come in late (e.g. a field committed when its block is deselected) must
    // not undo changes made in between
    const latestPrograms = useRef(programs);
    latestPrograms.current = programs;
    const [confirmDialog, ask] = useConfirm();
    const mainRef = useRef<HTMLDivElement>(null);

    const program = programs[programIndex];
    const map = program?.maps[mapIndex];
    const roles = map ? computeRoles(map) : new Map();
    const issues = program ? cachedIssues(program) : [];

    const flashStatus = (text: string) => {
        setStatus(text);
        window.setTimeout(() => setStatus((s) => s === text ? undefined : s), 3000);
    };
    const pushUndo = (previous: FullVMSData) => {
        setUndoStack((u) => [...u.slice(-MAX_HISTORY + 1), previous]);
        setRedoStack([]);
    };
    /** Every edit goes through here: one undo step each */
    const commit = (mutate: (draft: FullVMSData) => void) => {
        if (readOnly) {
            return;
        }
        const before = latestPrograms.current;
        const draft = structuredClone(before);
        mutate(draft);
        draft.forEach((p) => p.maps.forEach(normalizeMap));
        pushUndo(before);
        latestPrograms.current = draft;
        setPrograms(draft);
    };
    const updateMap = (mutate: (m: BlockMap) => void) => commit((d) => mutate(d[programIndex].maps[mapIndex]));
    const undo = () => {
        if (undoStack.length === 0) {
            return;
        }
        setRedoStack((r) => [...r, programs]);
        setPrograms(undoStack[undoStack.length - 1]);
        setUndoStack((u) => u.slice(0, -1));
    };
    const redo = () => {
        if (redoStack.length === 0) {
            return;
        }
        setUndoStack((u) => [...u, programs]);
        setPrograms(redoStack[redoStack.length - 1]);
        setRedoStack((r) => r.slice(0, -1));
    };
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.vms.state, (state) => {
        setSession(state);
        if (state.loadId !== loadedId.current) {
            // Other presets were loaded (or the editor just opened)
            if (openedWith.current === undefined) {
                openedWith.current = JSON.stringify(state.programs);
            }
            loadedId.current = state.loadId;
            fromMain.current = state.programs;
            setPrograms(state.programs);
            setProgramIndex(0);
            setMapIndex(0);
            setSelection(undefined);
            setUndoStack([]);
            setRedoStack([]);
        }
    });
    useEffect(() => processIPC.send(IPC_CONSTANTS_TO_MAIN.vms.requestState, undefined), []);
    // Edits go to the main process (no upload); leaving the editor sends them to the coils
    useEffect(() => {
        if (programs === fromMain.current) {
            return;
        }
        const timer = window.setTimeout(() => processIPC.send(IPC_CONSTANTS_TO_MAIN.vms.edit, programs), EDIT_SYNC_MS);
        return () => window.clearTimeout(timer);
    }, [programs]);
    useEffect(() => () => {
        if (openedWith.current !== undefined && JSON.stringify(latestPrograms.current) !== openedWith.current) {
            processIPC.send(IPC_CONSTANTS_TO_MAIN.vms.apply, latestPrograms.current);
        } else if (loadedId.current >= 0) {
            processIPC.send(IPC_CONSTANTS_TO_MAIN.vms.edit, latestPrograms.current);
        }
    }, []);
    const save = (saveAs: boolean) => processIPC.send(
        IPC_CONSTANTS_TO_MAIN.vms.save, [latestPrograms.current, saveAs || !session?.canSave],
    );
    const unsaved = !!session?.dirty || (fromMain.current !== undefined && programs !== fromMain.current &&
        JSON.stringify(programs) !== JSON.stringify(session?.programs));

    const keyRef = useRef<(ev: KeyboardEvent) => any>(undefined);
    keyRef.current = (ev: KeyboardEvent) => {
        const target = ev.target as HTMLElement;
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') {
            // Ctrl+S saves (or asks for a file if there is none), Ctrl+Shift+S always asks
            save(ev.shiftKey);
            ev.preventDefault();
            return;
        }
        if (target?.closest?.('input, textarea, select') || !(ev.ctrlKey || ev.metaKey)) {
            return;
        }
        if (ev.key === 'z' && !ev.shiftKey) {
            undo();
            ev.preventDefault();
        } else if (ev.key === 'y' || (ev.key === 'z' && ev.shiftKey)) {
            redo();
            ev.preventDefault();
        }
    };
    useEffect(() => {
        const listener = (ev: KeyboardEvent) => keyRef.current(ev);
        window.addEventListener('keydown', listener);
        return () => window.removeEventListener('keydown', listener);
    }, []);

    /** Opening other presets replaces the current ones: ask first if they have unsaved changes */
    const confirmReplace = async () => !unsaved || ask({
        body: `The presets "${fileName}" have unsaved changes. Open other presets anyway? The changes are lost.`,
        confirmLabel: 'Open anyway',
        danger: true,
        title: 'Unsaved changes',
    });
    useDropCallback(mainRef, async (ev) => {
        const file = ev.dataTransfer.files[0];
        if (file && await confirmReplace()) {
            const bytes = [...new Uint8Array(await file.arrayBuffer())];
            processIPC.send(IPC_CONSTANTS_TO_MAIN.vms.loadFile, {bytes, name: file.name, path: webUtils.getPathForFile(file)});
        }
    });
    const arrange = () => updateMap((m) => applyLayout(m));

    const connect = (from: BlockId, type: ConnectionKind, to: BlockId) => updateMap((m) => {
        const block = findIn(m, from);
        if (type === 'next') {
            if (!block.outputBlocks.includes(to) && block.outputBlocks.length < 4) {
                block.outputBlocks.push(to);
            }
        } else {
            block.offBlock = to;
        }
    });
    const removeConnection = (from: BlockId, type: ConnectionKind, to: BlockId) => {
        updateMap((m) => {
            const block = findIn(m, from);
            if (type === 'next') {
                block.outputBlocks = block.outputBlocks.filter((b) => b !== to);
            } else {
                block.offBlock = undefined;
            }
        });
        setSelection(undefined);
    };
    const deleteBlocks = (ids: BlockId[]) => {
        updateMap((m) => {
            m.blocks = m.blocks.filter((b) => !ids.includes(b.uid));
            for (const b of m.blocks) {
                b.outputBlocks = b.outputBlocks.filter((o) => !ids.includes(o));
                if (ids.includes(b.offBlock)) {
                    b.offBlock = undefined;
                }
            }
        });
        setSelection(undefined);
    };
    const copyBlocks = (ids: BlockId[]) => {
        clipboard.current = structuredClone(map?.blocks.filter((b) => ids.includes(b.uid)) || []);
        if (clipboard.current.length > 0) {
            flashStatus(`Copied ${clipboard.current.length} block${clipboard.current.length > 1 ? 's' : ''}`);
        }
    };
    /** Exact copies of the copied blocks (new IDs, no connections), a little offset from the originals */
    const pasteBlocks = () => {
        if (!map || clipboard.current.length === 0) {
            return;
        }
        let id = findFreeId(latestPrograms.current);
        const copies = clipboard.current.map((b) => ({
            ...structuredClone(b), offBlock: undefined, outputBlocks: [], uid: id++,
            visualX: b.visualX + 30, visualY: b.visualY + 30,
        }));
        // Pasting again offsets again
        clipboard.current = clipboard.current.map((b) => ({...b, visualX: b.visualX + 30, visualY: b.visualY + 30}));
        updateMap((m) => m.blocks.push(...copies));
        setSelection(copies.length === 1 ? {id: copies[0].uid, kind: 'block'} :
            {ids: copies.map((b) => b.uid), kind: 'blocks'});
    };
    const duplicate = (ids: BlockId[]) => {
        copyBlocks(ids);
        pasteBlocks();
    };
    const deleteRange = (index: number) => {
        commit((d) => d[programIndex].maps.splice(index, 1));
        setMapIndex(Math.max(0, index <= mapIndex ? mapIndex - 1 : mapIndex));
        setSelection(undefined);
    };
    /** Adds the blocks of a template: at `at` (graph coordinates, the right-click menu), else right of all blocks */
    const addTemplate = (index: number, at?: Point) => {
        const firstId = findFreeId(programs);
        const right = map.blocks.length === 0 ? 0 : Math.max(...map.blocks.map((b) => b.visualX)) + 280;
        const top = map.blocks.length === 0 ? 0 : Math.min(...map.blocks.map((b) => b.visualY));
        const blocks = at ? TEMPLATES[index].make(firstId, Math.round(at.x), Math.round(at.y)) :
            TEMPLATES[index].make(firstId, right, top);
        updateMap((m) => {
            m.blocks.push(...blocks);
            if (!findIn(m, m.startBlock)) {
                m.startBlock = firstId;
            }
        });
        setSelection({id: firstId, kind: 'block'});
    };
    const splitRange = () => {
        const {startNote, endNote} = map.options;
        if (endNote <= startNote) {
            return;
        }
        const middle = Math.floor((startNote + endNote) / 2);
        const copy = copyRange(map, findFreeId(programs));
        copy.options.startNote = middle + 1;
        commit((d) => {
            d[programIndex].maps[mapIndex].options.endNote = middle;
            d[programIndex].maps.splice(mapIndex + 1, 0, copy);
        });
        setMapIndex(mapIndex + 1);
    };
    const freeNotes = (() => {
        const used = new Array(128).fill(false);
        program?.maps.forEach((m) => {
            for (let n = m.options.startNote; n <= m.options.endNote; ++n) {
                used[n] = true;
            }
        });
        const first = used.indexOf(false);
        if (first < 0) {
            return undefined;
        }
        let last = first;
        while (last + 1 < 128 && !used[last + 1]) {
            ++last;
        }
        return [first, last];
    })();
    const programTitle = (i: number) => `${i + 1} · ${programs[i].name || 'Unnamed'}`;
    /** A range for the unused notes */
    const addFreeRange = () => {
        if (!freeNotes) {
            return;
        }
        const id = findFreeId(programs);
        commit((d) => d[programIndex].maps.push(makeRange(id, freeNotes[0], freeNotes[1])));
        setMapIndex(program.maps.length);
    };
    /** Deletes the selected blocks, or the selected connection (Delete key, right-click menu) */
    const deleteSelection = (sel: GraphSelection) => {
        if (sel?.kind === 'block' || sel?.kind === 'blocks') {
            deleteBlocks(selectedBlockIds(sel));
        } else if (sel?.kind === 'connection') {
            removeConnection(sel.from, sel.type, sel.to);
        }
    };
    const readOnlyHint = 'The built-in presets can\'t be changed';
    /** Right-click on the block graph: add a block where it was clicked, delete what is selected */
    const openGraphMenu = (ev: React.MouseEvent, at: Point, sel: GraphSelection) => {
        const ids = selectedBlockIds(sel);
        const what = sel?.kind === 'connection' ? 'connection' : ids.length > 1 ? `${ids.length} blocks` : 'block';
        const entries: ContextMenuEntry[] = [
            {kind: 'header', label: 'Add block here'},
            ...TEMPLATES.map((t, i): ContextMenuEntry => ({
                disabled: readOnly,
                disabledHint: readOnlyHint,
                hint: `${t.help}. It is placed where you right-clicked.`,
                icon: 'plus-lg',
                label: t.name,
                onSelect: () => addTemplate(i, at),
            })),
            {kind: 'divider'},
            {
                danger: true,
                disabled: readOnly || !sel,
                disabledHint: readOnly ? readOnlyHint : 'Nothing is selected. Right-click a block (or click it, or ' +
                    'drag a box around several) to choose what to delete.',
                hint: sel?.kind === 'connection' ? 'Removes the selected connection; the blocks stay' :
                    `Removes the selected ${what} and ${ids.length > 1 ? 'their' : 'its'} connections. Ctrl+Z ` +
                    'brings it back.',
                icon: 'trash',
                label: `Delete ${what}`,
                onSelect: () => deleteSelection(sel),
                shortcut: 'Del',
            },
        ];
        setMenu(openContextMenu(ev, entries));
    };
    /** Right-click on the note range list: add a range for the unused notes, delete the range */
    const openRangeMenu = (ev: React.MouseEvent, index: number | undefined) => {
        const target = index ?? (map ? mapIndex : undefined);
        const entries: ContextMenuEntry[] = [
            {
                disabled: readOnly || !freeNotes,
                disabledHint: readOnly ? readOnlyHint : 'Every note already has a range. To make room, split a ' +
                    'range ("Split range") or make one smaller.',
                hint: freeNotes ? `A new range for the notes no range plays yet (${noteName(freeNotes[0])}–` +
                    `${noteName(freeNotes[1])}), with a plain on/off sound to start from` : undefined,
                icon: 'plus-lg',
                label: 'Add range',
                onSelect: addFreeRange,
            },
            {
                danger: true,
                disabled: readOnly || target === undefined,
                disabledHint: readOnly ? readOnlyHint : 'There is no range to delete',
                hint: target !== undefined ? `Removes range ${target + 1} and its blocks. Ctrl+Z brings it back.` :
                    undefined,
                icon: 'trash',
                label: target !== undefined ? `Delete range ${target + 1}` : 'Delete range',
                onSelect: () => target !== undefined && deleteRange(target),
            },
        ];
        setMenu(openContextMenu(ev, entries));
    };

    return <div className={'tt-vms'} ref={mainRef}>
        <Modal show={liveNote} onHide={() => setLiveNote(false)} centered>
            <Modal.Header>
                <Modal.Title>Editing is not live</Modal.Title>
            </Modal.Header>
            <Modal.Body>
                Live mode is on, but changes here don't reach the coils while you edit: they get the presets when you
                go back to Teslaterm (only coils that don't have them yet, to spare their flash memory). The preview
                in the editor plays the changes right away.
            </Modal.Body>
            <Modal.Footer>
                <button type={'button'} className={'btn btn-primary'} autoFocus onClick={() => setLiveNote(false)}>
                    OK
                </button>
            </Modal.Footer>
        </Modal>
        <div className={'tt-vms-bar'}>
            <Icon name={'sliders2-vertical'} className={'tt-vms-logo'}/>
            <Hint placement={'bottom'} hint={(session?.path ? `File: ${session.path}. ` : 'Not saved to a file. ') +
                'These are Teslaterm\'s presets for this session; the coils get changes when you leave the editor.'}>
                <span className={'tt-panel-title tt-vms-title'}>
                    VMS presets · {fileName}{unsaved && <span className={'tt-vms-ro'}> · unsaved changes</span>}
                </span>
            </Hint>
            {status && <span className={'tt-inline-msg'}>{status}</span>}
            <span className={'tt-spacer'}/>
            <Hint hint={'Undo (Ctrl+Z)'} placement={'bottom'}>
                <button type={'button'} className={'tt-small-btn'} aria-label={'Undo'} disabled={undoStack.length === 0}
                    onClick={undo}><Icon name={'arrow-counterclockwise'}/></button>
            </Hint>
            <Hint hint={'Redo (Ctrl+Y)'} placement={'bottom'}>
                <button type={'button'} className={'tt-small-btn'} aria-label={'Redo'} disabled={redoStack.length === 0}
                    onClick={redo}><Icon name={'arrow-clockwise'}/></button>
            </Hint>
            <Hint hint={'Open presets: a .tcf file, or an older .vms.json or legacy .mcf file. You can also drop it on ' +
                'this window. They replace the current presets until Teslaterm is restarted.'} placement={'bottom'}>
                <button type={'button'} className={'btn btn-outline-secondary btn-sm'} onClick={async () => {
                    if (await confirmReplace()) {
                        processIPC.send(IPC_CONSTANTS_TO_MAIN.vms.open, undefined);
                    }
                }}><Icon name={'folder2-open'}/> Open…</button>
            </Hint>
            <Hint hint={session?.canSave ? `Save to ${session.path} (Ctrl+S)` :
                'Only presets opened from a .tcf file can be saved directly. Use "Save as".'} placement={'bottom'}>
                <button type={'button'} className={'btn btn-outline-secondary btn-sm'} disabled={!session?.canSave}
                    onClick={() => save(false)}><Icon name={'save'}/> Save</button>
            </Hint>
            <Hint hint={'Save the presets as a new .tcf file (Ctrl+Shift+S)'} placement={'bottom'}>
                <button type={'button'} className={'btn btn-outline-secondary btn-sm'}
                    onClick={() => save(true)}><Icon name={'download'}/> Save as…</button>
            </Hint>
            <Hint hint={props.canSend ? 'Back to the main screen. Changed presets are sent to the connected coils ' +
                '(armed coils get them later).' : 'Back to the main screen'} placement={'bottom'}>
                <button type={'button'} className={'btn btn-primary btn-sm'} onClick={props.exit}>
                    <Icon name={'arrow-left'}/> Back to Teslaterm
                </button>
            </Hint>
        </div>
        {session?.builtIn && <div className={'tt-log-prompt tt-log-prompt-neutral'}>
            These are the built-in default presets (the plain sound the UD3 uses when a program has no preset). Changes
            are kept until Teslaterm is closed; use "Save as" to keep them in a file. A preset file can be chosen in
            the advanced options of the connection screen to load it at every start.
        </div>}
        <div className={'tt-vms-body'}>
            <div className={'tt-vms-programs'}>
                <div className={'tt-panel-head'}>
                    <span className={'tt-panel-title'}>Programs</span>
                    <Hint hint={'Add a program'}>
                        <button type={'button'} className={'tt-small-btn'} aria-label={'New program'} disabled={readOnly}
                            onClick={() => {
                                const id = findFreeId(programs);
                                commit((d) => d.push({maps: [makeRange(id, 0, 127)], name: 'New program'}));
                                setProgramIndex(programs.length);
                                setMapIndex(0);
                                setSelection(undefined);
                            }}><Icon name={'plus-lg'}/></button>
                    </Hint>
                </div>
                <div className={'tt-vms-program-list'}>
                    {programs.map((p, i) => {
                        const pIssues = cachedIssues(p);
                        const bad = pIssues.some((x) => x.level === 'error');
                        return <button
                            type={'button'}
                            key={i}
                            className={'tt-vms-program' + (i === programIndex ? ' tt-vms-program-on' : '')}
                            onClick={() => {
                                setProgramIndex(i);
                                setMapIndex(0);
                                setSelection(undefined);
                            }}
                        >
                            <span className={'tt-grow'}>{programTitle(i)}</span>
                            {bad && <Icon name={'x-circle-fill'} className={'tt-text-danger'}/>}
                        </button>;
                    })}
                </div>
            </div>
            {program && <div className={'tt-vms-center'}>
                <div className={'tt-vms-program-head'}>
                    <span className={'tt-field-label'}>Program {programIndex + 1}</span>
                    <input
                        className={'form-control form-control-sm tt-vms-name'}
                        aria-label={'Program name'}
                        value={program.name}
                        disabled={readOnly}
                        onChange={(ev) => {
                            const name = ev.target.value;
                            setPrograms((old) => old.map((p, i) => i === programIndex ? {...p, name} : p));
                        }}
                        onFocus={() => gestureStart.current = programs}
                        onBlur={() => gestureStart.current && pushUndo(gestureStart.current)}
                    />
                    <IssueChip issues={issues} onPick={(issue) => {
                        if (issue.mapIndex !== undefined) {
                            setMapIndex(issue.mapIndex);
                        }
                        if (issue.blockId !== undefined) {
                            setSelection({id: issue.blockId, kind: 'block'});
                        }
                    }}/>
                    <span className={'tt-spacer'}/>
                    {!readOnly && <Hint hint={'Delete this program'}>
                        <button type={'button'} className={'btn tt-btn-outline-danger btn-sm'} onClick={async () => {
                            if (await ask({body: `Delete "${program.name}" with all its ranges and blocks?`,
                                confirmLabel: 'Delete', danger: true, title: 'Delete program?'})) {
                                commit((d) => d.splice(programIndex, 1));
                                setProgramIndex(Math.max(0, programIndex - 1));
                                setMapIndex(0);
                                setSelection(undefined);
                            }
                        }}><Icon name={'trash'}/></button>
                    </Hint>}
                </div>
                <div className={'tt-vms-ranges'}>
                    <RangeBar
                        maps={program.maps}
                        playingNote={playingNote}
                        selected={mapIndex}
                        select={(i) => {
                            setMapIndex(i);
                            setSelection(undefined);
                        }}
                        readOnly={readOnly}
                        beginGesture={() => gestureStart.current = programs}
                        moveBoundary={(left, right, firstNote) => setPrograms((old) => {
                            const draft = structuredClone(old);
                            draft[programIndex].maps[left].options.endNote = firstNote - 1;
                            draft[programIndex].maps[right].options.startNote = firstNote;
                            return draft;
                        })}
                        endGesture={() => gestureStart.current && pushUndo(gestureStart.current)}
                    />
                    {!readOnly && <div className={'tt-vms-range-buttons'}>
                        <Hint hint={'Split the selected range in two halves, each with its own blocks'}>
                            <button type={'button'} className={'tt-chip-btn'} disabled={!map} onClick={splitRange}>
                                <Icon name={'scissors'}/>Split range
                            </button>
                        </Hint>
                        {freeNotes && <Hint hint={`Add a range for the unused notes ${noteName(freeNotes[0])}–` +
                            noteName(freeNotes[1])}>
                            <button type={'button'} className={'tt-chip-btn'} onClick={addFreeRange}>
                                <Icon name={'plus-lg'}/>Add range
                            </button>
                        </Hint>}
                        <Hint hint={'Delete the selected range and its blocks'}>
                            <button type={'button'} className={'tt-chip-btn'} disabled={!map}
                                onClick={() => deleteRange(mapIndex)}><Icon name={'trash'}/>Delete range</button>
                        </Hint>
                    </div>}
                </div>
                <RangeList
                    program={program}
                    selected={mapIndex}
                    select={(i) => {
                        setMapIndex(i);
                        setSelection(undefined);
                    }}
                    update={(i, o) => commit((d) => Object.assign(d[programIndex].maps[i].options, o))}
                    remove={deleteRange}
                    readOnly={readOnly}
                    openMenu={openRangeMenu}
                />
                {map ? <>
                    <BlockGraph
                        map={map}
                        roles={roles}
                        runningBlocks={runningBlocks}
                        selection={selection}
                        select={setSelection}
                        readOnly={readOnly}
                        fitKey={`${session?.loadId}/${programIndex}/${mapIndex}`}
                        beginGesture={() => gestureStart.current = programs}
                        invalid={issues.some((i) => i.level === 'error' && i.mapIndex === mapIndex)}
                        moveLive={(moves: BlockMove[]) => setPrograms((old) => {
                            const draft = structuredClone(old);
                            for (const move of moves) {
                                const block = findIn(draft[programIndex].maps[mapIndex], move.id);
                                if (block) {
                                    block.visualX = move.x;
                                    block.visualY = move.y;
                                }
                            }
                            return draft;
                        })}
                        setStart={(id) => updateMap((m) => m.startBlock = id)}
                        copySelected={() => copyBlocks(selectedBlockIds(selection))}
                        paste={pasteBlocks}
                        overlay={<VoiceOverlay engine={previewEngine} map={map}/>}
                        endGesture={() => gestureStart.current && pushUndo(gestureStart.current)}
                        arrange={arrange}
                        connect={connect}
                        removeConnection={removeConnection}
                        deleteSelected={() => deleteSelection(selection)}
                        openMenu={openGraphMenu}
                        toolbar={!readOnly && <>
                            <TTDropdown title={<><Icon name={'plus-lg'}/> Add</>} variant={'outline-secondary'}
                                className={'tt-vadd'} menuMinWidth={260}>
                                {TEMPLATES.map((t, i) => <Dropdown.Item as={'button'} key={t.name} onClick={() => addTemplate(i)}>
                                    <div>{t.name}</div>
                                    <div className={'tt-note'}>{t.help}</div>
                                </Dropdown.Item>)}
                            </TTDropdown>
                        </>}
                    />
                </> : <div className={'tt-empty-note'}>This program has no note ranges. Use “Add range”.</div>}
                <PreviewBar
                    programs={programs}
                    programIndex={programIndex}
                    map={map}
                    setPlayingNote={setPlayingNote}
                    setRunningBlocks={setRunningBlocks}
                    onEngine={setPreviewEngine}
                    mapErrors={issues.filter((i) => i.level === 'error' && i.mapIndex === mapIndex)}
                />
            </div>}
            <div className={'tt-vms-inspector'}>
                {map && <Inspector
                    map={map}
                    roles={roles}
                    selection={selection}
                    readOnly={readOnly}
                    updateBlock={(id, patch) => updateMap((m) => Object.assign(findIn(m, id), patch))}
                    removeConnection={removeConnection}
                    connect={connect}
                    deleteBlocks={deleteBlocks}
                    duplicate={duplicate}
                />}
            </div>
        </div>
        {confirmDialog}
        {menu && <ContextMenu at={menu} entries={menu.entries} close={() => setMenu(undefined)}/>}
    </div>;
}

