import { KEYBOARD_LIST, OPEN_MODAL, OPEN_POPUP, POPUPS } from './selectors';

const TEXT_INPUTS = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number',
    'date', 'datetime-local', 'month', 'time', 'week']);
const LISTS = `${KEYBOARD_LIST}, app-folder-tree`;
/** A control whose popup is open, such as a dropdown; tree nodes also carry aria-expanded. */
const OPEN_POPUP_OWNER = '[aria-expanded="true"]:is([role="combobox"], [aria-haspopup]:not([aria-haspopup="false"]))';

/** A control that keeps the keys a person types: a text field, a select, an editable region. */
export function takesText(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) {
        return false;
    }
    return target.isContentEditable
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || (target instanceof HTMLInputElement && TEXT_INPUTS.has(target.type));
}

export function focusBlocksCommands(doc: Document): boolean {
    return blocksAt(doc.activeElement, doc);
}

function blocksAt(target: EventTarget | null, doc: Document): boolean {
    const element = target instanceof Element ? target : null;
    return takesText(target)
        || !!element?.closest(POPUPS)
        || !!element?.closest(OPEN_POPUP_OWNER)
        || overlayOpen(doc);
}

const OPEN_OVERLAY = `${OPEN_MODAL}, ${OPEN_POPUP}`;

/**
 * Whether a modal dialog, a popup menu or a popover is open. PrimeNG 21 moves the focus into one
 * only once its enter animation ends, so a key pressed as it opens still lands on what was
 * focused behind it: that key is the overlay's, never the list's.
 */
export function overlayOpen(doc: Document): boolean {
    return !!doc.querySelector(OPEN_OVERLAY);
}

export function letThrough(event: KeyboardEvent, doc: Document): boolean {
    return event.defaultPrevented
        || event.isComposing || event.keyCode === 229
        || blocksAt(event.target, doc);
}

/** Text the user selected on purpose. */
export function selectsText(doc: Document): boolean {
    const selection = doc.getSelection();
    if (!selection || selection.isCollapsed || !selection.toString().trim()) {
        return false;
    }
    const anchor = selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode?.parentElement;
    return !anchor?.closest(LISTS);
}
