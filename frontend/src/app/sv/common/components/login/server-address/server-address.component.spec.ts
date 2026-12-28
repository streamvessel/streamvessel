import type { Mock } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ServerAddressComponent } from './server-address.component';
import { InvalidServerAddress, ServerAddressService } from '../../../../../service/server-address.service';

describe('ServerAddressComponent', () => {
    let fixture: ComponentFixture<ServerAddressComponent>;
    let server: {
        current: string;
        default: string;
        save: Mock;
        useDefault: Mock;
    };

    beforeEach(() => {
        server = {
            current: 'https://app.example.com',
            default: 'https://app.example.com',
            save: vi.fn(),
            useDefault: vi.fn(),
        };
        server.useDefault.mockImplementation(() => {
            server.current = server.default;
            return Promise.resolve();
        });
        TestBed.configureTestingModule({
            imports: [ServerAddressComponent],
            providers: [{ provide: ServerAddressService, useValue: server }],
        });
    });

    function create(): void {
        fixture = TestBed.createComponent(ServerAddressComponent);
        fixture.detectChanges();
    }

    const query = (selector: string) => fixture.debugElement.query(By.css(selector));
    const click = (testId: string) => {
        query(`[data-testid="${testId}"]`).nativeElement.click();
        fixture.detectChanges();
    };

    async function submit(value: string): Promise<void> {
        const input = query('#server-address').nativeElement as HTMLInputElement;
        input.value = value;
        input.dispatchEvent(new Event('input'));
        query('form').triggerEventHandler('ngSubmit');
        await fixture.whenStable();
        fixture.detectChanges();
    }

    it('shows the build\'s server as the default', () => {
        create();

        expect(query('[data-testid="server-address-current"]').nativeElement.textContent).toContain('app.example.com');
        expect(query('[data-testid="server-address-default-chip"]')).toBeTruthy();
        expect(query('#server-address')).toBeNull();
    });

    it('shows another server without the default mark', () => {
        server.current = 'https://sv.example.com';
        create();

        expect(query('[data-testid="server-address-current"]').nativeElement.textContent).toContain('sv.example.com');
        expect(query('[data-testid="server-address-default-chip"]')).toBeNull();
    });

    it('saves another address', async () => {
        server.save.mockImplementation(() => {
            server.current = 'https://sv.example.com';
            return Promise.resolve(server.current);
        });
        create();
        click('server-address-change');

        await submit('sv.example.com');

        expect(server.save).toHaveBeenCalledWith('sv.example.com');
        expect(query('[data-testid="server-address-current"]').nativeElement.textContent).toContain('sv.example.com');
    });

    it('goes back to the default', async () => {
        server.current = 'https://sv.example.com';
        create();
        click('server-address-change');

        click('server-address-default');
        await fixture.whenStable();
        fixture.detectChanges();

        expect(server.useDefault).toHaveBeenCalled();
        expect(query('[data-testid="server-address-default-chip"]')).toBeTruthy();
    });

    it('keeps another server without saving', () => {
        server.current = 'https://sv.example.com';
        create();
        click('server-address-change');

        click('server-address-cancel');

        expect(server.save).not.toHaveBeenCalled();
        expect(server.useDefault).not.toHaveBeenCalled();
        expect(query('[data-testid="server-address-current"]')).toBeTruthy();
    });

    it('offers no separate way back while on the default, where "Use the default" is it', () => {
        create();
        click('server-address-change');

        expect(query('[data-testid="server-address-cancel"]')).toBeNull();
        expect(query('[data-testid="server-address-default"]')).toBeTruthy();
    });

    it('cannot be changed while locked', () => {
        create();
        fixture.componentRef.setInput('locked', true);
        fixture.detectChanges();

        expect(query('[data-testid="server-address-change"]').nativeElement.disabled).toBe(true);
    });

    it('says why an address was refused, and stays on the form', async () => {
        server.save.mockReturnValue(Promise.reject(new InvalidServerAddress('Use https://.')));
        create();
        click('server-address-change');

        await submit('http://sv.example.com');

        expect(query('[data-testid="server-address-error"]').nativeElement.textContent).toContain('Use https://.');
        expect(query('#server-address')).toBeTruthy();
    });
});
