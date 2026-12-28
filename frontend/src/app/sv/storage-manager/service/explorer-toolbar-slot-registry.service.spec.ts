import { TemplateRef } from '@angular/core';
import { ExplorerToolbarSlotRegistry } from './explorer-toolbar-slot-registry.service';

describe('ExplorerToolbarSlotRegistry', () => {
    let registry: ExplorerToolbarSlotRegistry;
    const tplA = {} as TemplateRef<void>;
    const tplB = {} as TemplateRef<void>;

    // Reads through a subscription rather than a getter: `templateFor` must replay
    // to a late subscriber, and only subscribing proves it.
    function latest(paneId: string): any {
        let seen: any;
        registry.templateFor(paneId).subscribe(t => seen = t);
        return seen;
    }

    function latestCount(paneId: string): number {
        let seen = -1;
        registry.selectionCountFor(paneId).subscribe(count => seen = count);
        return seen;
    }

    beforeEach(() => { registry = new ExplorerToolbarSlotRegistry(); });

    it('keeps each pane template separate', () => {
        registry.setTemplate('a', tplA);
        registry.setTemplate('b', tplB);

        expect(latest('a')).toBe(tplA);
        expect(latest('b')).toBe(tplB);
    });

    it('replays the current template to a late subscriber', () => {
        registry.setTemplate('a', tplA);

        expect(latest('a')).toBe(tplA);
    });

    it('emits null for a pane that has published nothing', () => {
        expect(latest('nobody')).toBeNull();
    });

    it('keeps and replays a separate selection count for each pane', () => {
        registry.setSelectionCount('a', 2);
        registry.setSelectionCount('b', 1);

        expect(latestCount('a')).toBe(2);
        expect(latestCount('b')).toBe(1);
        expect(latestCount('nobody')).toBe(0);
    });

    // The shell subscribes once, by pane id. The width cap destroys a hidden pane's
    // view — which publishes null on the way out — and builds a new one when the pane
    // comes back; a fresh subject at that point would leave the shell on the old one.
    it('keeps serving one subscriber across a pane teardown and rebuild', () => {
        let seen: any = 'never emitted';
        registry.templateFor('a').subscribe(t => seen = t);

        registry.setTemplate('a', tplA);
        expect(seen).toBe(tplA);

        registry.setTemplate('a', null);
        expect(seen).toBeNull();

        registry.setTemplate('a', tplB);
        expect(seen).toBe(tplB);
    });

    describe('action targets', () => {
        const target = () => ({ rows: () => [], ticked: () => [], refusal: () => null, run: () => {}, destination: () => null });

        it('keeps one target per pane', () => {
            const a = target();
            const b = target();
            registry.setActionTarget('a', a);
            registry.setActionTarget('b', b);

            expect(registry.actionTargetFor('a')).toBe(a);
            expect(registry.actionTargetFor('b')).toBe(b);
            expect(registry.actionTargetFor('nobody')).toBeNull();
        });

        it('clears a target only while it is still the pane\'s',() => {
            const old = target();
            const fresh = target();
            registry.setActionTarget('a', old);
            registry.setActionTarget('a', fresh);

            registry.clearActionTarget('a', old);
            expect(registry.actionTargetFor('a')).toBe(fresh);

            registry.clearActionTarget('a', fresh);
            expect(registry.actionTargetFor('a')).toBeNull();
        });
    });
});
