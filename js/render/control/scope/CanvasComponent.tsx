import React, {useEffect, useRef} from "react";

export interface CanvasProps {
    // Draws in CSS pixels; the canvas itself has the screen's pixel density, so lines stay sharp
    render: (ctx: CanvasRenderingContext2D, width: number, height: number) => void;
    renderDeps: React.DependencyList;
}

export function CanvasComponent(props: CanvasProps) {
    const canvasRef = useRef<HTMLCanvasElement>();
    const divRef = useRef<HTMLDivElement>();
    // The resize observer draws with the newest props
    const latest = useRef(props);
    latest.current = props;
    const refresh = () => {
        const canvas = canvasRef.current;
        const div = divRef.current;
        const ctx = canvas && canvas.getContext('2d');
        if (!canvas || !div || !ctx) {
            return;
        }
        const width = div.offsetWidth;
        const height = div.offsetHeight;
        // The canvas may be in a popped-out window with another pixel density
        const ratio = (div.ownerDocument.defaultView || window).devicePixelRatio || 1;
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        canvas.style.width = width + 'px';
        canvas.style.height = height + 'px';
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        // The CSS panel provides the background; clearing also avoids stale pixels after a resize
        ctx.clearRect(0, 0, width, height);
        ctx.imageSmoothingEnabled = true;
        latest.current.render(ctx, width, height);
    };
    useEffect(refresh, props.renderDeps);
    useEffect(() => {
        const div = divRef.current;
        const observer = new ResizeObserver(refresh);
        observer.observe(div);
        return () => observer.disconnect();
    }, []);
    return <div ref={divRef} style={{height: '100%', overflow: 'hidden', width: '100%'}}>
        <canvas ref={canvasRef} className={'tt-canvas'}/>
    </div>;
}
