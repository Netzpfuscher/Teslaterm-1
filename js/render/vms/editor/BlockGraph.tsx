import React, {useEffect, useLayoutEffect, useRef, useState} from "react";
import {BLOCK_HEIGHT, BLOCK_WIDTH} from "../../../common/vms/VMSLayout";
import {Block, BlockId, BlockMap, ModulationType, OUTPUTS} from "../../../common/vms/VMS";
import {
    blockValueText,
    describeBlock,
    DIRECTION_SYMBOL,
    MODULATION_INFO,
    targetInfo,
    thresholdDirection,
} from "../../../common/vms/VMSUnits";
import {BlockRole} from "../../../common/vms/VMSValidation";
import {Icon} from "../../TTWidgets";

export const BLOCK_W = BLOCK_WIDTH;
export const BLOCK_H = BLOCK_HEIGHT;
// Room around a block's box so its border, outline and shadow aren't clipped by the foreignObject
const BLOCK_PAD = 10;
// Space left of the start block for the "Note on" node
const START_MARKER_SPACE = 130;
const START_NODE_W = 92;
const START_NODE_H = 30;
// Visible port dots and the (larger, invisible) area that grabs them
const PORT_R = 7;
const PORT_HIT_R = 16;
// Background dot grid (moves and scales with the view)
const GRID = 22;

export type ConnectionKind = 'next' | 'off';

export type GraphSelection =
    {kind: 'block', id: BlockId} |
    // Several blocks (box selection, Shift+click)
    {kind: 'blocks', ids: BlockId[]} |
    {kind: 'connection', from: BlockId, type: ConnectionKind, to: BlockId} |
    undefined;

export function selectedBlockIds(selection: GraphSelection): BlockId[] {
    return selection?.kind === 'block' ? [selection.id] : selection?.kind === 'blocks' ? selection.ids : [];
}

export interface BlockMove {
    id: BlockId;
    x: number;
    y: number;
}

export interface BlockGraphProps {
    map: BlockMap;
    roles: Map<BlockId, BlockRole>;
    // Blocks the preview is running right now
    runningBlocks?: Set<BlockId>;
    selection: GraphSelection;
    select: (selection: GraphSelection) => any;
    readOnly: boolean;
    // The map has errors (red frame)
    invalid?: boolean;
    // Changes the map without an undo step (during a drag); endGesture adds the undo step
    beginGesture: () => any;
    moveLive: (moves: BlockMove[]) => any;
    endGesture: () => any;
    // Arranges the blocks automatically
    arrange: () => any;
    connect: (from: BlockId, type: ConnectionKind, to: BlockId) => any;
    // The "Note on" node was connected to a block: it becomes the start block
    setStart: (id: BlockId) => any;
    removeConnection: (from: BlockId, type: ConnectionKind, to: BlockId) => any;
    deleteSelected: () => any;
    copySelected: () => any;
    paste: () => any;
    // Changes whenever another range is shown, to fit the view again
    fitKey: string;
    toolbar?: React.ReactNode;
    // Shown in the bottom left corner (the preview's voice values)
    overlay?: React.ReactNode;
    // Right-click (without dragging the view): `at` in graph coordinates, `selection` as it is after the click (a block
    // that was not selected is selected first)
    openMenu?: (ev: React.MouseEvent, at: Point, selection: GraphSelection) => any;
}

interface View {
    x: number;
    y: number;
    k: number;
}

export interface Point {
    x: number;
    y: number;
}

type Gesture =
    {type: 'pan', start: Point, view: View} |
    {type: 'move', ids: BlockId[], start: Point, starts: Map<BlockId, Point>, moved: boolean} |
    {type: 'connect', from: BlockId | 'start', connection: ConnectionKind, cursor: Point} |
    // Selection box in world coordinates
    {type: 'box', start: Point, cursor: Point, additive: boolean, before: BlockId[]};

function outPort(block: Block, type: ConnectionKind): Point {
    return type === 'next' ?
        {x: block.visualX + BLOCK_W, y: block.visualY + BLOCK_H / 2} :
        {x: block.visualX + BLOCK_W / 2, y: block.visualY + BLOCK_H};
}

function inPort(block: Block, type: ConnectionKind): Point {
    return type === 'next' ?
        {x: block.visualX, y: block.visualY + BLOCK_H / 2} :
        {x: block.visualX + BLOCK_W / 2, y: block.visualY};
}

/** Cubic spline whose tangents follow the port direction at both ends */
function splinePath(from: Point, to: Point, type: ConnectionKind) {
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const h = Math.min(180, Math.max(40, dist * 0.5));
    const [dx, dy] = type === 'next' ? [1, 0] : [0, 1];
    return `M${from.x} ${from.y} C${from.x + dx * h} ${from.y + dy * h} ${to.x - dx * h} ${to.y - dy * h} ${to.x} ${to.y}`;
}

/**
 * A loop (a next connection back to the same block or to one further left): leaves to the right, goes up and over the
 * top of the blocks, and comes down into the target from the left.
 */
function loopPath(block: Block, target: Block) {
    const from = outPort(block, 'next');
    const to = inPort(target, 'next');
    const top = Math.min(block.visualY, target.visualY) - 40;
    return `M${from.x} ${from.y} C${from.x + 50} ${from.y} ${from.x + 50} ${top} ${from.x - 10} ${top} ` +
        `L${to.x + 10} ${top} C${to.x - 50} ${top} ${to.x - 50} ${to.y} ${to.x} ${to.y}`;
}

/** Where the "Note on" node is: left of the start block, or left of all blocks if there is none */
function startNodePosition(map: BlockMap): Point {
    const start = map.blocks.find((b) => b.uid === map.startBlock);
    if (start) {
        const to = inPort(start, 'next');
        return {x: to.x - START_MARKER_SPACE + 10, y: to.y - START_NODE_H / 2};
    }
    if (map.blocks.length === 0) {
        return {x: 0, y: 0};
    }
    return {
        x: Math.min(...map.blocks.map((b) => b.visualX)) - START_MARKER_SPACE + 10,
        y: Math.min(...map.blocks.map((b) => b.visualY)) + BLOCK_H / 2 - START_NODE_H / 2,
    };
}

function roleClass(role: BlockRole) {
    return role === 'inverted' ? ' tt-vb-inverted' : role === 'both' ? ' tt-vb-error' :
        role === 'unconnected' ? ' tt-vb-unconnected' : '';
}

/** A port dot with a larger invisible area around it that starts the drag */
function Port(props: {x: number, y: number, kind: 'next' | 'off', title: string,
    onPointerDown: (ev: React.PointerEvent) => any}) {
    return <g>
        <circle cx={props.x} cy={props.y} r={PORT_R} className={'tt-vport tt-vport-' + props.kind}/>
        <circle cx={props.x} cy={props.y} r={PORT_HIT_R} className={'tt-vport-hit'} onPointerDown={props.onPointerDown}>
            <title>{props.title}</title>
        </circle>
    </g>;
}

export function BlockGraph(props: BlockGraphProps) {
    const {map} = props;
    const container = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<View>({k: 1, x: 40, y: 40});
    const [gesture, setGesture] = useState<Gesture>();
    const [hover, setHover] = useState<BlockId | 'start'>();
    // Where the right button went down and whether the view was dragged since: a right-click without dragging opens
    // the menu
    const rightDown = useRef<{x: number, y: number, moved: boolean}>(undefined);
    const selectedIds = new Set(selectedBlockIds(props.selection));
    const toWorld = (clientX: number, clientY: number): Point => {
        const rect = container.current.getBoundingClientRect();
        return {x: (clientX - rect.left - view.x) / view.k, y: (clientY - rect.top - view.y) / view.k};
    };
    const blockAt = (p: Point) => map.blocks.find((b) => p.x >= b.visualX && p.x <= b.visualX + BLOCK_W &&
        p.y >= b.visualY && p.y <= b.visualY + BLOCK_H);

    const fit = () => {
        const el = container.current;
        if (!el || map.blocks.length === 0) {
            setView({k: 1, x: 40 + START_MARKER_SPACE, y: 40});
            return;
        }
        const minX = Math.min(...map.blocks.map((b) => b.visualX)) - 70 - START_MARKER_SPACE;
        const minY = Math.min(...map.blocks.map((b) => b.visualY)) - 60;
        const maxX = Math.max(...map.blocks.map((b) => b.visualX + BLOCK_W)) + 70;
        const maxY = Math.max(...map.blocks.map((b) => b.visualY + BLOCK_H)) + 40;
        const k = Math.min(1.4, Math.max(0.2, Math.min(el.clientWidth / (maxX - minX), el.clientHeight / (maxY - minY))));
        setView({
            k,
            x: (el.clientWidth - (maxX - minX) * k) / 2 - minX * k,
            y: (el.clientHeight - (maxY - minY) * k) / 2 - minY * k,
        });
    };
    useLayoutEffect(fit, [props.fitKey]);
    const zoomAt = (factor: number, cx?: number, cy?: number) => {
        const el = container.current;
        const px = cx ?? el.clientWidth / 2;
        const py = cy ?? el.clientHeight / 2;
        const k = Math.min(3, Math.max(0.15, view.k * factor));
        setView({k, x: px - (px - view.x) * k / view.k, y: py - (py - view.y) * k / view.k});
    };
    useEffect(() => {
        // Wheel zoom around the cursor; passive listeners can't prevent scrolling, so register it by hand
        const el = container.current;
        const onWheel = (ev: WheelEvent) => {
            ev.preventDefault();
            const rect = el.getBoundingClientRect();
            zoomAt(ev.deltaY < 0 ? 1.12 : 1 / 1.12, ev.clientX - rect.left, ev.clientY - rect.top);
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        return () => el.removeEventListener('wheel', onWheel);
    });

    /** Blocks in the box: left to right selects every block the box touches, right to left only those inside it */
    const boxed = (g: Extract<Gesture, {type: 'box'}>) => {
        const x0 = Math.min(g.start.x, g.cursor.x);
        const x1 = Math.max(g.start.x, g.cursor.x);
        const y0 = Math.min(g.start.y, g.cursor.y);
        const y1 = Math.max(g.start.y, g.cursor.y);
        const touching = g.cursor.x >= g.start.x;
        return map.blocks.filter((b) => touching ?
            b.visualX <= x1 && b.visualX + BLOCK_W >= x0 && b.visualY <= y1 && b.visualY + BLOCK_H >= y0 :
            b.visualX >= x0 && b.visualX + BLOCK_W <= x1 && b.visualY >= y0 && b.visualY + BLOCK_H <= y1,
        ).map((b) => b.uid);
    };

    const endGesture = () => {
        if (gesture?.type === 'move' && gesture.moved) {
            props.endGesture();
        }
        setGesture(undefined);
    };
    const onPointerMove = (ev: React.PointerEvent) => {
        if (!gesture) {
            return;
        }
        if (!(ev.buttons & 7)) {
            // Released without a pointerup reaching the graph
            endGesture();
            return;
        }
        if (gesture.type === 'pan') {
            if (rightDown.current && Math.hypot(ev.clientX - rightDown.current.x, ev.clientY - rightDown.current.y) > 4) {
                rightDown.current.moved = true;
            }
            setView({...gesture.view, x: gesture.view.x + ev.clientX - gesture.start.x,
                y: gesture.view.y + ev.clientY - gesture.start.y});
        } else if (gesture.type === 'move') {
            const p = toWorld(ev.clientX, ev.clientY);
            const dx = p.x - gesture.start.x;
            const dy = p.y - gesture.start.y;
            if (!gesture.moved && Math.hypot(dx, dy) < 3) {
                return;
            }
            if (!gesture.moved) {
                props.beginGesture();
            }
            setGesture({...gesture, moved: true});
            props.moveLive(gesture.ids.map((id) => ({
                id, x: Math.round(gesture.starts.get(id).x + dx), y: Math.round(gesture.starts.get(id).y + dy),
            })));
        } else if (gesture.type === 'box') {
            const next = {...gesture, cursor: toWorld(ev.clientX, ev.clientY)};
            setGesture(next);
            const ids = [...new Set([...(next.additive ? next.before : []), ...boxed(next)])];
            props.select(ids.length === 0 ? undefined : ids.length === 1 ? {id: ids[0], kind: 'block'} :
                {ids, kind: 'blocks'});
        } else {
            setGesture({...gesture, cursor: toWorld(ev.clientX, ev.clientY)});
        }
    };
    const onPointerUp = (ev: React.PointerEvent) => {
        if (gesture?.type === 'connect') {
            const target = blockAt(toWorld(ev.clientX, ev.clientY));
            if (gesture.from === 'start') {
                if (target) {
                    props.setStart(target.uid);
                }
            } else if (target) {
                props.connect(gesture.from, gesture.connection, target.uid);
            } else if (gesture.connection === 'off') {
                // Dropping an off connection on empty space removes it
                const from = map.blocks.find((b) => b.uid === gesture.from);
                if (from?.offBlock !== undefined) {
                    props.removeConnection(from.uid, 'off', from.offBlock);
                }
            }
        }
        endGesture();
    };

    const connections: React.ReactNode[] = [];
    for (const block of map.blocks) {
        const draw = (to: BlockId, type: ConnectionKind) => {
            const target = map.blocks.find((b) => b.uid === to);
            if (!target) {
                return;
            }
            const selected = props.selection?.kind === 'connection' && props.selection.from === block.uid &&
                props.selection.type === type && props.selection.to === to;
            const backwards = type === 'next' && target.visualX <= block.visualX + BLOCK_W / 2;
            const d = backwards ? loopPath(block, target) : splinePath(outPort(block, type), inPort(target, type), type);
            connections.push(<g key={`${block.uid}-${type}-${to}`}>
                <path d={d} className={'tt-vc-hit'} onPointerDown={(ev) => {
                    if (ev.button !== 0) {
                        return;
                    }
                    ev.stopPropagation();
                    props.select({from: block.uid, kind: 'connection', to, type});
                    container.current.focus();
                }}/>
                <path
                    d={d}
                    className={'tt-vc tt-vc-' + type + (selected ? ' tt-vc-selected' : '')}
                    markerEnd={`url(#tt-arrow-${selected ? 'selected' : type})`}
                />
            </g>);
        };
        block.outputBlocks.forEach((to) => draw(to, 'next'));
        if (block.offBlock !== undefined) {
            draw(block.offBlock, 'off');
        }
    }

    const startBlock = map.blocks.find((b) => b.uid === map.startBlock);
    const startNode = startNodePosition(map);
    const startOut: Point = {x: startNode.x + START_NODE_W, y: startNode.y + START_NODE_H / 2};

    let dragLine: React.ReactNode;
    if (gesture?.type === 'connect') {
        const from = gesture.from === 'start' ? startOut :
            outPort(map.blocks.find((b) => b.uid === gesture.from), gesture.connection);
        const target = blockAt(gesture.cursor);
        const end = target ? inPort(target, gesture.connection) : gesture.cursor;
        dragLine = <path d={splinePath(from, end, gesture.connection)}
            className={'tt-vc tt-vc-drag tt-vc-' + (gesture.from === 'start' ? 'start' : gesture.connection)}/>;
    }
    let box: React.ReactNode;
    if (gesture?.type === 'box') {
        const touching = gesture.cursor.x >= gesture.start.x;
        box = <rect
            x={Math.min(gesture.start.x, gesture.cursor.x)}
            y={Math.min(gesture.start.y, gesture.cursor.y)}
            width={Math.abs(gesture.cursor.x - gesture.start.x)}
            height={Math.abs(gesture.cursor.y - gesture.start.y)}
            className={'tt-vbox ' + (touching ? 'tt-vbox-touch' : 'tt-vbox-inside')}
            vectorEffect={'non-scaling-stroke'}
        />;
    }
    const startConnect = (from: BlockId | 'start', type: ConnectionKind) => (ev: React.PointerEvent) => {
        if (ev.button !== 0) {
            return;
        }
        ev.stopPropagation();
        ev.preventDefault();
        container.current.setPointerCapture(ev.pointerId);
        setGesture({connection: type, cursor: toWorld(ev.clientX, ev.clientY), from, type: 'connect'});
    };

    return <div
        className={'tt-vgraph' + (gesture?.type === 'pan' ? ' tt-vgraph-panning' : '') +
            (props.invalid ? ' tt-vgraph-invalid' : '')}
        style={{
            backgroundPosition: `${view.x}px ${view.y}px`,
            backgroundSize: `${GRID * view.k}px ${GRID * view.k}px`,
        }}
        ref={container}
        tabIndex={0}
        onKeyDown={(ev) => {
            const ctrl = ev.ctrlKey || ev.metaKey;
            if ((ev.key === 'Delete' || ev.key === 'Backspace') && !props.readOnly) {
                props.deleteSelected();
                ev.preventDefault();
            } else if (ev.key === 'Escape') {
                props.select(undefined);
            } else if (ctrl && ev.key.toLowerCase() === 'c') {
                props.copySelected();
                ev.preventDefault();
            } else if (ctrl && ev.key.toLowerCase() === 'v' && !props.readOnly) {
                props.paste();
                ev.preventDefault();
            } else if (ctrl && ev.key.toLowerCase() === 'd' && !props.readOnly) {
                props.copySelected();
                props.paste();
                ev.preventDefault();
            } else if (ctrl && ev.key.toLowerCase() === 'a') {
                props.select(map.blocks.length > 0 ? {ids: map.blocks.map((b) => b.uid), kind: 'blocks'} : undefined);
                ev.preventDefault();
            }
        }}
        onContextMenu={(ev) => {
            ev.preventDefault();
            const dragged = rightDown.current?.moved;
            rightDown.current = undefined;
            if (dragged || !props.openMenu) {
                return;
            }
            const at = toWorld(ev.clientX, ev.clientY);
            const block = blockAt(at);
            let selection = props.selection;
            if (block && !selectedIds.has(block.uid)) {
                // Right-clicking a block that isn't selected selects it, so the menu acts on it
                selection = {id: block.uid, kind: 'block'};
                props.select(selection);
            }
            props.openMenu(ev, at, selection);
        }}
        onPointerDown={(ev) => {
            ev.preventDefault();
            container.current.focus();
            (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
            if (ev.button === 0) {
                // Left: selection box (Shift adds to the selection)
                const p = toWorld(ev.clientX, ev.clientY);
                if (!ev.shiftKey) {
                    props.select(undefined);
                }
                setGesture({additive: ev.shiftKey, before: [...selectedIds], cursor: p, start: p, type: 'box'});
            } else {
                // Right or middle: move the view (a right-click without moving opens the menu)
                rightDown.current = ev.button === 2 ? {moved: false, x: ev.clientX, y: ev.clientY} : undefined;
                setGesture({start: {x: ev.clientX, y: ev.clientY}, type: 'pan', view});
            }
        }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={endGesture}
        onLostPointerCapture={() => gesture && endGesture()}
    >
        <svg className={'tt-vgraph-svg'}>
            <defs>
                {(['next', 'off', 'selected', 'start'] as const).map((type) => <marker
                    key={type} id={`tt-arrow-${type}`} viewBox={'0 0 10 10'} refX={9} refY={5}
                    markerWidth={7} markerHeight={7} orient={'auto-start-reverse'}
                >
                    <path d={'M0 0L10 5L0 10z'} className={'tt-vc-arrow-' + type}/>
                </marker>)}
            </defs>
            <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
                {connections}
                {startBlock && <path d={splinePath(startOut, inPort(startBlock, 'next'), 'next')}
                    className={'tt-vc tt-vc-start'} markerEnd={'url(#tt-arrow-start)'}/>}
                {dragLine}
                <g
                    className={'tt-vstart'}
                    onPointerEnter={() => setHover('start')}
                    onPointerLeave={() => setHover(undefined)}
                >
                    <title>A note starts here: connect it to the first block (one block)</title>
                    <rect x={startNode.x} y={startNode.y} width={START_NODE_W} height={START_NODE_H} rx={15}
                        className={'tt-vstart-pill'}/>
                    <text x={startNode.x + START_NODE_W / 2 - 4} y={startNode.y + START_NODE_H / 2 + 1}
                        className={'tt-vstart-text'}>▶ NOTE ON</text>
                    {!props.readOnly && (hover === 'start' || !startBlock) && !gesture && <Port
                        x={startOut.x} y={startOut.y} kind={'next'}
                        title={'Drag to a block: the note starts with it'}
                        onPointerDown={startConnect('start', 'next')}
                    />}
                </g>
                {map.blocks.map((block) => {
                    const role = props.roles.get(block.uid) || 'unconnected';
                    const selected = selectedIds.has(block.uid);
                    const info = targetInfo(block.target);
                    const modulation = MODULATION_INFO[block.modulation.type];
                    const direction = DIRECTION_SYMBOL[thresholdDirection(block.modulation)];
                    const delay = block.modulation.type === ModulationType.delay;
                    const showPorts = !props.readOnly && hover === block.uid && !gesture;
                    return <g
                        key={block.uid}
                        transform={`translate(${block.visualX} ${block.visualY})`}
                        onPointerEnter={() => setHover(block.uid)}
                        onPointerLeave={() => setHover(undefined)}
                    >
                        <foreignObject x={-BLOCK_PAD} y={-BLOCK_PAD} width={BLOCK_W + 2 * BLOCK_PAD}
                            height={BLOCK_H + 2 * BLOCK_PAD}>
                            <div
                                style={{height: BLOCK_H, margin: BLOCK_PAD, width: BLOCK_W}}
                                className={'tt-vb' + roleClass(role) + (selected ? ' tt-vb-selected' : '') +
                                    (block.persistent ? ' tt-vb-sustain' : '') + (delay ? ' tt-vb-delay' : '') +
                                    (props.runningBlocks?.has(block.uid) ?
                                        (role === 'inverted' ? ' tt-vb-running-release' : ' tt-vb-running') : '')}
                                title={describeBlock(block.target, block.modulation, block.targetFactor, block.periodMS)}
                                draggable={false}
                                onDragStart={(ev) => ev.preventDefault()}
                                onPointerDown={(ev) => {
                                    if (ev.button !== 0) {
                                        return;
                                    }
                                    // No text selection or native drag ("drag as a picture") from a block
                                    ev.preventDefault();
                                    ev.stopPropagation();
                                    container.current.focus();
                                    let ids: BlockId[];
                                    if (ev.shiftKey) {
                                        // Shift+click adds or removes the block
                                        ids = selected ? [...selectedIds].filter((id) => id !== block.uid) :
                                            [...selectedIds, block.uid];
                                    } else {
                                        // Dragging a selected block moves the whole selection
                                        ids = selected ? [...selectedIds] : [block.uid];
                                    }
                                    props.select(ids.length === 0 ? undefined : ids.length === 1 ?
                                        {id: ids[0], kind: 'block'} : {ids, kind: 'blocks'});
                                    if (!props.readOnly && ids.includes(block.uid)) {
                                        container.current.setPointerCapture(ev.pointerId);
                                        setGesture({
                                            ids, moved: false, start: toWorld(ev.clientX, ev.clientY),
                                            starts: new Map(map.blocks.filter((b) => ids.includes(b.uid))
                                                .map((b) => [b.uid, {x: b.visualX, y: b.visualY}])),
                                            type: 'move',
                                        });
                                    }
                                }}
                            >
                                <div className={'tt-vb-line'}>
                                    <Icon name={modulation.icon}/>
                                    <span className={'tt-vb-type'}>{modulation.name}</span>
                                    <span className={'tt-vb-id'}>#{block.uid}</span>
                                </div>
                                {delay ? <div className={'tt-vb-line tt-vb-target'}>
                                    <span className={'tt-vb-target-name'}>Waits</span>
                                    <span className={'tt-vb-wait'}>
                                        {blockValueText(block.modulation, block.targetFactor, info, block.periodMS)}
                                    </span>
                                </div> : <div className={'tt-vb-line tt-vb-target'}>
                                    <span className={'tt-vb-target-name'}>{info.name}</span>
                                    <span className={'tt-vb-dir'}>{direction}</span>
                                    <span>{blockValueText(block.modulation, block.targetFactor, info)}</span>
                                </div>}
                                {block.persistent && <span className={'tt-vb-tag tt-vb-tag-hold'}>
                                    <Icon name={'pause-fill'}/>SUSTAIN
                                </span>}
                            </div>
                        </foreignObject>
                        {showPorts && !block.persistent && block.outputBlocks.length < OUTPUTS && <Port
                            x={BLOCK_W} y={BLOCK_H / 2} kind={'next'}
                            title={'Drag to a block: start it when this block is done'}
                            onPointerDown={startConnect(block.uid, 'next')}
                        />}
                        {showPorts && role !== 'inverted' && <Port
                            x={BLOCK_W / 2} y={BLOCK_H} kind={'off'}
                            title={'Drag to a block: start it when the key is released during this block'}
                            onPointerDown={startConnect(block.uid, 'off')}
                        />}
                    </g>;
                })}
                {box}
            </g>
        </svg>
        <div className={'tt-vgraph-tools'} onPointerDown={(ev) => ev.stopPropagation()}>
            {props.toolbar}
        </div>
        {props.overlay}
        <div className={'tt-vgraph-zoom'} onPointerDown={(ev) => ev.stopPropagation()}>
            <button type={'button'} className={'tt-small-btn'} aria-label={'Zoom out'} title={'Zoom out'}
                onClick={() => zoomAt(1 / 1.25)}><Icon name={'dash-lg'}/></button>
            <span className={'tt-vgraph-zoom-text'}>{Math.round(view.k * 100)} %</span>
            <button type={'button'} className={'tt-small-btn'} aria-label={'Zoom in'} title={'Zoom in'}
                onClick={() => zoomAt(1.25)}><Icon name={'plus-lg'}/></button>
            <button type={'button'} className={'tt-chip-btn'} title={'Show all blocks'} onClick={fit}>Fit</button>
            {!props.readOnly && <button
                type={'button'}
                className={'tt-chip-btn'}
                title={'Arrange the blocks automatically: each path in its own row from left to right, the release ' +
                    'blocks below'}
                onClick={() => {
                    props.arrange();
                    window.setTimeout(fit, 0);
                }}
            ><Icon name={'diagram-3'}/> Arrange</button>}
        </div>
    </div>;
}
