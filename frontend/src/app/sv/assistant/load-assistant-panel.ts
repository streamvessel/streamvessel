import type { AssistantPanelEntry } from './assistant-panel-entry';

/**
 * The extension and desktop builds replace this file with `load-assistant-panel.none.ts`, so
 * `@ag-ui/client` is not in them at all.
 */
export async function loadAssistantPanel(): Promise<AssistantPanelEntry> {
    const { AssistantPanelModule } = await import('./panel/assistant-panel.module');
    return { module: AssistantPanelModule, panel: AssistantPanelModule.panel };
}

