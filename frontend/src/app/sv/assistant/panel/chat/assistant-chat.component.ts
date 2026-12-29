import {
    afterNextRender, afterRenderEffect, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, NgZone, signal, viewChild,
    ViewEncapsulation,
} from '@angular/core';
import { CdkTextareaAutosize } from '@angular/cdk/text-field';
import { ClipboardService } from '../../../../service/clipboard.service';
import { ResizeEdgeDirective } from '../../resize-edge.directive';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { AssistantPanelState } from '../assistant-panel-state.service';
import { ConfirmChangeResult } from '../confirm-change/confirm-change';
import { AssistantChat } from './assistant-chat.service';
import { CONFIRM_CHANGE } from './chat-rows';
import { ChatRow } from './chat-rows';
import { AssistantPlaces } from '../places/assistant-places.service';
import { parsePlaceHref } from '../places/place';
import { PLACE_LINK, PLACE_VIEW } from '../safe-markdown';
import { NARROW_SCREEN_QUERY } from '../../../../layout/service/app.layout.service';

/** How near the end of the transcript still counts as at it, so the answer is followed. */
const AT_END_PX = 48;
/** The height the user dragged the message box to, in pixels; none means it grows with the text. */
export const ASSISTANT_INPUT_HEIGHT_KEY = 'assistant_input_height';
/** The rows the message box grows to by itself. */
const INPUT_MAX_ROWS = 8;

/**
 * The conversation and its input. The transcript follows the answer only while the user is at its
 * end; scrolled up, it stays put and offers to jump to the latest. Screen readers hear when an answer
 * ends, stops or asks for a confirmation (`AssistantChat`), never each piece of text.
 */
@Component({
    selector: 'app-assistant-chat',
    templateUrl: './assistant-chat.component.html',
    // None: the answers' markdown is drawn outside Angular's templates.
    styleUrl: './assistant-chat.component.scss',
    encapsulation: ViewEncapsulation.None,
    host: { class: 'assistant-chat', 'data-testid': 'assistant-chat' },
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class AssistantChatComponent {
    protected readonly confirmChange = CONFIRM_CHANGE;
    protected readonly draft = signal('');
    /** A phone's width, where the long placeholder is cut. */
    private readonly narrow = signal(typeof window !== 'undefined' && !!window.matchMedia?.(NARROW_SCREEN_QUERY).matches);
    protected readonly atEnd = signal(true);
    /** What Continue sends after the run limit: the message the failure asks the user to send. */
    protected readonly goOn = 'Continue.';
    /** Sending while a card waits leaves it unanswered, which the server records as NO_ANSWER: the input says so first. */
    protected readonly placeholder = computed(() => {
        if (this.chat.awaitingAnswer()) return this.narrow() ? 'Answer above, or type' : 'Choose an answer above, or type to do something else';
        return this.chat.running() ? 'Add to the answer…' : 'Ask about the files here…';
    });

    /**
     * The AI service changed under a conversation: the service it started on, and the one chosen now, by
     * the names the user gave them. Null for any other failure, or when either is not in the list.
     */
    protected readonly serviceChange = computed(() => {
        const failure = this.state.failure();
        if (failure?.code !== 'AiServiceChanged' || !failure.conversationAiServiceId) return null;
        const services = this.state.aiServices() ?? [];
        const from = services.find(service => service.id === failure.conversationAiServiceId);
        const chosen = this.state.aiServiceForRun();
        const to = services.find(service => chosen ? service.id === chosen : service.isDefault);
        return from && to && from.id !== to.id ? { from, to } : null;
    });

    private readonly transcript = viewChild.required<ElementRef<HTMLElement>>('transcript');
    private readonly input = viewChild.required<ElementRef<HTMLTextAreaElement>>('input');
    private readonly autosize = viewChild.required(CdkTextareaAutosize);
    protected readonly inputMaxRows = INPUT_MAX_ROWS;
    private readonly inputEdge = viewChild.required(ResizeEdgeDirective);
    /** One line of text, read from the box's line height: it has none of its own while the chat is hidden. */
    protected readonly minInputHeight = () => parseFloat(getComputedStyle(this.input().nativeElement).lineHeight) || 0;
    /** At most most of the chat, so the transcript keeps a few lines. */
    protected readonly maxInputHeight = () => (this.host.nativeElement.clientHeight || window.innerHeight) * 0.6;
    /** The height the user gave the box, which the chat's limits may hold it under for now. */
    private keptInputHeight: number | null = null;

    /** Back to the AI service the conversation runs on, and the message sent again there. */
    stayOn(aiServiceId: string): void {
        this.state.chosenAiServiceId.set(aiServiceId);
        this.chat.retry();
    }

    constructor(protected chat: AssistantChat, protected state: AssistantPanelState, private clipboard: ClipboardService,
                private places: AssistantPlaces, private storage: KeyValueStorage,
                private host: ElementRef<HTMLElement>, zone: NgZone, destroyRef: DestroyRef) {
        afterNextRender(() => {
            void this.storage.get<number>(ASSISTANT_INPUT_HEIGHT_KEY).then(height => {
                if (typeof height !== 'number') return;
                this.fixInputHeight();
                this.keptInputHeight = height;
                this.fitInputHeight();
            });
            // The chat gets shorter with the window, or is shown after a restore while hidden: the kept
            // height is held within its limits again, and comes back when there is room.
            const observer = zone.runOutsideAngular(() => new ResizeObserver(() => this.fitInputHeight()));
            observer.observe(this.host.nativeElement);
            destroyRef.onDestroy(() => observer.disconnect());
            const narrow = window.matchMedia?.(NARROW_SCREEN_QUERY);
            const follow = () => this.narrow.set(narrow.matches);
            narrow?.addEventListener('change', follow);
            destroyRef.onDestroy(() => narrow?.removeEventListener('change', follow));
        });
        afterRenderEffect(() => {
            this.chat.rows();
            if (this.atEnd()) this.toEnd();
        });
        // The Save that brought the chat back is gone with its form, which left the focus nowhere.
        afterRenderEffect(() => {
            if (this.state.inputFocusRequests() === 0) return;
            this.input().nativeElement.focus();
        });
        // Queued messages the run ended without come back to the input.
        effect(() => {
            const returned = this.chat.returned();
            if (returned === null) return;
            this.chat.returned.set(null);
            this.draft.update(draft => draft ? `${returned}\n\n${draft}` : returned);
        });
    }

    protected trackRow(_index: number, row: ChatRow): string {
        return `${row.kind}:${row.id}`;
    }

    protected onKeydown(event: KeyboardEvent): void {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            this.send();
        }
    }

    protected send(): void {
        const text = this.draft();
        if (!text.trim()) return;
        this.chat.send(text);
        this.draft.set('');
        this.atEnd.set(true);
        this.input().nativeElement.focus();
    }

    protected stop(): void {
        this.chat.stop();
        this.input().nativeElement.focus();
    }

    protected answer(toolCallId: string, result: ConfirmChangeResult): void {
        this.atEnd.set(true);
        this.chat.answer(toolCallId, result);
    }

    /** A place an answer links to shows in the explorer, its eye opens the file too; the link itself never navigates. */
    protected onTranscriptClick(event: MouseEvent): void {
        const target = event.target as Element | null;
        // The eye first: a click on it lands on its icon, inside the button.
        const eye = target?.closest?.(PLACE_VIEW);
        const link = eye ?? target?.closest?.(PLACE_LINK);
        if (!link) return;
        event.preventDefault();
        const place = parsePlaceHref(link.getAttribute(eye ? 'data-place-view' : 'href') ?? '');
        if (place) this.places.open(place, event.shiftKey, !!eye);
    }

    protected onScroll(): void {
        const element = this.transcript().nativeElement;
        this.atEnd.set(element.scrollHeight - element.scrollTop - element.clientHeight <= AT_END_PX);
    }

    protected jumpToLatest(): void {
        this.atEnd.set(true);
        this.toEnd();
    }

    protected copy(text: string): void {
        void this.clipboard.copy(text, 'Copied the answer');
    }

    private toEnd(): void {
        const element = this.transcript().nativeElement;
        element.scrollTop = element.scrollHeight;
    }

    /** A height the user set stays: the box no longer grows or shrinks with the text, and scrolls instead. */
    protected fixInputHeight(): void {
        this.autosize().enabled = false;
        this.input().nativeElement.style.maxHeight = 'none';
    }

    protected keepInputHeight(height: number): void {
        this.keptInputHeight = height;
        void this.storage.set(ASSISTANT_INPUT_HEIGHT_KEY, height);
    }

    /** The kept height, within today's limits; nothing while the chat is hidden and has no height to judge by. */
    private fitInputHeight(): void {
        if (this.keptInputHeight === null || !this.host.nativeElement.clientHeight) return;
        this.inputEdge().apply(this.keptInputHeight);
    }

    protected resetInputHeight(): void {
        const input = this.input().nativeElement;
        input.style.height = '';
        this.keptInputHeight = null;
        void this.storage.remove(ASSISTANT_INPUT_HEIGHT_KEY);
        this.autosize().enabled = true;
        // Sets the eight-row cap again, which a fixed height lifted.
        this.autosize().maxRows = INPUT_MAX_ROWS;
    }
}
