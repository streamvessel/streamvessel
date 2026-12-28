import { Injectable, TemplateRef } from '@angular/core';
import { ExplorerToolbarSlotRegistry } from './explorer-toolbar-slot-registry.service';
import type { ActionTarget } from '../common/keyboard/action-target';

// Pane-scoped forwarder: the views call setTemplate() knowing nothing about panes,
// and this supplies the id that keys the registry.
@Injectable()
export class ExplorerToolbarSlotService {

    constructor(private registry: ExplorerToolbarSlotRegistry, private paneId: string) {
    }

    setTemplate(template: TemplateRef<void> | null): void {
        this.registry.setTemplate(this.paneId, template);
    }

    setSelectionCount(count: number): void {
        this.registry.setSelectionCount(this.paneId, count);
    }

    setActionTarget(target: ActionTarget): void {
        this.registry.setActionTarget(this.paneId, target);
    }

    clearActionTarget(target: ActionTarget): void {
        this.registry.clearActionTarget(this.paneId, target);
    }
}
