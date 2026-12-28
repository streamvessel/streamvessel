import { ChangeDetectionStrategy, Component, computed, input, ViewEncapsulation } from '@angular/core';
import { ChatToolCall } from './chat/chat-rows';
import { toolDoing, toolDone, toolNotDone, toolPlaces } from './tool-words';

/** One line per tool the assistant called: what it is doing, on what, and whether it has answered. */
@Component({
    styleUrl: './tool-call-row.component.scss',
    // Unscoped like the panel's own sheet, which these rules came from.
    encapsulation: ViewEncapsulation.None,
    selector: 'app-assistant-tool-row',
    template: `
        <div class="assistant-tool-row" data-testid="assistant-tool-row" [attr.data-tool]="toolCall().name"
             [attr.data-status]="toolCall().status" [attr.data-declined]="notRun()?.kind ?? null">
            <i class="pi" [class.pi-spin]="!done() && !notRun()" [class.pi-spinner]="!done() && !notRun()"
               [class.pi-check]="done() && !notRun()" [class.pi-ban]="notRun() && notRun().kind !== 'NOTHING'"
               [class.pi-minus-circle]="notRun()?.kind === 'NOTHING'" aria-hidden="true"></i>
            <span class="assistant-tool-doing">{{ doing() }}</span>
            <span class="assistant-tool-subject" *ngIf="places().length"><app-assistant-places [parts]="places()"></app-assistant-places></span>
            <span class="assistant-tool-why" *ngIf="notRun() as notRun" data-testid="assistant-tool-why">{{ notRun.why }}</span>
        </div>`,
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class ToolCallRowComponent {
    readonly toolCall = input.required<ChatToolCall>();
    protected readonly done = computed(() => this.toolCall().status === 'complete');
    /** A write that did not run is not done, whatever its result says, and says so in the past. */
    protected readonly notRun = computed(() => this.toolCall().notRun);
    protected readonly doing = computed(() => {
        const call = this.toolCall();
        if (call.notRun) return toolNotDone(call.name);
        return call.status === 'complete' ? toolDone(call.name) : toolDoing(call.name);
    });
    protected readonly places = computed(() => toolPlaces(this.toolCall().name, this.toolCall().args));
}
