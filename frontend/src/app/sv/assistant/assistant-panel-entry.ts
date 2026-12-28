import type { Type } from '@angular/core';

/** What the dock asks of the panel it mounts. */
export interface AssistantPanelView {
    /**
     * The panel is a lazily created OnPush view that nothing marks dirty when the explorer changes,
     * so the dock calls this on each of its own checks.
     */
    sampleExplorer(treeTable: boolean): void;
}

/** The panel's module and its component, as the dock mounts them (`loadAssistantPanel`). */
export interface AssistantPanelEntry {
    module: Type<unknown>;
    panel: Type<AssistantPanelView>;
}
