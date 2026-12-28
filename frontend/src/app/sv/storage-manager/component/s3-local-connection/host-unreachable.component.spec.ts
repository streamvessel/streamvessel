import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { HostUnreachableComponent } from './host-unreachable.component';

describe('HostUnreachableComponent', () => {

    let fixture: ComponentFixture<HostUnreachableComponent>;
    let component: HostUnreachableComponent;
    let el: HTMLElement;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            declarations: [HostUnreachableComponent],
            schemas: [NO_ERRORS_SCHEMA],
        }).compileComponents();

        fixture = TestBed.createComponent(HostUnreachableComponent);
        component = fixture.componentInstance;
        el = fixture.nativeElement;
    });

    it('offers the endpoint origin for the endpoint variant', () => {
        component.state = { variant: 'endpoint', url: 'https://minio.local:9000' };
        fixture.detectChanges();

        expect(el.textContent).toContain("couldn't reach this host");
        expect(el.querySelector('[data-testid="host-unreachable-open"]')).toBeTruthy();
    });

    it('offers no button for the AWS variant', () => {
        component.state = { variant: 'aws', url: null };
        fixture.detectChanges();

        expect(el.textContent).toContain('online');
        expect(el.querySelector('[data-testid="host-unreachable-open"]')).toBeNull();
    });

    // The STS call runs first and the S3 call never happens, so the storage endpoint was
    // never contacted — claiming it is fine would be false when the user is simply offline.
    it('does not claim the storage endpoint is fine on the STS variant', () => {
        component.state = { variant: 'sts', url: 'https://sts.mycompany.local:443' };
        fixture.detectChanges();

        expect(el.textContent).toContain("hasn't been tested yet");
        expect(el.textContent).not.toContain('is fine');
    });

    it('opens the origin in a new tab', () => {
        vi.spyOn(window, 'open').mockImplementation(() => undefined);
        component.state = { variant: 'endpoint', url: 'https://minio.local:9000' };
        fixture.detectChanges();

        fixture.debugElement.query(By.css('[data-testid="host-unreachable-open"]')).nativeElement.click();

        expect(window.open).toHaveBeenCalledWith('https://minio.local:9000', '_blank', 'noopener,noreferrer');
    });

    // HostNameError is any failed fetch, not only a bad name.
    it('names the real causes on the endpoint variant', () => {
        component.state = { variant: 'endpoint', url: 'https://minio.local:9000' };
        fixture.detectChanges();

        const causes = el.querySelector('[data-testid="host-unreachable-causes"]').textContent;
        expect(causes).toContain('port');
        expect(causes).toContain('http://');
        expect(causes).toContain('self-signed');
        expect(causes).toContain('VPN or firewall');
        expect(causes).toContain('offline');
    });

    it('offers path-style addressing only when the state says so', () => {
        component.state = { variant: 'endpoint', url: 'https://minio.local:9000' };
        fixture.detectChanges();
        expect(el.querySelector('[data-testid="host-unreachable-try-path-style"]')).toBeNull();

        component.state = { variant: 'endpoint', url: 'https://b.minio.local:9000', tryPathStyle: true };
        fixture.detectChanges();
        let emitted = 0;
        component.tryPathStyle.subscribe(() => emitted++);
        fixture.debugElement.query(By.css('[data-testid="host-unreachable-try-path-style"]')).nativeElement.click();

        expect(emitted).toBe(1);
    });
});
