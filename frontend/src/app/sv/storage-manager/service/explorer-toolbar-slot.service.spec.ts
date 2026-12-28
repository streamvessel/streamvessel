import { TemplateRef } from '@angular/core';
import { ExplorerToolbarSlotRegistry } from './explorer-toolbar-slot-registry.service';
import { ExplorerToolbarSlotService } from './explorer-toolbar-slot.service';

describe('ExplorerToolbarSlotService', () => {
    let registry: ExplorerToolbarSlotRegistry;
    let svc: ExplorerToolbarSlotService;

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

    beforeEach(() => {
        registry = new ExplorerToolbarSlotRegistry();
        svc = new ExplorerToolbarSlotService(registry, 'pane-1');
    });

    it('publishes under its own pane id', () => {
        const template = {} as TemplateRef<void>;

        svc.setTemplate(template);

        expect(latest('pane-1')).toBe(template);
        expect(latest('pane-2')).toBeNull();
    });

    it('clears back to null when the publishing view tears down', () => {
        svc.setTemplate({} as TemplateRef<void>);

        svc.setTemplate(null);

        expect(latest('pane-1')).toBeNull();
    });

    it('publishes selection status under its own pane id', () => {
        svc.setSelectionCount(3);

        expect(latestCount('pane-1')).toBe(3);
        expect(latestCount('pane-2')).toBe(0);
    });
});
