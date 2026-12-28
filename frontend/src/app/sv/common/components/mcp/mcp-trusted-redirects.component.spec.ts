import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import { ConfirmationService, MessageService } from 'primeng/api';
import { McpTrustedRedirectsComponent } from './mcp-trusted-redirects.component';
import { McpTrustedRedirectService } from '../../service/mcp/mcp-trusted-redirect.service';
import { McpTrustedRedirectUri } from '../../service/dto/McpTrustedRedirectUri';
import { spyObj } from '../../../../../testing/spy-obj';

const ENTRY: McpTrustedRedirectUri = {
    id: 'r1', uri: 'https://my-agent.example/oauth/callback', host: 'my-agent.example', createdAt: '2026-11-03T00:00:00Z'
};

describe('McpTrustedRedirectsComponent', () => {

    let fixture: ComponentFixture<McpTrustedRedirectsComponent>;
    let component: McpTrustedRedirectsComponent;
    let service: MockedObject<McpTrustedRedirectService>;
    let confirmation: ConfirmationService;

    const el = (testId: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);

    const open = async (uris: McpTrustedRedirectUri[] = [ENTRY]) => {
        service = spyObj<McpTrustedRedirectService>('McpTrustedRedirectService', ['list', 'add', 'remove']);
        service.list.mockReturnValue(of(uris));
        await TestBed.configureTestingModule({
            imports: [McpTrustedRedirectsComponent, NoopAnimationsModule],
            providers: [
                { provide: McpTrustedRedirectService, useValue: service },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) }
            ]
        }).compileComponents();
        fixture = TestBed.createComponent(McpTrustedRedirectsComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
        confirmation = fixture.debugElement.injector.get(ConfirmationService);
    };

    it('lists each address by its host', async () => {
        await open();

        expect(el('mcp-trusted-host')?.textContent).toContain('my-agent.example');
    });

    it('asks before adding, naming the host, and adds only on Trust', async () => {
        await open([]);
        service.add.mockReturnValue(of(ENTRY));
        const confirm = vi.spyOn(confirmation, 'confirm').mockImplementation(() => undefined);

        component.draft = 'https://my-agent.example/oauth/callback';
        component.add();

        expect(service.add).not.toHaveBeenCalled();
        const asked = vi.mocked(confirm).mock.lastCall[0];
        expect(asked.header).toContain('my-agent.example');
        asked.accept!();
        expect(service.add).toHaveBeenCalledTimes(1);
        expect(service.add).toHaveBeenCalledWith('https://my-agent.example/oauth/callback');
        expect(component.draft).toBe('');
    });

    it('refuses an address that is not https without asking', async () => {
        await open([]);
        const confirm = vi.spyOn(confirmation, 'confirm').mockImplementation(() => undefined);

        component.draft = 'http://my-agent.example/cb';
        component.add();
        fixture.detectChanges();

        expect(confirm).not.toHaveBeenCalled();
        expect(el('mcp-trusted-error')).not.toBeNull();
    });

    it('says why the server refused an address', async () => {
        await open([]);
        service.add.mockReturnValue(throwError(() => ({ status: 409 })));
        vi.spyOn(confirmation, 'confirm').mockImplementation(c => { c.accept!(); return confirmation; });

        component.draft = 'https://my-agent.example/cb';
        component.add();
        fixture.detectChanges();

        expect(el('mcp-trusted-error')?.textContent).toContain('Remove one first');
    });

    it('removes only after asking, and reloads', async () => {
        await open();
        service.remove.mockReturnValue(of(undefined));
        vi.spyOn(confirmation, 'confirm').mockImplementation(c => { c.accept!(); return confirmation; });

        component.confirmRemove(ENTRY);

        expect(service.remove).toHaveBeenCalledTimes(1);

        expect(service.remove).toHaveBeenCalledWith('r1');
        expect(service.list).toHaveBeenCalledTimes(2);
    });

    it('offers no field once the list is full', async () => {
        await open(Array.from({ length: McpTrustedRedirectService.MAX_PER_USER }, (_, i) => ({ ...ENTRY, id: 'r' + i, uri: `https://a${i}.example/cb`, host: `a${i}.example` })));

        expect(el('mcp-trusted-add')).toBeNull();
        expect(el('mcp-trusted-full')).not.toBeNull();
    });
});
