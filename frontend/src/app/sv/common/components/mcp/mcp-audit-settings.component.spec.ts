import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { Confirmation, ConfirmationService, MessageService } from 'primeng/api';
import { McpAuditSettingsComponent } from './mcp-audit-settings.component';
import { McpSettingsService } from '../../service/mcp/mcp-settings.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('McpAuditSettingsComponent', () => {

    let fixture: ComponentFixture<McpAuditSettingsComponent>;
    let component: McpAuditSettingsComponent;
    let settings: MockedObject<McpSettingsService>;
    let confirmations: MockedObject<ConfirmationService>;
    let messages: MockedObject<MessageService>;

    function el(testId: string): HTMLElement | null {
        return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
    }

    function switchInput(): HTMLInputElement {
        return fixture.nativeElement.querySelector('#mcp-audit-log');
    }

    function lastConfirmation(): Confirmation {
        return vi.mocked(confirmations.confirm).mock.lastCall[0];
    }

    async function create(enabled = true): Promise<void> {
        settings.get.mockReturnValue(of({ auditLogEnabled: enabled }));
        fixture = TestBed.createComponent(McpAuditSettingsComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
    }

    beforeEach(async () => {
        settings = spyObj<McpSettingsService>('McpSettingsService', ['get', 'setAuditLog']);
        messages = spyObj<MessageService>('MessageService', ['add']);
        // <p-confirmDialog>'s constructor subscribes to requireConfirmation$.
        confirmations = spyObj<ConfirmationService>('ConfirmationService', ['confirm'], { requireConfirmation$: new Subject<any>().asObservable() });

        await TestBed.configureTestingModule({
            imports: [McpAuditSettingsComponent, NoopAnimationsModule],
            providers: [
                provideRouter([]),
                { provide: McpSettingsService, useValue: settings },
                { provide: MessageService, useValue: messages }
            ]
        })
            .overrideComponent(McpAuditSettingsComponent, { set: { providers: [
                    { provide: ConfirmationService, useValue: confirmations }
                ] } })
            .compileComponents();
    });

    it('links to the activity log', async () => {
        await create();

        expect(el('mcp-audit-view')!.getAttribute('href')).toBe('/activity-log');
    });

    it('shows the stored setting', async () => {
        await create(false);

        expect(component.enabled).toBe(false);
        expect(switchInput().checked).toBe(false);
        expect(switchInput().disabled).toBe(false);
    });

    it('turns recording on without asking', async () => {
        await create(false);
        settings.setAuditLog.mockReturnValue(of({ auditLogEnabled: true }));

        switchInput().click();
        fixture.detectChanges();

        expect(confirmations.confirm).not.toHaveBeenCalled();
        expect(settings.setAuditLog).toHaveBeenCalledTimes(1);
        expect(settings.setAuditLog).toHaveBeenCalledWith(true);
        expect(component.enabled).toBe(true);
    });

    // Calls made while it is off are never recorded, so switching it off is the one move that asks.
    it('asks before turning recording off, and saves once confirmed', async () => {
        await create(true);
        settings.setAuditLog.mockReturnValue(of({ auditLogEnabled: false }));

        switchInput().click();
        fixture.detectChanges();

        expect(settings.setAuditLog).not.toHaveBeenCalled();
        lastConfirmation().accept!();
        fixture.detectChanges();

        expect(settings.setAuditLog).toHaveBeenCalledTimes(1);

        expect(settings.setAuditLog).toHaveBeenCalledWith(false);
        expect(component.enabled).toBe(false);
    });

    it('puts the switch back on when turning off is cancelled', async () => {
        await create(true);

        switchInput().click();
        fixture.detectChanges();
        lastConfirmation().reject!();
        fixture.detectChanges();
        // ngModel writes a changed value to the switch a microtask later.
        await fixture.whenStable();
        fixture.detectChanges();

        expect(settings.setAuditLog).not.toHaveBeenCalled();
        expect(component.enabled).toBe(true);
        expect(switchInput().checked).toBe(true);
    });

    it('puts the switch back and says so when the save fails', async () => {
        await create(false);
        settings.setAuditLog.mockReturnValue(throwError(() => ({ status: 500 })));

        switchInput().click();
        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.enabled).toBe(false);
        expect(component.saving).toBe(false);
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
    });

    // An unchecked switch while the answer is on its way would read as "not recording".
    it('draws no switch until the setting is known', () => {
        settings.get.mockReturnValue(new Subject());
        fixture = TestBed.createComponent(McpAuditSettingsComponent);
        fixture.detectChanges();

        expect(switchInput()).toBeNull();
    });

    describe('with a client token', () => {

        async function createWithClientToken(enabled: boolean): Promise<void> {
            settings.get.mockReturnValue(of({ auditLogEnabled: enabled }));
            fixture = TestBed.createComponent(McpAuditSettingsComponent);
            component = fixture.componentInstance;
            (component as {
                canTurnOff: boolean;
            }).canTurnOff = false;
            fixture.detectChanges();
            await fixture.whenStable();
            fixture.detectChanges();
        }

        // The server refuses the client token for switching it off, so the switch says where to go instead.
        it('cannot turn recording off, and says where to', async () => {
            await createWithClientToken(true);

            expect(switchInput().disabled).toBe(true);
            expect(el('mcp-audit-web-only')).toBeTruthy();
        });

        it('can still turn recording back on', async () => {
            await createWithClientToken(false);
            settings.setAuditLog.mockReturnValue(of({ auditLogEnabled: true }));

            expect(switchInput().disabled).toBe(false);
            expect(el('mcp-audit-web-only')).toBeFalsy();
            switchInput().click();
            fixture.detectChanges();

            expect(settings.setAuditLog).toHaveBeenCalledTimes(1);

            expect(settings.setAuditLog).toHaveBeenCalledWith(true);
        });
    });

    it('offers a retry when the setting cannot be loaded', async () => {
        settings.get.mockReturnValue(throwError(() => ({ status: 503 })));
        fixture = TestBed.createComponent(McpAuditSettingsComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();

        expect(el('mcp-audit-load-failed')).toBeTruthy();
        expect(switchInput()).toBeNull();

        settings.get.mockReturnValue(of({ auditLogEnabled: true }));
        el('mcp-audit-retry')!.click();
        fixture.detectChanges();

        expect(el('mcp-audit-load-failed')).toBeFalsy();
        expect(component.enabled).toBe(true);
    });
});
