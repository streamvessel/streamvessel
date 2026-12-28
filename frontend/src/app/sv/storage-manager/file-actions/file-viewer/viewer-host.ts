import { BrowserReadBlocked } from '../../common/cors-remedy/browser-read-blocked';

/**
 * What a viewer hosted in `FileViewerShellComponent` may tell the shell, which provides it to
 * every viewer it creates.
 *
 * The shell owns the one spinner, so a viewer that reads its own bytes (the text editor) reports
 * here rather than drawing a spinner of its own over the content. It raises it as it is created:
 * the shell lowers it just before.
 */
export abstract class ViewerHost {
    /** Covers the content with the shell's spinner, or lifts it. */
    abstract setLoading(loading: boolean): void;
    /** Replaces the content with the error state, which offers Download. */
    abstract fail(reason: string, failure?: ViewerFailure): void;
    /** What the viewer learned of the file once it loaded (an image's pixel size), for the header. */
    abstract describe(details: string): void;
    /** Replaces the viewer with the file's text, read-only for `readOnlyReason` (an SVG's source). */
    abstract openAsText(readOnlyReason: string): void;
    /**
     * Reading mode on a phone: the window's header steps aside and the next/previous arrows go
     * unseen (keeping their room, so the content's width does not change), until the viewer says
     * so. The window then shows a Close of its own, which the viewer cannot take away. A new file
     * always starts with the header shown.
     */
    abstract setImmersive(immersive: boolean): void;
    /** Shows another file of the same storage (a Markdown link target), with Back to this one. */
    abstract openLinked(id: string): void;
}

/** What a viewer knows about its failure that the window's error state shows. */
export interface ViewerFailure {
    /** Replaces the generic heading, as a player's "can't play this file" does. */
    title?: string;
    /** Another player (a tab, the system's) may show what this one cannot. */
    offersTab?: boolean;
    /** The browser refused the viewer's own fetch of the link; the window offers the remedy. */
    browserRead?: boolean;
    /** A refused read the viewer already has typed, as a connector read throws it. */
    blocked?: BrowserReadBlocked;
}

/**
 * Implemented by a viewer that can hold work the user would lose: the shell asks before it
 * closes or moves to another file, and stays where it is on `false`.
 */
export interface LeaveGuard {
    canLeave(): Promise<boolean>;
}

export function isLeaveGuard(content: unknown): content is LeaveGuard {
    return typeof (content as LeaveGuard)?.canLeave === 'function';
}

/**
 * Implemented by a viewer that saves (the text editor). The window passes Ctrl/Cmd+S through its
 * one keydown listener and gate, so the viewer adds no listener of its own. Called inside the zone;
 * returns whether it handled the key. A key Monaco already handled never arrives here.
 */
export interface ViewerSave {
    onSaveKey(): boolean;
}

export function isViewerSave(content: unknown): content is ViewerSave {
    return typeof (content as ViewerSave)?.onSaveKey === 'function';
}

/** Ctrl/Cmd+S without Shift or Alt. */
export function isSaveChord(event: KeyboardEvent): boolean {
    return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's';
}

/**
 * Implemented by a viewer with state worth restoring (a rendered file's scroll position). The
 * window saves it when a link is followed and hands it back on Back.
 */
export interface ViewState {
    viewState(): unknown;
    restoreViewState(state: unknown): void;
}

export function isViewState(content: unknown): content is ViewState {
    return typeof (content as ViewState)?.viewState === 'function'
        && typeof (content as ViewState)?.restoreViewState === 'function';
}

/**
 * Implemented by a viewer with keys of its own (the image viewer's + and −). The window has the
 * one keydown listener: it keeps Esc and ←/→, and passes this any other key once its own gate
 * has let it through — the window is topmost, no field has the keys, no modifier is held — so a
 * viewer neither listens on the document nor repeats that gate. Called outside the Angular zone;
 * returns whether it used the key, which the window then marks as handled.
 */
export interface ViewerKeys {
    onViewerKey(event: KeyboardEvent): boolean;
}

export function isViewerKeys(content: unknown): content is ViewerKeys {
    return typeof (content as ViewerKeys)?.onViewerKey === 'function';
}
