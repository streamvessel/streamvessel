import { dropDataAction } from './drop-data-action';

describe('dropDataAction', () => {
    function event(modifiers: {
        ctrlKey?: boolean;
        metaKey?: boolean;
    } = {}): DragEvent {
        return { ctrlKey: !!modifiers.ctrlKey, metaKey: !!modifiers.metaKey } as DragEvent;
    }

    it('returns "move" when no modifier is held', () => {
        expect(dropDataAction(event())).toBe('move');
    });

    it('returns "copy" when Ctrl is held', () => {
        expect(dropDataAction(event({ ctrlKey: true }))).toBe('copy');
    });

    it('returns "copy" when Meta is held', () => {
        expect(dropDataAction(event({ metaKey: true }))).toBe('copy');
    });
});
