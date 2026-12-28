import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ClipboardService } from '../../../../service/clipboard.service';
import { LogAgentSecretBannerComponent } from './log-agent-secret-banner.component';
import { spyObj } from '../../../../../testing/spy-obj';

describe('LogAgentSecretBannerComponent', () => {

    let fixture: ComponentFixture<LogAgentSecretBannerComponent>;
    let clipboard: MockedObject<ClipboardService>;

    function el(testId: string): HTMLElement | null {
        return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
    }

    beforeEach(async () => {
        clipboard = spyObj<ClipboardService>('ClipboardService', ['copy']);
        clipboard.copy.mockResolvedValue();

        await TestBed.configureTestingModule({
            imports: [LogAgentSecretBannerComponent, NoopAnimationsModule],
            providers: [{ provide: ClipboardService, useValue: clipboard }]
        }).compileComponents();

        fixture = TestBed.createComponent(LogAgentSecretBannerComponent);
        fixture.componentRef.setInput('agentName', 'web');
        fixture.componentRef.setInput('clientId', 'sva_client');
        fixture.componentRef.setInput('secret', 'svas_secret');
        fixture.detectChanges();
    });

    it('shows the client id and the secret, and warns it is shown once', () => {
        expect(el('log-agent-revealed-client-id')?.textContent).toContain('sva_client');
        expect(el('log-agent-revealed-secret')?.textContent).toContain('svas_secret');
        expect(el('log-agent-reveal-warning')?.textContent.toLowerCase()).toContain('never shown again');
    });

    // Inserted inline rather than as a dialog, so nothing else announces it.
    it('announces itself to assistive tech', () => {
        expect(el('log-agent-secret-banner')?.getAttribute('role')).toBe('status');
    });

    // The general instruction comes first: Compose and App Platform are two hosts among many.
    it('opens on the environment variables the agent reads, without the secret in them', () => {
        const vars = el('log-agent-env-vars')?.textContent ?? '';
        expect(vars).toMatch(/SV_CLIENT_SECRET_FILE\s*recommended/);
        expect(vars).toMatch(/SV_CLIENT_SECRET\s*alternative/);
        const env = el('log-agent-snippet-env')?.textContent ?? '';
        expect(env).toContain('SV_CLIENT_ID=sva_client');
        expect(env).not.toContain('svas_secret');
        // A file first; the variable only where no file can be mounted, with its config change.
        expect(el('log-agent-env-secret-note')?.textContent).toContain('SV_CLIENT_SECRET');
        expect(el('log-agent-snippet-secret-env')?.textContent).toContain('client_secret: ${env:SV_CLIENT_SECRET}');
    });

    it('gives Compose the secret as a file, written by a separate command', () => {
        expect(el('log-agent-snippet-secret-file')?.textContent).toContain('svas_secret');
        const compose = el('log-agent-snippet-compose')?.textContent ?? '';
        expect(compose).toContain('SV_CLIENT_SECRET_FILE');
        expect(compose).toContain('sva_client');
        expect(compose).not.toContain('svas_secret');
    });

    // The Worker is the App Platform path: deployed from collector, with no agent secret in the spec.
    it('sends App Platform to the Worker, and keeps the secret out of the app spec', () => {
        expect(el('log-agent-worker-deploy')?.getAttribute('href')).toContain('streamvessel/collector/tree/main/cloudflare-worker');
        expect(el('log-agent-worker-deploy')?.getAttribute('rel')).toContain('noopener');
        expect(el('log-agent-snippet-app-spec')?.textContent).not.toContain('svas_secret');
        expect(el('log-agent-snippet-worker')?.textContent).not.toContain('svas_secret');
        // The page is not on the server the Worker defaults to, so the Worker needs this one's address.
        expect(el('log-agent-worker-server')?.textContent).toContain(window.location.origin);
    });

    it('copies the secret through the clipboard service', () => {
        el('log-agent-copy-secret')!.click();
        expect(clipboard.copy).toHaveBeenCalledWith('svas_secret', 'Secret copied');
    });

    it('says the old secret still works on a rotation', () => {
        expect(el('log-agent-rotation-note')).toBeNull();
        fixture.componentRef.setInput('rotation', true);
        fixture.detectChanges();
        expect(el('log-agent-rotation-note')).not.toBeNull();
    });

    it('emits dismiss', () => {
        let dismissed = 0;
        fixture.componentInstance.dismiss.subscribe(() => dismissed++);
        el('log-agent-dismiss-secret')!.click();
        expect(dismissed).toBe(1);
    });
});
