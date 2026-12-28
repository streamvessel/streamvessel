import { TestBed } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { ChatToolCall } from './chat/chat-rows';
import { AssistantPlaces } from './places/assistant-places.service';
import { PlaceLinksComponent } from './places/place-links.component';
import { ToolCallRowComponent } from './tool-call-row.component';

describe('ToolCallRowComponent', () => {
    const move = { connectionId: 'c-1', sourceBucket: 'media', sourcePrefix: 'reports/2024/', destinationBucket: 'media',
        destinationPrefix: 'archive/reports/2024/' };

    function row(call: Partial<ChatToolCall>): HTMLElement {
        TestBed.configureTestingModule({
            declarations: [ToolCallRowComponent, PlaceLinksComponent],
            imports: [CommonModule],
            providers: [{ provide: AssistantPlaces, useValue: { open: () => undefined } }],
        });
        const fixture = TestBed.createComponent(ToolCallRowComponent);
        fixture.componentRef.setInput('toolCall', { id: 'w-1', name: 'move_prefix', status: 'complete', args: move, ...call });
        fixture.detectChanges();
        return fixture.nativeElement as HTMLElement;
    }
    const text = (host: HTMLElement, selector: string) => host.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;

    it('says what it is doing, then what it did, on the whole paths', () => {
        const going = row({ status: 'executing' });
        expect(text(going, '.assistant-tool-doing')).toBe('Moving the folder');
        expect(going.querySelector('.pi-spinner')).not.toBeNull();
        TestBed.resetTestingModule();

        const done = row({});
        expect(text(done, '.assistant-tool-doing')).toBe('Moved the folder');
        expect(done.querySelector('.pi-check')).not.toBeNull();
        expect(text(done, '.assistant-tool-subject')).toMatch(/^reports\/2024\/ to archive\/reports\/2024\//);
    });

    it.each([
        ['DENY', 'You declined.', '.pi-ban'],
        ['NO_ANSWER', 'You sent another message instead.', '.pi-ban'],
        ['REFUSED', 'Access denied.', '.pi-ban'],
        ['NOTHING', 'Nothing under reports/2024/ in media.', '.pi-minus-circle'],
    ] as const)('reads a write not run (%s) as not done, and says why', (kind, why, icon) => {
        const host = row({ notRun: { kind, why } });
        const line = host.querySelector('[data-testid="assistant-tool-row"]');
        expect(line.getAttribute('data-declined')).toBe(kind);
        expect(text(host, '.assistant-tool-doing')).toBe('Not moved');
        expect(text(host, '[data-testid="assistant-tool-why"]')).toBe(why);
        expect(host.querySelector(icon)).not.toBeNull();
        expect(host.querySelector('.pi-check')).toBeNull();
    });
});
