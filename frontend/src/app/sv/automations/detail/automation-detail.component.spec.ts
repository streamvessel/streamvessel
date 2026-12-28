import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { MessageService } from 'primeng/api';
import { DialogService } from 'primeng/dynamicdialog';
import { AutomationApiService } from '../automation-api.service';
import { AutomationDialogService } from '../automation-dialog.service';
import { Automation } from '../automation';
import { automation } from '../testing/automation-fixtures';
import { AutomationDetailComponent } from './automation-detail.component';
import { spyObj } from '../../../../testing/spy-obj';

describe('AutomationDetailComponent', () => {
    let fixture: ComponentFixture<AutomationDetailComponent>;
    let api: MockedObject<AutomationApiService>;
    let dialogs: MockedObject<AutomationDialogService>;
    let toasts: MockedObject<MessageService>;

    async function build(a: Automation): Promise<void> {
        api = spyObj<AutomationApiService>('AutomationApiService', ['get', 'deliveries', 'activity', 'test', 'pause', 'resume']);
        api.get.mockReturnValue(of(a));
        api.deliveries.mockReturnValue(of({ items: [
                { id: 'd1', eventId: 'e', key: 'raw/IMG_2291.jpg', size: 4_200_000, test: false, status: 'pending', attempt: 3,
                    maxAttempts: 6, statusCode: 502, durationMs: 1200, reason: null, createdAt: '2026-11-08T10:41:00Z',
                    lastAttemptAt: '2026-11-08T10:41:00Z', nextAttemptAt: '2099-01-01T00:00:00Z' },
            ] }));
        api.activity.mockReturnValue(of({ items: [{ action: 'created', actor: { type: 'web', name: null, tokenId: null },
                    at: '2026-10-02T16:38:00Z' }] }));
        api.pause.mockReturnValue(of({ ...a, status: 'paused' }));
        dialogs = spyObj<AutomationDialogService>('AutomationDialogService', ['openEdit', 'reportError', 'showSecret', 'delete', 'approve']);
        toasts = spyObj<MessageService>('MessageService', ['add']);
        await TestBed.configureTestingModule({
            imports: [AutomationDetailComponent, NoopAnimationsModule],
            providers: [
                provideRouter([]),
                { provide: ActivatedRoute, useValue: { paramMap: new BehaviorSubject(convertToParamMap({ id: a.id })) } },
                { provide: AutomationApiService, useValue: api },
                { provide: MessageService, useValue: toasts },
            ]
        })
            .overrideComponent(AutomationDetailComponent, { set: { providers: [
                    { provide: DialogService, useValue: {} },
                    { provide: AutomationDialogService, useValue: dialogs },
                ] } })
            .compileComponents();
        fixture = TestBed.createComponent(AutomationDetailComponent);
        fixture.detectChanges();
    }

    const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`);

    it('shows what it watches, where it sends, its deliveries and its activity', async () => {
        await build(automation({ status: 'failing', lastStatusCode: 502, failingSince: '2026-11-08T08:00:00Z' }));
        const text = fixture.nativeElement.textContent;
        expect(text).toContain('MinIO lab');
        expect(text).toContain('https://hooks.example.com/thumbs');
        expect(text).toContain('Sent with each file, works for 60 min');
        expect(q('automation-state').textContent).toContain('Your app answered with error 502');
        expect(q('automation-deliveries').textContent).toContain('raw/IMG_2291.jpg');
        expect(q('automation-deliveries').textContent).toContain('3 of 6');
        expect(q('automation-activity').textContent).toContain('You, in the web app');
        expect(q('automation-edit')).not.toBeNull();
    });

    it('has no Edit and no secret actions for one set up in n8n', async () => {
        await build(automation({ kind: 'managed', managedRef: { workflowId: 'wf', workflowName: 'Invoice OCR',
                editorUrl: 'https://acme.app.n8n.cloud/workflow/wf' } }));
        expect(q('automation-edit')).toBeNull();
        expect(q('automation-secret-show')).toBeNull();
        expect(q('automation-managed-note').textContent).toContain('edit the workflow in n8n');
        expect(fixture.nativeElement.textContent).toContain('Open in n8n');
    });

    it('offers Review, and nothing that would run, while the address waits for approval', async () => {
        await build(automation({ status: 'pending_approval', createdBy: { type: 'oauth', name: 'Claude', tokenId: 't' } }));
        expect(q('automation-review')).not.toBeNull();
        expect(q('automation-test')).toBeNull();
        expect(q('automation-state').textContent).toContain('Waiting for approval');
    });

    it('says sending a test is not available yet when the server answers 501', async () => {
        await build(automation());
        api.test.mockReturnValue(throwError(() => ({ status: 501, error: { errorCode: 'TestNotAvailable' } })));
        (q('automation-test') as HTMLButtonElement).click();
        expect(dialogs.reportError).toHaveBeenCalled();
        expect(fixture.componentInstance.testing).toBe(false);
    });

    it("reports the receiver's answer to a test", async () => {
        await build(automation());
        api.test.mockReturnValue(of({ delivered: true, statusCode: 200, durationMs: 200, key: null, reason: null, deliveryId: 'd' }));
        (q('automation-test') as HTMLButtonElement).click();
        expect(toasts.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success' }));
    });

    it('pauses and shows the new status', async () => {
        await build(automation());
        (q('automation-pause') as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(q('automation-status').textContent).toContain('Paused');
        expect(q('automation-resume')).not.toBeNull();
    });
});
