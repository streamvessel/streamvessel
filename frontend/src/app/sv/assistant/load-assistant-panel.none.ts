import type { AssistantPanelEntry } from './assistant-panel-entry';

/** The extension's `loadAssistantPanel`: the assistant is not offered there, so its chunk is left out. */
export function loadAssistantPanel(): Promise<AssistantPanelEntry> {
    return Promise.reject(new Error('The assistant is not part of the extension.'));
}
