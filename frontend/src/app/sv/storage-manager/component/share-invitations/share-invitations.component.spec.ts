import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { Confirmation, ConfirmationService } from 'primeng/api';
import { PendingInvitation } from '../../service/dto/connection-share';
import { ShareInvitationsComponent } from './share-invitations.component';
import { spyObj } from '../../../../../testing/spy-obj';

const invitation = (over: Partial<PendingInvitation> = {}): PendingInvitation => ({
    connectionId: 'c1', ownerEmail: 'alice@acme.io', connectionName: 'Acme production',
    scopes: [{ shareId: 's1', bucket: 'media', keyPrefix: 'reports/', permission: 'WRITE' }],
    ...over,
});

describe('ShareInvitationsComponent', () => {
    let fixture: ComponentFixture<ShareInvitationsComponent>;
    let component: ShareInvitationsComponent;
    let confirmation: MockedObject<ConfirmationService>;

    const cards = (): HTMLElement[] => Array.from(fixture.nativeElement.querySelectorAll('[data-testid="share-invitation-card"]'));
    const confirmArgs = (): Confirmation => vi.mocked(confirmation.confirm).mock.lastCall[0];

    beforeEach(async () => {
        // ConfirmDialog's constructor subscribes to requireConfirmation$, so a bare
        // confirm-only spy throws on first detectChanges().
        confirmation = spyObj<ConfirmationService>('ConfirmationService', ['confirm'], { requireConfirmation$: new Subject() });

        await TestBed.configureTestingModule({
            imports: [ShareInvitationsComponent, NoopAnimationsModule],
        })
            .overrideComponent(ShareInvitationsComponent, { set: { providers: [{ provide: ConfirmationService, useValue: confirmation }] } })
            .compileComponents();

        fixture = TestBed.createComponent(ShareInvitationsComponent);
        component = fixture.componentInstance;
    });

    it('renders one card per invitation, naming who shared and what it covers', () => {
        component.invitations = [
            invitation(),
            invitation({ connectionId: 'c2', connectionName: 'Beta staging', ownerEmail: 'bob@acme.io' }),
        ];
        fixture.detectChanges();

        expect(cards().length).toBe(2);
        expect(cards()[0].textContent).toContain('Acme production');
        expect(cards()[0].textContent).toContain('alice@acme.io');
        expect(cards()[1].textContent).toContain('Beta staging');
        expect(cards()[1].textContent).toContain('bob@acme.io');
    });

    it('renders nothing at all when there is nothing waiting', () => {
        component.invitations = [];
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="share-invitations"]')).toBeNull();
        expect(cards().length).toBe(0);
    });

    it('emits the connection id when Accept is clicked, with no confirmation', () => {
        component.invitations = [invitation()];
        fixture.detectChanges();
        const seen: string[] = [];
        component.accepted.subscribe(id => seen.push(id));

        fixture.nativeElement.querySelector('[data-testid="share-invitation-accept"]').click();

        expect(seen).toEqual(['c1']);
        expect(confirmation.confirm).not.toHaveBeenCalled();
    });

    it('confirms before declining, without emitting until the confirmation is accepted', () => {
        component.invitations = [invitation()];
        fixture.detectChanges();
        const seen: string[] = [];
        component.declined.subscribe(id => seen.push(id));

        fixture.nativeElement.querySelector('[data-testid="share-invitation-decline"]').click();

        expect(seen).toEqual([]);
        expect(confirmation.confirm).toHaveBeenCalled();

        confirmArgs().accept();
        expect(seen).toEqual(['c1']);
    });

    // The security property from the design doc: nothing anywhere reports a decline to the
    // owner, so the confirmation must not read as though it does.
    it('never implies the owner will be told about a decline', () => {
        component.invitations = [invitation()];
        fixture.detectChanges();

        fixture.nativeElement.querySelector('[data-testid="share-invitation-decline"]').click();

        const message = confirmArgs().message.toLowerCase();
        expect(message).toContain('alice@acme.io');
        expect(message).not.toContain('let them know');
        expect(message).not.toContain('notify');
        expect(message).not.toContain('we will tell');
    });
});
