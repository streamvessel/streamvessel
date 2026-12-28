import { AfterViewInit, Component, ElementRef, EventEmitter, Injector, Input, Output, ViewChild, afterNextRender, inject, ChangeDetectionStrategy } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { ClipboardService } from '../../../../service/clipboard.service';
import { McpConnectKitComponent } from './mcp-connect-kit.component';

@Component({
    selector: 'app-mcp-new-token-banner',
    imports: [ButtonModule, McpConnectKitComponent, DatePipe],
    templateUrl: './mcp-new-token-banner.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    styleUrls: ['./mcp-new-token-banner.component.scss']
})
export class McpNewTokenBannerComponent implements AfterViewInit {

    @Input() token!: string;
    /** Chosen by the server when the request left it out, so otherwise a date nobody was told. */
    @Input() expiresAt: string | null = null;
    @Output() dismiss = new EventEmitter<void>();

    /** Whether the token left the page (copied, or sent with a one-click link); until then Dismiss asks first. */
    copied = false;
    confirmingDismiss = false;

    @ViewChild('copyButton', { read: ElementRef }) private copyButton?: ElementRef<HTMLElement>;
    @ViewChild('keepButton', { read: ElementRef }) private keepButton?: ElementRef<HTMLElement>;

    private readonly injector = inject(Injector);

    constructor(private clipboard: ClipboardService) {}

    /** The dialog that made the token has closed, and focus would fall back to the page's top:
     *  Copy is the one thing to do next. The page scrolls itself, so focus must not. */
    ngAfterViewInit(): void {
        this.copyButton?.nativeElement.focus({ preventScroll: true });
    }

    async copyToken(): Promise<void> {
        if (await this.clipboard.tryCopy(this.token, 'Token copied')) {
            this.markCopied();
        }
    }

    /** Also takes down a "you haven't copied" warning raised before the copy. */
    markCopied(): void {
        this.copied = true;
        this.confirmingDismiss = false;
    }

    askDismiss(): void {
        if (this.copied) {
            this.dismiss.emit();
            return;
        }
        this.confirmingDismiss = true;
        afterNextRender(() => this.keepButton?.nativeElement.focus(), { injector: this.injector });
    }

    keep(): void {
        this.confirmingDismiss = false;
        this.copyButton?.nativeElement.focus();
    }
}
