import React, {CSSProperties, useContext, useEffect, useRef, useState} from "react";
import {Button} from "react-bootstrap";
import DropdownMenu from "react-bootstrap/DropdownMenu";
import {createPortal} from "react-dom";
import {OverlayContainerContext} from "./PopOutWindow";

export interface DropdownProps {
    children: React.ReactNode;
    title: React.ReactNode;
    style?: CSSProperties;
    // Bootstrap button variant of the toggle, defaults to "primary"
    variant?: string;
    className?: string;
    menuClassName?: string;
    // Minimum width of the menu in pixels (it is never narrower than the toggle button)
    menuMinWidth?: number;
    disabled?: boolean;
    ariaLabel?: string;
}

/**
 * A dropdown that renders its menu in a body portal.
 *
 * The application uses several panels with their own stacking contexts and
 * overflow clipping (scope panels, scrollable sliders, Allotment panes).
 * Keeping the menu inside such a panel makes it open behind or get clipped by
 * the panel. A fixed portal keeps the menu above the whole UI while preserving
 * the lightweight custom toggle behavior. In a pop-out window (PopOutWindow) the menu opens in that window.
 */
export function TTDropdown(props: DropdownProps) {
    const [shown, setShown] = useState(false);
    const buttonRef = useRef<HTMLButtonElement>();
    const menuRef = useRef<HTMLDivElement>();
    const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
    // The window the button is in: the main window or a pop-out
    const container = useContext(OverlayContainerContext) ?? document.body;
    const doc = container.ownerDocument;
    const win = doc.defaultView ?? window;

    const placeMenu = () => {
        if (!buttonRef.current) {
            return;
        }
        const rect = buttonRef.current.getBoundingClientRect();
        const width = Math.max(rect.width, props.menuMinWidth ?? 190);
        const maxHeight = Math.min(340, Math.max(160, win.innerHeight - 16));
        let top = rect.bottom + 4;
        if (top + Math.min(maxHeight, 240) > win.innerHeight) {
            top = Math.max(8, rect.top - Math.min(maxHeight, 240) - 4);
        }
        // The menu can be wider than its minimum (long entries): keep the real width inside the window
        const shownWidth = Math.max(width, menuRef.current?.offsetWidth ?? 0);
        const left = Math.min(Math.max(8, rect.left), Math.max(8, win.innerWidth - shownWidth - 8));
        setMenuStyle({
            left,
            maxHeight,
            minWidth: width,
            top,
            zIndex: 2147483000,
        });
    };

    useEffect(() => {
        if (!shown) {
            return;
        }
        placeMenu();
        const onPointerDown = (ev: MouseEvent) => {
            const target = ev.target as Node;
            if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) {
                return;
            }
            setShown(false);
        };
        const onKeyDown = (ev: KeyboardEvent) => {
            if (ev.key === 'Escape') {
                setShown(false);
            }
        };
        const onViewportChange = () => placeMenu();
        // The menu's width is only known once it is in the page, and changes when a submenu opens
        const ResizeObs = (win as Window & typeof globalThis).ResizeObserver;
        const sizeWatch = menuRef.current && ResizeObs ? new ResizeObs(() => placeMenu()) : undefined;
        sizeWatch?.observe(menuRef.current);
        doc.addEventListener('mousedown', onPointerDown);
        doc.addEventListener('keydown', onKeyDown);
        win.addEventListener('resize', onViewportChange);
        win.addEventListener('scroll', onViewportChange, true);
        return () => {
            sizeWatch?.disconnect();
            doc.removeEventListener('mousedown', onPointerDown);
            doc.removeEventListener('keydown', onKeyDown);
            win.removeEventListener('resize', onViewportChange);
            win.removeEventListener('scroll', onViewportChange, true);
        };
    }, [shown, doc, win]);

    const menu = shown && createPortal(
        <div
            ref={menuRef}
            className={'tt-dropdown-portal ' + (props.menuClassName || '')}
            style={{
                position: 'fixed',
                ...menuStyle,
            }}
        >
            <DropdownMenu
                show={true}
                onClick={() => setShown(false)}
                style={{position: 'static', display: 'block', width: '100%'}}
            >
                {props.children}
            </DropdownMenu>
        </div>,
        container,
    );

    return <>
        <div className={'dropdown' + (shown ? ' show' : '')}>
            <Button
                ref={buttonRef}
                onClick={() => setShown(!shown)}
                className={'dropdown-toggle ' + (props.className || '')}
                variant={props.variant || 'primary'}
                aria-expanded={shown}
                aria-label={props.ariaLabel}
                disabled={props.disabled}
                style={props.style}
            >
                {props.title}
            </Button>
        </div>
        {menu}
    </>;
}
