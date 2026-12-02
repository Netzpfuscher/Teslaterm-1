import React, {createContext, useEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";

/*
 * Pop-out windows (docs 01/02/06: undocked sidebars, scope and console in their own window). The content stays part
 * of the main window's React tree and is rendered into a child window with a portal, so it keeps all state and IPC
 * listeners. Electron opens these windows in the same renderer process (main/main_electron.ts allows blank windows).
 */

/** Where tooltips/popovers render: the pop-out window's body instead of the main window's */
export const OverlayContainerContext = createContext<HTMLElement | undefined>(undefined);

// Open pop-outs, closed when the main window reloads or closes (they would be orphaned otherwise)
const openWindows = new Set<Window>();
window.addEventListener('beforeunload', () => openWindows.forEach((w) => w.close()));

function copyDocumentSetup(target: Window, title: string) {
    const doc = target.document;
    doc.title = title;
    for (const node of document.head.querySelectorAll('link[rel="stylesheet"], style')) {
        if (node instanceof HTMLLinkElement) {
            const link = doc.createElement('link');
            link.rel = 'stylesheet';
            // Absolute URL: the child window's own location is about:blank
            link.href = node.href;
            doc.head.appendChild(link);
        } else {
            doc.head.appendChild(node.cloneNode(true));
        }
    }
    const meta = doc.createElement('meta');
    meta.setAttribute('charset', 'utf-8');
    doc.head.prepend(meta);
}

/** Copies dark/light mode (and any other attribute on <html>) to the pop-out, now and whenever it changes */
function syncRootAttributes(target: Window) {
    const copy = () => {
        for (const attribute of Array.from(document.documentElement.attributes)) {
            target.document.documentElement.setAttribute(attribute.name, attribute.value);
        }
    };
    copy();
    const observer = new MutationObserver(copy);
    observer.observe(document.documentElement, {attributes: true});
    return () => observer.disconnect();
}

export interface PopOutWindowProps {
    title: string;
    width: number;
    height: number;
    // The user closed the window (or it couldn't be opened): show the content in the main window again
    onClose: () => any;
    children: React.ReactNode;
}

export function PopOutWindow(props: PopOutWindowProps) {
    const [container, setContainer] = useState<HTMLElement>();
    const onClose = useRef(props.onClose);
    onClose.current = props.onClose;
    useEffect(() => {
        const left = window.screenX + Math.max(0, (window.outerWidth - props.width) / 2);
        const top = window.screenY + 60;
        const child = window.open('', '', `width=${props.width},height=${props.height},left=${left},top=${top}`);
        if (!child) {
            onClose.current();
            return;
        }
        openWindows.add(child);
        copyDocumentSetup(child, props.title);
        const stopSync = syncRootAttributes(child);
        child.document.body.className = 'tt-popout-body';
        const root = child.document.createElement('div');
        root.className = 'tt-popout-root';
        child.document.body.appendChild(root);
        setContainer(root);
        let closedByUs = false;
        const closed = () => {
            if (!closedByUs) {
                onClose.current();
            }
        };
        child.addEventListener('pagehide', closed);
        return () => {
            closedByUs = true;
            stopSync();
            openWindows.delete(child);
            child.removeEventListener('pagehide', closed);
            child.close();
        };
    }, []);
    if (!container) {
        return null;
    }
    return createPortal(
        <OverlayContainerContext.Provider value={container.ownerDocument.body}>
            {props.children}
        </OverlayContainerContext.Provider>,
        container,
    );
}

/** Placeholder in the main window while the content is in its own window */
export function PoppedOutNote(props: {what: string, bringBack: () => any}) {
    return <div className={'tt-popped-out'}>
        <span>{props.what} is shown in its own window.</span>
        <button type={'button'} className={'btn btn-outline-secondary btn-sm'} onClick={props.bringBack}>
            Bring it back here
        </button>
    </div>;
}
