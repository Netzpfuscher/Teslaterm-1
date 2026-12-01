import React, {useEffect, useLayoutEffect, useRef, useState} from "react";
import {BLOCK_HEIGHT, BLOCK_WIDTH} from "../../../common/vms/VMSLayout";
import {Block, BlockId, BlockMap, OUTPUTS} from "../../../common/vms/VMS";
import {
    describeBlock,
    DIRECTION_SYMBOL,
    MODULATION_INFO,
    targetInfo,
    thresholdDirection,
    valueText,
} from "../../../common/vms/VMSUnits";
import {BlockRole} from "../../../common/vms/VMSValidation";
import {Icon} from "../../TTWidgets";

export const BLOCK_W = BLOCK_WIDTH;
export const BLOCK_H = BLOCK_HEIGHT;
// Room around a block's box so its border, outline and shadow aren't clipped by the foreignObject
const BLOCK_PAD = 10;
// Space left of the start block for the "Note on" marker
const START_MARKER_SPACE = 130;

export type ConnectionKind = 'next' | 'off';

export type GraphSelection =
    {kind: 'block', id: BlockId} |
    {kind: 'connection', from: BlockId, type: ConnectionKind, to: BlockId} |
    undefined;

export interface BlockGraphProps {
    map: BlockMap;
    roles: Map<BlockId, BlockRole>;
    // Blocks the preview is running right now
    runningBlocks?: Set<BlockId>;
    selection: GraphSelection;
    select: (selection: GraphSelection) => any;
    readOnly: boolean;
    // Changes the map without an undo step (during a drag); endGesture adds the undo step
    beginGesture: () => any;
    moveLive: (id: BlockId, x: number, y: number) => any;
    endGesture: () => any;
    // Arranges the blocks automatically
    arrange: () => any;
    connect: (from: BlockId, type: ConnectionKind, to: BlockId) => any;
    removeConnection: (from: BlockId, type: ConnectionKind, to: BlockId) => any;
    deleteSelected: () => any;
    // Changes whenever another range is shown, to fit the view again
    fitKey: string;
    toolbar?: React.ReactNode;
}

interface View {
    x: number;
    y: number;
    k: number;
}

interface Point {
    x: number;
    y: number;
}

type Gesture =
    {type: 'pan', start: Point, view: View} |
    {type: 'move', id: BlockId, start: Point, blockStart: Point, moved: boolean} |
    {type: 'connect', from: BlockId, connection: ConnectionKind, cursor: Point};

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

/** Where a note starts: not a block, just marks the entry into the start block */
function StartMarker(props: {block: Block | undefined}) {
    if (!props.block) {
        return null;
    }
    const to = inPort(props.block, 'next');
    const width = 92;
    const x = to.x - START_MARKER_SPACE + 10;
    return <g className={'tt-vstart'}>
        <title>A note starts with this block (the start block of the range)</title>
        <path d={`M${x + width} ${to.y} L${to.x - 2} ${to.y}`} className={'tt-vc tt-vc-start'}
            markerEnd={'url(#tt-arrow-start)'}/>
        <rect x={x} y={to.y - 15} width={width} height={30} rx={15} className={'tt-vstart-pill'}/>
        <text x={x + width / 2} y={to.y + 1} className={'tt-vstart-text'}>▶ NOTE ON</text>
    </g>;
}

function roleClass(role: BlockRole) {
    return role === 'inverted' ? ' tt-vb-inverted' : role === 'both' ? ' tt-vb-error' :
        role === 'unconnected' ? ' tt-vb-unconnected' : '';
}

export function BlockGraph(props: BlockGraphProps) {
    const {map} = props;
    const container = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<View>({k: 1, x: 40, y: 40});
    const [gesture, setGesture] = useState<Gesture>();
    const [hover, setHover] = useState<BlockId>();
    const toWorld = (clientX: number, clientY: number): Point => {
        const rect = container.current.getBoundingClientRect();
        return {x: (clientX - rect.left - view.x) / view.k, y: (clientY - rect.top - view.y) / view.k};
    };
    const blockAt = (p: Point) => map.blocks.find((b) => p.x >= b.visualX && p.x <= b.visualX + BLOCK_W &&
        p.y >= b.visualY && p.y <= b.visualY + BLOCK_H);

    const fit = () => {
        const el = container.current;
        if (!el || map.blocks.length === 0) {
            setView({k: 1, x: 40, y: 40});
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

    const onPointerMove = (ev: React.PointerEvent) => {
        if (!gesture) {
            return;
        }
        if (gesture.type === 'pan') {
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
            props.moveLive(gesture.id, Math.round(gesture.blockStart.x + dx), Math.round(gesture.blockStart.y + dy));
        } else {
            setGesture({...gesture, cursor: toWorld(ev.clientX, ev.clientY)});
        }
    };
    const onPointerUp = (ev: React.PointerEvent) => {
        if (gesture?.type === 'move' && gesture.moved) {
            props.endGesture();
        } else if (gesture?.type === 'connect') {
            const target = blockAt(toWorld(ev.clientX, ev.clientY));
            if (target) {
                props.connect(gesture.from, gesture.connection, target.uid);
            } else if (gesture.connection === 'off') {
                // Dropping an off connection on empty space removes it
                const from = map.blocks.find((b) => b.uid === gesture.from);
                if (from?.offBlock !== undefined) {
                    props.removeConnection(gesture.from, 'off', from.offBlock);
                }
            }
        }
        setGesture(undefined);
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

    let dragLine: React.ReactNode;
    if (gesture?.type === 'connect') {
        const from = map.blocks.find((b) => b.uid === gesture.from);
        const target = blockAt(gesture.cursor);
        const end = target ? inPort(target, gesture.connection) : gesture.cursor;
        dragLine = <path d={splinePath(outPort(from, gesture.connection), end, gesture.connection)}
            className={'tt-vc tt-vc-drag tt-vc-' + gesture.connection}/>;
    }

    return <div
        className={'tt-vgraph' + (gesture?.type === 'pan' ? ' tt-vgraph-panning' : '')}
        ref={container}
        tabIndex={0}
        onKeyDown={(ev) => {
            if ((ev.key === 'Delete' || ev.key === 'Backspace') && !props.readOnly) {
                props.deleteSelected();
                ev.preventDefault();
            } else if (ev.key === 'Escape') {
                props.select(undefined);
            }
        }}
        onPointerDown={(ev) => {
            if (ev.button !== 0) {
                return;
            }
            (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
            props.select(undefined);
            setGesture({start: {x: ev.clientX, y: ev.clientY}, type: 'pan', view});
        }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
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
                <StartMarker block={map.blocks.find((b) => b.uid === map.startBlock)}/>
                {connections}
                {dragLine}
                {map.blocks.map((block) => {
                    const role = props.roles.get(block.uid) || 'unconnected';
                    const selected = props.selection?.kind === 'block' && props.selection.id === block.uid;
                    const info = targetInfo(block.target);
                    const modulation = MODULATION_INFO[block.modulation.type];
                    const direction = DIRECTION_SYMBOL[thresholdDirection(block.modulation)];
                    const showPorts = !props.readOnly && hover === block.uid && !gesture;
                    const startConnect = (type: ConnectionKind) => (ev: React.PointerEvent) => {
                        ev.stopPropagation();
                        container.current.setPointerCapture(ev.pointerId);
                        setGesture({connection: type, cursor: toWorld(ev.clientX, ev.clientY), from: block.uid,
                            type: 'connect'});
                    };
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
                                    (block.persistent ? ' tt-vb-sustain' : '') +
                                    (props.runningBlocks?.has(block.uid) ?
                                        (role === 'inverted' ? ' tt-vb-running-release' : ' tt-vb-running') : '')}
                                title={describeBlock(block.target, block.modulation, block.targetFactor, block.periodMS)}
                                onPointerDown={(ev) => {
                                    if (ev.button !== 0) {
                                        return;
                                    }
                                    ev.stopPropagation();
                                    container.current.focus();
                                    props.select({id: block.uid, kind: 'block'});
                                    if (!props.readOnly) {
                                        container.current.setPointerCapture(ev.pointerId);
                                        setGesture({
                                            blockStart: {x: block.visualX, y: block.visualY}, id: block.uid,
                                            moved: false, start: toWorld(ev.clientX, ev.clientY), type: 'move',
                                        });
                                    }
                                }}
                            >
                                <div className={'tt-vb-line'}>
                                    <Icon name={modulation.icon}/>
                                    <span className={'tt-vb-type'}>{modulation.name}</span>
                                    <span className={'tt-vb-id'}>#{block.uid}</span>
                                </div>
                                <div className={'tt-vb-line tt-vb-target'}>
                                    <span className={'tt-vb-target-name'}>{info.name}</span>
                                    <span className={'tt-vb-dir'}>{direction}</span>
                                    <span>{valueText(block.targetFactor, info)}</span>
                                </div>
                                {block.persistent && <span className={'tt-vb-tag tt-vb-tag-hold'}>
                                    <Icon name={'pause-fill'}/>SUSTAIN
                                </span>}
                            </div>
                        </foreignObject>
                        {showPorts && !block.persistent && block.outputBlocks.length < OUTPUTS && <circle
                            cx={BLOCK_W} cy={BLOCK_H / 2} r={7} className={'tt-vport tt-vport-next'}
                            onPointerDown={startConnect('next')}
                        ><title>Drag to a block: start it when this block is done</title></circle>}
                        {showPorts && role !== 'inverted' && <circle
                            cx={BLOCK_W / 2} cy={BLOCK_H} r={7} className={'tt-vport tt-vport-off'}
                            onPointerDown={startConnect('off')}
                        ><title>Drag to a block: start it when the key is released during this block</title></circle>}
                    </g>;
                })}
            </g>
        </svg>
        <div className={'tt-vgraph-tools'} onPointerDown={(ev) => ev.stopPropagation()}>
            {props.toolbar}
        </div>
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
                title={'Arrange the blocks automatically: the path from left to right, blocks started together ' +
                    'stacked, the release blocks below'}
                onClick={() => {
                    props.arrange();
                    window.setTimeout(fit, 0);
                }}
            ><Icon name={'diagram-3'}/> Arrange</button>}
        </div>
    </div>;
}
