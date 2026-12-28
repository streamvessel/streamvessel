import { fakeAsync, tick } from '@angular/core/testing';
import { dropBadgeText, hideDropBadge, showDropBadge } from './drop-badge';

describe('drop badge', () => {
    const badge = () => document.querySelector<HTMLElement>('[data-testid="drop-badge"]');

    afterEach(() => hideDropBadge());

    it('names the operation, and the key that changes a move into a copy', () => {
        expect(dropBadgeText('move', false)).toBe('Move here · hold Ctrl to copy');
        expect(dropBadgeText('move', true)).toBe('Move here · hold ⌘ to copy');
        expect(dropBadgeText('copy', false)).toBe('Copy here');
        expect(dropBadgeText('upload', false)).toBe('Upload here');
    });

    it('follows the pointer, and goes once dragover stops arriving', fakeAsync(() => {
        showDropBadge('Copy here', 100, 50);

        expect(badge().style.display).toBe('block');
        expect(badge().textContent).toBe('Copy here');
        expect(badge().style.left).toBe('116px');

        tick(250);
        expect(badge().style.display).toBe('none');
    }));
});
