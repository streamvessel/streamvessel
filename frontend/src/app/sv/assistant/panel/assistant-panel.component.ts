import {
    afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, Injector, Optional,
    ViewEncapsulation,
} from '@angular/core';
import { AssistantSheet } from '../assistant-sheet.service';
import type { AssistantPanelView } from '../assistant-panel-entry';
import { AssistantContextService, AssistantPlace } from './assistant-context.service';
import { AssistantPanelState } from './assistant-panel-state.service';
import { AssistantChat } from './chat/assistant-chat.service';
import { FIRST_RUN } from './assistant-errors';

export function blockedReason(place: AssistantPlace, needsAiService: boolean): string | null {
    if (needsAiService) return FIRST_RUN;
    if (place.state === 'no-bucket') return 'Open a bucket or container on one of your S3 or Azure connections, then ask about its files.';
    if (place.state === 'unsupported') {
        return `The assistant works on S3 and Azure connections on your account${place.connectionName ? `, and ${place.connectionName} is not one` : ''}.`;
    }
    return null;
}

export function placeLine(place: AssistantPlace): string {
    if (place.state !== 'ready') return place.state === 'unsupported' ? place.connectionName : 'No bucket open';
    const folder = place.view.prefix.replace(/\/$/, '');
    return [place.connectionName, place.view.bucket, folder].filter(Boolean).join(' › ');
}

@Component({
    selector: 'app-assistant-panel',
    templateUrl: './assistant-panel.component.html',
    styleUrl: './assistant-panel.component.scss',
    host: { class: 'assistant-panel', 'data-testid': 'assistant-panel' },
    encapsulation: ViewEncapsulation.None,
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class AssistantPanelComponent implements AssistantPanelView {
    protected readonly place = this.context.place;
    protected readonly line = computed(() => placeLine(this.place()));
    protected readonly selected = computed(() => {
        const place = this.place();
        return place.state === 'ready' ? place.selectionCount : 0;
    });
    protected readonly blocked = computed(() => blockedReason(this.place(), this.state.needsAiService()));
    protected readonly chooseService = computed(() => (this.state.aiServices()?.length ?? 0) > 1);
    protected readonly serviceOptions = computed(() => [
        { label: 'Default AI service', value: null as string | null },
        ...(this.state.aiServices() ?? []).map(service => ({ label: service.name, value: service.id as string | null })),
    ]);

    constructor(
        protected state: AssistantPanelState,
        private context: AssistantContextService,
        private chat: AssistantChat,
        private host: ElementRef<HTMLElement>,
        private injector: Injector,
        // The explorer shell's; absent where the panel is made alone.
        @Optional() protected sheet: AssistantSheet | null,
        destroyRef: DestroyRef,
    ) {
        context.refresh();
        state.loadAiServices();
        // The button that opens a hidden chat says what it is doing.
        effect(() => sheet?.activity.set(chat.awaitingAnswer() ? 'waiting' : chat.running() ? 'answering' : null));
        destroyRef.onDestroy(() => sheet?.activity.set(null));
    }

    sampleExplorer(treeTable: boolean): void {
        this.context.treeTable = treeTable;
        this.context.refresh();
    }

    newConversation(): void {
        this.chat.newConversation();
    }

    toggleSettings(): void {
        this.state.view.update(view => view === 'settings' ? 'chat' : 'settings');
        // On a phone the header changes under the finger: into settings the heading is read, back out the cog has the focus.
        if (!this.sheet?.narrow()) return;
        const settings = this.state.view() === 'settings';
        afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(settings
            ? '[data-sheet-heading]' : '[data-testid="assistant-settings-toggle"] button')?.focus(), { injector: this.injector });
    }

    closeSheet(): void {
        this.sheet?.close();
    }

    openSettings(): void {
        this.state.view.set('settings');
    }

    chooseAiService(id: string | null): void {
        this.state.chosenAiServiceId.set(id);
    }
}
