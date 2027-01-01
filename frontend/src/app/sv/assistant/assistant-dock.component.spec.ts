import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ButtonModule } from 'primeng/button';
import { ProgressSpinnerModule } from 'primeng/progressspinner';
import { ResizeEdgeDirective } from './resize-edge.directive';
import { assistantHostProviders, FakeExplorer, fakeExplorer, waitUntil } from './panel/assistant-testing';
import { ASSISTANT_DOCK_WIDTH_KEY, AssistantDockComponent } from './assistant-dock.component';
import { KeyValueStorage } from '../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../service/runtime/testing/fake-key-value-storage';
import { Location } from '@angular/common';
import { SpyLocation } from '@angular/common/testing';
import { AssistantSheet } from './assistant-sheet.service';

describe('AssistantDockComponent', () => {
    let fixture: ComponentFixture<AssistantDockComponent>;
    let explorer: FakeExplorer;

    beforeEach(() => {
        TestBed.configureTestingModule({
            declarations: [AssistantDockComponent],
            imports: [ButtonModule, ProgressSpinnerModule, ResizeEdgeDirective],
            providers: assistantHostProviders(explorer = fakeExplorer()),
        });
        fixture = TestBed.createComponent(AssistantDockComponent);
    });

    const page = () => fixture.nativeElement as HTMLElement;

    async function loaded(): Promise<void> {
        fixture.detectChanges();
        await waitUntil(() => !fixture.componentInstance.loading);
        fixture.detectChanges();
        await fixture.whenStable();
    }

    // As the app loads it, in a module of its own under the app's injector.
    it('loads the chat from its own chunk, under the app injector', async () => {
        await loaded();
        expect(page().querySelector('[data-testid="assistant-load-failed"]')).toBeNull();
        expect(page().querySelector('[data-testid="assistant-panel"] app-assistant-chat')).not.toBeNull();
        expect(page().querySelector('[data-testid="assistant-panel"] textarea')).not.toBeNull();
    });

    // The panel is OnPush and lazily created: the dock, checked with the explorer, has it read again.
    it('follows the explorer after it opens', async () => {
        await loaded();
        const context = () => page().querySelector('[data-testid="assistant-context"]').textContent;
        expect(context()).toContain('Main › photos › 2024');

        explorer.prefix = '2025/';
        explorer.selected = ['2025/b.jpg'];
        fixture.detectChanges();
        expect(context()).toContain('Main › photos › 2025');
        expect(context()).toContain('1 selected');

        explorer.bucket = null;
        fixture.detectChanges();
        expect(page().querySelector('[data-testid="assistant-blocked"]').textContent).toContain('Open a bucket');
    });

    it('destroys the panel and its module with itself', async () => {
        await loaded();
        const panel = page().querySelector('[data-testid="assistant-panel"]');
        fixture.destroy();
        expect(panel.isConnected).toBe(false);
    });

    it('asks to be closed', () => {
        let closed = 0;
        fixture.componentInstance.closeRequested.subscribe(() => closed++);
        fixture.detectChanges();
        (page().querySelector('[data-testid="assistant-close"] button') as HTMLButtonElement).click();
        expect(closed).toBe(1);
    });

    it('keeps the width its left edge was moved to, and forgets it on a double-click', async () => {
        const store = (TestBed.inject(KeyValueStorage) as FakeKeyValueStorage).store;
        // Kept from a wider window: the dock comes back within today's 70%.
        store.set(ASSISTANT_DOCK_WIDTH_KEY, 5000);
        await loaded();
        const widest = Math.round(window.innerWidth * 0.7);
        expect(page().style.flexBasis).toBe(`${widest}px`);

        const edge = page().querySelector<HTMLElement>('[data-testid="assistant-dock-edge"]');
        edge.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        await waitUntil(() => store.get(ASSISTANT_DOCK_WIDTH_KEY) !== 5000);
        expect(page().style.flexBasis).toBe(`${store.get(ASSISTANT_DOCK_WIDTH_KEY)}px`);

        edge.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await waitUntil(() => !store.has(ASSISTANT_DOCK_WIDTH_KEY));
        expect(page().style.flexBasis).toBe('');
    });

    describe('on a phone', () => {
        let sheet: AssistantSheet;

        beforeEach(() => {
            TestBed.resetTestingModule();
            TestBed.configureTestingModule({
                declarations: [AssistantDockComponent],
                imports: [ButtonModule, ProgressSpinnerModule, ResizeEdgeDirective],
                providers: [...assistantHostProviders(explorer = fakeExplorer()), AssistantSheet,
                    { provide: Location, useClass: SpyLocation }],
            });
            sheet = TestBed.inject(AssistantSheet);
            sheet.setNarrow(true);
            sheet.attach();
            sheet.open();
            fixture = TestBed.createComponent(AssistantDockComponent);
        });

        // The sheet holds the focus and reads its heading first, not the input, whose keyboard would hide the transcript.
        it('is a dialog sized to the visual viewport, which reads its heading and lets the focus go when it closes', async () => {
            await loaded();
            await waitUntil(() => document.activeElement?.hasAttribute('data-sheet-heading') ?? false);
            expect(page().getAttribute('role')).toBe('dialog');
            expect(page().getAttribute('aria-label')).toBe('Assistant');
            expect(page().style.getPropertyValue('--sv-sheet-height')).toBe(`${window.visualViewport.height}px`);
            expect(document.activeElement.textContent.trim()).toBe('Assistant');

            fixture.componentRef.setInput('open', false);
            fixture.detectChanges();
            expect(page().hasAttribute('role')).toBe(false);
            expect(page().style.getPropertyValue('--sv-sheet-height')).toBe('');
        });

        it('closes by the back arrow in its head', async () => {
            await loaded();
            page().querySelector<HTMLButtonElement>('[data-testid="assistant-sheet-close"] button').click();
            expect(sheet.mode()).toBe('closed');
            expect(sheet.activity()).toBeNull();
        });
    });
});
