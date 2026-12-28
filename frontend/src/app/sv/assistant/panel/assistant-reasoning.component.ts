import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** What the model thought before it answered, folded away and drawn by the same safe renderer. */
@Component({
    selector: 'app-assistant-reasoning',
    template: `
        <details class="assistant-reasoning" data-testid="assistant-reasoning">
            <summary>{{ isRunning() ? 'Thinking…' : 'Thoughts' }}</summary>
            <app-assistant-markdown [content]="text()" [isStreaming]="isRunning()"></app-assistant-markdown>
        </details>`,
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class AssistantReasoningComponent {
    readonly text = input('');
    readonly isRunning = input(false);
}
