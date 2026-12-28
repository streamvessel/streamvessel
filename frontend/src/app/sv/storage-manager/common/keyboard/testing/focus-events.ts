function moved(from: Element | null, to: Element | null): void {
    if (from === to) {
        return;
    }
    const into = to === document.body ? null : to;
    from?.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: into }));
    into?.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: from }));
}

/** Call in beforeEach; while the page lacks focus, focus()/blur() dispatch focusin/focusout. Returns document.hasFocus(). */
export function sendFocusEventsWhileUnfocused(): boolean {
    if (document.hasFocus()) {
        return true;
    }
    const { focus, blur } = HTMLElement.prototype;
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
        const from = document.activeElement;
        focus.call(this, options);
        moved(from, document.activeElement);
    });
    vi.spyOn(HTMLElement.prototype, 'blur').mockImplementation(function (this: HTMLElement) {
        const from = document.activeElement;
        blur.call(this);
        moved(from, document.activeElement);
    });
    return false;
}
