/** Focuses a field that is only rendered after this change-detection pass, such as one in a section just opened. */
export function focusWhenRendered(host: HTMLElement, selector: string): void {
    setTimeout(() => {
        const input = host.querySelector<HTMLInputElement>(selector);
        input?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        input?.focus({ preventScroll: true });
    });
}
