import type { Mock } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ButtonModule } from 'primeng/button';
import { FormsModule } from '@angular/forms';
import { InputTextModule } from 'primeng/inputtext';
import { ListingStatusComponent } from './listing-status.component';
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { BrowserReadBlocked } from '../../common/cors-remedy/browser-read-blocked';
import { FederatedSignIn } from '../../../../service/federated-sign-in';
import { HttpErrorResponse } from '@angular/common/http';
import { describeLoadError } from '../../common/load-problem';

describe('ListingStatusComponent', () => {
    let fixture: ComponentFixture<ListingStatusComponent>;

    let federatedSignIn: { available: boolean; signIn: Mock };

    beforeEach(() => {
        federatedSignIn = { available: true, signIn: vi.fn().mockName('signIn') };
        TestBed.configureTestingModule({
            imports: [ButtonModule, FormsModule, InputTextModule], declarations: [ListingStatusComponent],
            providers: [{ provide: FederatedSignIn, useValue: federatedSignIn }],
        });
        fixture = TestBed.createComponent(ListingStatusComponent);
        fixture.componentRef.setInput('testIdPrefix', 'x');
    });

    const el = (id: string): HTMLElement | null => (fixture.nativeElement as HTMLElement).querySelector(`[data-testid="x-${id}"]`);
    /** Each line on screen, in order. */
    const text = (): string => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('p, button'))
        .map(line => line.textContent!.trim()).join(' ');

    it('offers an Upload only folder as a place to add files, never as an empty folder', () => {
        fixture.componentRef.setInput('writeOnly', true);
        fixture.componentRef.setInput('canUpload', true);
        fixture.componentRef.setInput('placeName', 'drop');
        fixture.componentRef.setInput('ownerEmail', 'ann@example.com');
        const upload = vi.fn();
        fixture.componentInstance.upload.subscribe(upload);
        fixture.detectChanges();

        expect(el('write-only-title')!.textContent!.trim()).toBe('Upload files to drop');
        expect(el('write-only-detail')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('Files you add go to ann@example.com. '
            + 'You can’t see or change what is already here. A file with the same name as one already here won’t upload.');
        expect(el('empty-title')).toBeNull();
        expect(el('sent')).toBeNull();
        el('write-only-upload')!.querySelector('button')!.click();
        expect(upload).toHaveBeenCalled();
    });

    it('lists what was sent during this visit, since the folder itself never shows it', () => {
        fixture.componentRef.setInput('writeOnly', true);
        fixture.componentRef.setInput('canUpload', true);
        fixture.componentRef.setInput('sent', [{ name: 'report.pdf', size: 2048 }, { name: 'notes.txt' }]);
        fixture.detectChanges();

        expect(el('write-only-title')!.textContent!.trim()).toBe('Upload files here');
        const rows = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="x-sent-file"]'));
        expect(rows.map(row => row.textContent!.replace(/\s+/g, ' ').trim()))
            .toEqual([expect.stringContaining('report.pdf'), expect.stringContaining('notes.txt')]);
        expect(el('sent')!.textContent!.replace(/\s+/g, ' ')).toContain('Only the owner can see these files. This list clears when you leave.');
    });

    // One empty state for both views — a button, not a link with no href, and "files".
    it('offers an Upload files button, Refresh beside it, and the drop hint in an empty folder', () => {
        fixture.componentRef.setInput('canUpload', true);
        const upload = vi.fn();
        fixture.componentInstance.upload.subscribe(upload);
        fixture.detectChanges();

        expect(text()).toBe('This folder is empty Upload files Refresh or drop files here');
        const button = el('empty-upload')!.querySelector('button')!;
        expect(button.tagName).toBe('BUTTON');
        button.click();
        expect(upload).toHaveBeenCalledTimes(1);
    });

    it('leaves the drop hint out where nothing can be dragged', () => {
        fixture.componentRef.setInput('canUpload', true);
        fixture.componentRef.setInput('dropHint', false);
        fixture.detectChanges();

        expect(text()).toBe('This folder is empty Upload files Refresh');
    });

    // Someone else fills a shared folder, so Refresh is the one thing to do.
    it('explains a read-only folder instead of offering an upload, and offers Refresh', () => {
        fixture.componentRef.setInput('readOnlyReason', 'You have read only access to reports/');
        const retry = vi.fn();
        fixture.componentInstance.retry.subscribe(retry);
        fixture.detectChanges();

        expect(text()).toBe('This folder is empty You have read only access to reports/ Refresh');
        expect(el('empty-upload')).toBeNull();
        el('empty-refresh')!.querySelector('button')!.click();
        expect(retry).toHaveBeenCalledTimes(1);
    });

    // Zoom and Webex rows are FULL so they can be trashed, yet nothing can be uploaded there.
    it('offers Refresh instead of an upload, and gives no reason, where the connector never writes', () => {
        fixture.componentRef.setInput('canUpload', true);
        fixture.componentRef.setInput('neverWritten', true);
        const retry = vi.fn();
        fixture.componentInstance.retry.subscribe(retry);
        fixture.detectChanges();

        expect(text()).toBe('This folder is empty Refresh');
        expect(el('empty-upload')).toBeNull();
        expect(el('empty-readonly')).toBeNull();
        el('empty-refresh')!.querySelector('button')!.click();
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it('reports a failure, never as an empty folder, and offers Try again', () => {
        fixture.componentRef.setInput('canUpload', true);
        fixture.componentRef.setInput('problem', { cause: 'network', title: 'Could not reach the storage', detail: 'Check it.' });
        const retry = vi.fn();
        fixture.componentInstance.retry.subscribe(retry);
        fixture.detectChanges();

        expect(el('empty-title')).toBeNull();
        expect(el('empty-upload')).toBeNull();
        expect(el('load-error-title')!.textContent).toBe('Could not reach the storage');
        expect(el('load-error-detail')!.closest('[role="alert"]')).not.toBeNull();
        el('retry')!.querySelector('button')!.click();
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it('offers no Try again for a failure asking again cannot fix', () => {
        for (const cause of ['denied', 'credentials', 'missing'] as const) {
            fixture.componentRef.setInput('problem', { cause, title: 't', detail: 'd' });
            fixture.detectChanges();

            expect(el('retry'), cause).toBeNull();
        }
    });

    it('offers Edit connection only where the host hands it the way to', () => {
        const editConnection = vi.fn();
        fixture.componentRef.setInput('problem', { cause: 'missing', title: 'Bucket not found', detail: 'd' });
        fixture.detectChanges();
        expect(el('edit-connection')).toBeNull();

        fixture.componentRef.setInput('editConnection', editConnection);
        fixture.detectChanges();
        el('edit-connection')!.querySelector('button')!.click();
        expect(editConnection).toHaveBeenCalledTimes(1);
    });

    it('opens a bucket by the name typed, where one can be opened that way', async () => {
        const openByName = vi.fn();
        fixture.componentRef.setInput('problem', { cause: 'denied', title: 'Could not load buckets', detail: 'd' });
        fixture.componentRef.setInput('openByName', openByName);
        fixture.detectChanges();
        await fixture.whenStable();

        const input = el('open-name') as HTMLInputElement;
        input.value = '  photos ';
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        el('open-by-name')!.querySelector('button')!.click();

        expect(openByName).toHaveBeenCalledTimes(1);

        expect(openByName).toHaveBeenCalledWith('photos');
    });

    it('fills the name box with the bucket last opened', async () => {
        fixture.componentRef.setInput('problem', { cause: 'denied', title: 't', detail: 'd' });
        fixture.componentRef.setInput('openByName', () => undefined);
        fixture.componentRef.setInput('suggestedName', 'photos');
        fixture.detectChanges();
        await fixture.whenStable();

        expect((el('open-name') as HTMLInputElement).value).toBe('photos');
    });

    // The table's spinner covers it; claiming the folder is empty under it was a flash of T2.
    it('says nothing about emptiness while loading', () => {
        fixture.componentRef.setInput('loading', true);
        fixture.componentRef.setInput('canUpload', true);
        fixture.detectChanges();

        expect(text()).toBe('Loading…');
    });

    it('says no bucket is open when there is none', () => {
        fixture.componentRef.setInput('hasRoot', false);
        fixture.componentRef.setInput('canUpload', true);
        fixture.detectChanges();

        expect(el('no-bucket')).not.toBeNull();
        expect(el('empty-upload')).toBeNull();
    });

    // A federated connection's error states.
    describe('on a federated connection', () => {
        const coded = (status: number, errorCode: string) => describeLoadError(new HttpErrorResponse({
            status, error: { errorCode, fieldErrors: [{ field: 'connection', errorCode }] },
        }));

        it('offers Sign in again when the provider sign-in expired, and starts it', () => {
            fixture.componentRef.setInput('problem', coded(409, 'FederatedSignInRequired'));
            fixture.detectChanges();

            expect(text()).toContain('Sign in again');
            el('sign-in-again')!.querySelector('button')!.click();
            expect(federatedSignIn.signIn).toHaveBeenCalledTimes(1);
            expect(el('retry')).toBeNull();
        });

        it('offers no button where there is nowhere to sign in, keeping the words', () => {
            federatedSignIn.available = false;
            fixture.componentRef.setInput('problem', coded(409, 'FederatedSignInRequired'));
            fixture.detectChanges();

            expect(el('sign-in-again')).toBeNull();
            expect(el('load-error-title')!.textContent!.trim()).toBe('Sign in again');
        });

        it('says access was removed with no sign-in and no Try again: neither can fix it', () => {
            fixture.componentRef.setInput('problem', coded(403, 'FederatedAccessRevoked'));
            fixture.detectChanges();

            expect(el('sign-in-again')).toBeNull();
            expect(el('retry')).toBeNull();
        });

        // Only the provider's admin can assign the missing policy.
        it('says no storage is assigned yet with no sign-in and no Try again: neither can fix it', () => {
            fixture.componentRef.setInput('problem', coded(403, 'ProviderPolicyMissing'));
            fixture.detectChanges();

            expect(el('load-error-title')!.textContent!.trim()).toBe('No storage assigned to you yet');
            expect(text()).toContain('Ask them to assign you a policy.');
            expect(el('sign-in-again')).toBeNull();
            expect(el('retry')).toBeNull();
        });

        it('says the provider\'s setup blocks access with no sign-in and no Try again', () => {
            fixture.componentRef.setInput('problem', coded(403, 'ProviderLookupRefused'));
            fixture.detectChanges();

            expect(el('load-error-title')!.textContent!.trim()).toBe('Your storage provider\'s setup is blocking access');
            expect(text()).toContain('not a problem with your access');
            expect(el('sign-in-again')).toBeNull();
            expect(el('retry')).toBeNull();
        });
    });
});

// An archive the browser refused to open gets the remedy, not a title and a detail.
describe('ListingStatusComponent, a read the browser refused', () => {
    it('shows the remedy for the failure, and Try again on its fix', () => {
        TestBed.configureTestingModule({
            imports: [ButtonModule, FormsModule, InputTextModule],
            declarations: [ListingStatusComponent],
            schemas: [CUSTOM_ELEMENTS_SCHEMA],
        });
        const fixture = TestBed.createComponent(ListingStatusComponent);
        const blocked = new BrowserReadBlocked({ connectionId: 'c', rootId: 'b' }, 'a.zip', 'https://signed');
        fixture.componentRef.setInput('problem', { cause: 'other', title: 't', detail: 'd', blocked });
        const retry = vi.fn();
        fixture.componentInstance.retry.subscribe(retry);
        fixture.detectChanges();

        const remedy = (fixture.nativeElement as HTMLElement).querySelector('app-cors-remedy');
        expect(remedy).not.toBeNull();
        expect((fixture.nativeElement as HTMLElement).querySelector('.listing-status-title')).toBeNull();
        remedy!.dispatchEvent(new CustomEvent('fixed'));
        expect(retry).toHaveBeenCalled();
    });

});
