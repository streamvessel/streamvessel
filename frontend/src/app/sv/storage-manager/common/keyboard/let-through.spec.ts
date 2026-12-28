import { focusBlocksCommands } from './let-through';

describe('focusBlocksCommands', () => {
    const added: HTMLElement[] = [];

    function add<T extends HTMLElement>(html: string): T {
        const holder = document.createElement('div');
        holder.innerHTML = html;
        document.body.appendChild(holder);
        added.push(holder);
        return holder.firstElementChild as T;
    }

    afterEach(() => added.splice(0).forEach(element => element.remove()));

    it('blocks while a text field has focus', () => {
        add<HTMLInputElement>('<input type="text">').focus();

        expect(focusBlocksCommands(document)).toBe(true);
    });

    it('blocks while a modal dialog is open', () => {
        add('<div class="p-dialog-mask p-overlay-mask"></div>');

        expect(focusBlocksCommands(document)).toBe(true);
    });

    // An opening menu takes the focus only once its animation ends, so the list behind it can
    // still hold the focus: Esc then belongs to the menu, not to the ticks.
    it('blocks while a popup menu or popover is open, wherever the focus is', () => {
        const list = add<HTMLElement>('<table data-keyboard-list tabindex="0"></table>');
        list.focus();
        for (const popup of ['p-tieredmenu p-tieredmenu-overlay', 'p-menu p-menu-overlay', 'p-popover']) {
            const element = add(`<div class="${popup}"></div>`);
            expect(focusBlocksCommands(document), popup).toBe(true);
            element.parentElement!.remove();
        }
        add('<div class="p-menu"></div>');
        expect(focusBlocksCommands(document), 'an inline menu').toBe(false);
    });

    it('does not block on a focused list', () => {
        add<HTMLElement>('<table data-keyboard-list tabindex="0"></table>').focus();

        expect(focusBlocksCommands(document)).toBe(false);
    });
});
