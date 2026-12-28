/** dragover repeats every ~50 ms while the pointer is over a target; quiet this long means it left. */
const HIDE_AFTER_MS = 200;

let badge: HTMLDivElement | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * The label beside the pointer while something is dragged over a drop target: "Move here",
 * "Copy here", "Upload here". The browser's own drag image is fixed at dragstart and cannot
 * follow Ctrl, so the operation is named here instead.
 *
 * One element for the page, created on first use and moved, never re-created, per dragover.
 */
export function showDropBadge(text: string, clientX: number, clientY: number): void {
    if (!badge) {
        badge = document.createElement('div');
        badge.setAttribute('data-testid', 'drop-badge');
        badge.setAttribute('aria-hidden', 'true');
        Object.assign(badge.style, {
            position: 'fixed', zIndex: '3000', pointerEvents: 'none', whiteSpace: 'nowrap',
            padding: '.25rem .5rem', borderRadius: '4px', fontSize: '.8rem',
            background: 'var(--p-inverse-background)', color: 'var(--p-inverse-color)',
            boxShadow: '0 2px 6px rgba(0, 0, 0, .2)',
        } as Partial<CSSStyleDeclaration>);
        document.body.appendChild(badge);
    }
    if (badge.textContent !== text) {
        badge.textContent = text;
    }
    badge.style.left = `${clientX + 16}px`;
    badge.style.top = `${clientY + 16}px`;
    badge.style.display = 'block';
    if (hideTimer !== null) {
        clearTimeout(hideTimer);
    }
    hideTimer = setTimeout(hideDropBadge, HIDE_AFTER_MS);
}

export function hideDropBadge(): void {
    if (hideTimer !== null) {
        clearTimeout(hideTimer);
        hideTimer = null;
    }
    if (badge) {
        badge.style.display = 'none';
    }
}

/** What a drop here would do, as the badge says it. */
export function dropBadgeText(kind: 'move' | 'copy' | 'upload', mac: boolean): string {
    switch (kind) {
        case 'upload': return 'Upload here';
        case 'copy': return 'Copy here';
        // The default gesture names the other one, so the modifier is discoverable.
        case 'move': return `Move here · hold ${mac ? '⌘' : 'Ctrl'} to copy`;
    }
}
