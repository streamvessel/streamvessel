import { Injectable } from '@angular/core';
import { MessageService } from 'primeng/api';

@Injectable({ providedIn: 'root' })
export class ClipboardService {

    constructor(private messageService: MessageService) {}

    async copy(value: string, summary = 'Copied'): Promise<void> {
        await this.tryCopy(value, summary);
    }

    /** Like `copy`, with an optional detail line. Resolves false if the browser refused. */
    async tryCopy(value: string, summary = 'Copied', detail?: string): Promise<boolean> {
        try {
            await navigator.clipboard.writeText(value);
            this.messageService.add({ severity: 'success', summary, ...(detail ? { detail } : {}), life: 2000 });
            return true;
        } catch {
            this.messageService.add({
                severity: 'error',
                summary: 'Could not copy',
                detail: 'Your browser blocked the clipboard. Try copying manually.',
                life: 5000
            });
            return false;
        }
    }
}
