import type { AssistantPanelEntry } from './assistant-panel-entry';

/** The extension's and desktop's `loadAssistantPanel`: the assistant is web only, so its chunk is left out. */
export function loadAssistantPanel(): Promise<AssistantPanelEntry> {
    return Promise.reject(new Error('The assistant is part of the web app only.'));
}
