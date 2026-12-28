import type { Mock } from 'vitest';
import { Component, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Observable, of, Subject, throwError } from 'rxjs';
import { MediaRenewalDirective, RenewLink } from './media-renewal.directive';

@Component({
    template: '<video [appMediaRenewal]="renew" src="https://bucket.example/old" (gaveUp)="gaveUp = gaveUp + 1"></video>',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
class HostComponent {
    renew: RenewLink | undefined;
    gaveUp = 0;
}

describe('MediaRenewalDirective', () => {
    let fixture: ComponentFixture<HostComponent>;
    let video: HTMLVideoElement;
    let load: Mock;

    function create(renew: RenewLink | undefined) {
        TestBed.configureTestingModule({ declarations: [HostComponent, MediaRenewalDirective] });
        fixture = TestBed.createComponent(HostComponent);
        fixture.componentInstance.renew = renew;
        fixture.detectChanges();
        video = fixture.nativeElement.querySelector('video');
        // No network in a unit spec: what matters is that the element is told to reload.
        load = vi.spyOn(video, 'load').mockImplementation(() => undefined);
    }

    /** What the element reports when a range request fails mid-playback. */
    function fail(code: number = MediaError.MEDIA_ERR_NETWORK) {
        Object.defineProperty(video, 'error', { get: () => ({ code }), configurable: true });
        video.dispatchEvent(new Event('error'));
    }
    const failSource = () => fail();

    it('swaps in a fresh link when the source fails, and goes back to where it was', async () => {
        const renew = vi.fn().mockReturnValue(of('https://bucket.example/fresh'));
        create(renew);
        const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);
        Object.defineProperty(video, 'paused', { get: () => false, configurable: true });
        video.currentTime = 42;

        failSource();
        video.currentTime = 0;
        video.dispatchEvent(new Event('loadedmetadata'));

        expect(renew).toHaveBeenCalledTimes(1);
        expect(video.src).toBe('https://bucket.example/fresh');
        expect(load).toHaveBeenCalled();
        expect(video.currentTime).toBe(42);
        expect(play).toHaveBeenCalled();
    });

    it('leaves a paused player paused', () => {
        create(() => of('https://bucket.example/fresh'));
        const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);

        failSource();
        video.dispatchEvent(new Event('loadedmetadata'));

        expect(play).not.toHaveBeenCalled();
    });

    // A fresh link that fails too is not an expired one: the error stands.
    it('renews once per failure, not again until the fresh link has loaded', () => {
        const renew = vi.fn().mockReturnValue(of('https://bucket.example/fresh'));
        create(renew);

        failSource();
        failSource();
        expect(renew).toHaveBeenCalledTimes(1);
        expect(fixture.componentInstance.gaveUp, 'the fresh link failed too').toBe(1);

        video.dispatchEvent(new Event('loadedmetadata'));
        failSource();
        expect(renew, 'a later expiry is renewed again').toHaveBeenCalledTimes(2);
    });

    // A passing backend error must not leave the player unable to renew for the rest of the viewing.
    it('tries again at the next failure when a renewal could not get a link', () => {
        const renew = vi.fn().mockReturnValueOnce(throwError(() => new Error('backend 503'))).mockReturnValueOnce(of('https://bucket.example/fresh'));
        create(renew);

        failSource();
        expect(fixture.componentInstance.gaveUp, 'no link to try').toBe(1);
        failSource();

        expect(renew).toHaveBeenCalledTimes(2);
        expect(video.src).toBe('https://bucket.example/fresh');
    });

    // An unplayable file fails on every link alike.
    it('leaves a decode error alone', () => {
        const renew = vi.fn().mockReturnValue(of('https://bucket.example/fresh'));
        create(renew);

        fail(MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED);
        fail(MediaError.MEDIA_ERR_DECODE);

        expect(renew).not.toHaveBeenCalled();
        expect(fixture.componentInstance.gaveUp).toBe(0);
    });

    it('does nothing for a link that never expires', () => {
        create(undefined);
        failSource();
        expect(load).not.toHaveBeenCalled();
        expect(fixture.componentInstance.gaveUp).toBe(0);
        expect(video.src).toBe('https://bucket.example/old');
    });

    it('drops a renewal still on its way when the player closes', () => {
        const pending = new Subject<string>();
        let unsubscribed = false;
        create(() => new Observable<string>(subscriber => {
            pending.subscribe(subscriber);
            return () => { unsubscribed = true; };
        }));

        failSource();
        fixture.destroy();

        expect(unsubscribed).toBe(true);
    });
});
