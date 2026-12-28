import type { MockedObject } from 'vitest';
import { Component, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { ViewerHost } from '../../../../storage-manager/file-actions/file-viewer/viewer-host';
import { MEDIA_STALL_MS, mediaFailure, MediaStateDirective } from './media-state.directive';
import { spyObj } from '../../../../../../testing/spy-obj';

@Component({
    template: '<video appMediaState="mkv" (metadata)="seen = $event"></video>',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
class HostComponent {
    seen: HTMLMediaElement | null = null;
}

describe('MediaStateDirective', () => {
    let fixture: ComponentFixture<HostComponent>;
    let host: MockedObject<ViewerHost>;
    let video: HTMLVideoElement;

    const fire = (type: string) => video.dispatchEvent(new Event(type));
    const failWith = (code: number) => {
        Object.defineProperty(video, 'error', { configurable: true, value: { code } });
        fire('error');
    };
    const CANT_PLAY = "This browser can't play this file (MKV)";

    beforeEach(() => {
        host = spyObj<ViewerHost>('ViewerHost', ['setLoading', 'fail']);
        TestBed.configureTestingModule({
            declarations: [HostComponent, MediaStateDirective],
            providers: [
                { provide: ViewerHost, useValue: host },
            ],
        });
        fixture = TestBed.createComponent(HostComponent);
        video = fixture.nativeElement.querySelector('video');
        fixture.detectChanges();
    });

    afterEach(() => fixture.destroy());

    // The player raised it as it was created.
    it('lowers the window\'s spinner at the metadata, after the player has seen it', () => {
        expect(host.setLoading).not.toHaveBeenCalled();

        fire('loadedmetadata');

        expect(host.setLoading).toHaveBeenCalledTimes(1);

        expect(host.setLoading).toHaveBeenCalledWith(false);
        expect(fixture.componentInstance.seen).toBe(video);
        expect(host.fail).not.toHaveBeenCalled();
    });

    it('says the browser cannot play a format it cannot decode', () => {
        fire('progress');
        failWith(4);

        expect(host.fail).toHaveBeenCalledTimes(1);

        expect(host.fail).toHaveBeenCalledWith('Its format or codec is not supported here.', { title: CANT_PLAY, offersTab: true });
    });

    // Chrome reports a link answered with an error page as an unsupported source too.
    it('blames neither the format nor the browser for a source refused before any of it arrived', () => {
        failWith(4);

        expect(host.fail).toHaveBeenCalledTimes(1);

        expect(host.fail).toHaveBeenCalledWith(expect.stringContaining('refused'), { title: "The file couldn't be loaded" });
    });

    // A dead link is not a format this browser lacks.
    it('blames the link, not the format, for a network failure', () => {
        failWith(2);

        expect(host.fail).toHaveBeenCalledTimes(1);

        expect(host.fail).toHaveBeenCalledWith('A network error stopped the download.', expect.objectContaining({ title: 'The file stopped loading' }));
        // A new tab would ask the same dead link.
        expect(vi.mocked(host.fail).mock.lastCall[1]?.offersTab).toBeFalsy();
    });

    it('fails a file that turns out undecodable mid-play, once', () => {
        fire('loadedmetadata');

        failWith(3);
        failWith(3);

        expect(host.fail).toHaveBeenCalledTimes(1);

        expect(host.fail).toHaveBeenCalledWith(expect.stringContaining('damaged'), expect.objectContaining({ title: CANT_PLAY }));
    });

    // An object URL does not expire: a network failure on one is final, mid-play too.
    it('fails a network failure mid-play on a link that cannot be renewed', () => {
        fire('loadedmetadata');

        failWith(2);

        expect(host.fail).toHaveBeenCalledTimes(1);

        expect(host.fail).toHaveBeenCalledWith('A network error stopped the download.', { title: 'The file stopped loading' });
    });

    // MediaRenewalDirective answers an expired link's network failure with a fresh link.
    describe('on a link that can be renewed', () => {
        let directive: MediaStateDirective;

        beforeEach(() => {
            directive = fixture.debugElement.children[0].injector.get(MediaStateDirective);
            directive.renewable = true;
        });

        it('leaves every network failure to the renewal', () => {
            failWith(2);
            fire('loadedmetadata');
            failWith(2);

            expect(host.fail).not.toHaveBeenCalled();
        });

        it('reports the failure the renewal could not cure', () => {
            failWith(2);
            directive.renewalGaveUp();

            expect(host.fail).toHaveBeenCalledTimes(1);

            expect(host.fail).toHaveBeenCalledWith('A network error stopped the download.', { title: 'The file stopped loading' });
        });

        it('still reports a file the browser cannot decode at once', () => {
            failWith(3);

            expect(host.fail).toHaveBeenCalledTimes(1);
        });
    });

    // An unplayable file used to sit at 0:00 forever, which looked like one still loading.
    it('gives up after a stretch of fetching with no data', fakeAsync(() => {
        fire('loadstart');

        tick(MEDIA_STALL_MS - 1);
        expect(host.fail).not.toHaveBeenCalled();
        tick(1);

        expect(host.fail).toHaveBeenCalledTimes(1);

        expect(host.fail).toHaveBeenCalledWith(expect.stringContaining('No data'), expect.objectContaining({ title: "The file didn't start loading" }));
    }));

    // iOS waits for a tap; a hidden tab may wait too. That is not a stall.
    it('starts no clock before the browser starts fetching', fakeAsync(() => {
        tick(MEDIA_STALL_MS * 2);

        expect(host.fail).not.toHaveBeenCalled();
    }));

    it('lifts the spinner, and stops the clock, when the browser stops fetching by choice', fakeAsync(() => {
        fire('loadstart');
        fire('suspend');

        tick(MEDIA_STALL_MS * 2);

        expect(host.setLoading).toHaveBeenCalledWith(false);
        expect(host.fail).not.toHaveBeenCalled();
    }));

    // A small file can be all fetched, and the browser idle, before it is parsed.
    it('still hands over the metadata that comes after a pause in fetching', () => {
        fire('loadstart');
        fire('suspend');
        fire('loadedmetadata');

        expect(fixture.componentInstance.seen).toBe(video);
    });

    it('waits as long as bytes keep arriving', fakeAsync(() => {
        fire('loadstart');
        tick(MEDIA_STALL_MS - 1000);
        fire('progress');
        tick(MEDIA_STALL_MS - 1000);

        expect(host.fail).not.toHaveBeenCalled();
        tick(1000);
        expect(host.fail).toHaveBeenCalledTimes(1);
    }));

    it('stops the clock once the file has said what it is', fakeAsync(() => {
        fire('loadstart');
        fire('loadedmetadata');

        tick(MEDIA_STALL_MS * 2);

        expect(host.fail).not.toHaveBeenCalled();
    }));

    // Fetch events go on through playback; once the file has loaded nothing listens to them.
    it('stops listening to fetch events once the metadata is in', fakeAsync(() => {
        fire('loadedmetadata');
        fire('loadstart');

        tick(MEDIA_STALL_MS * 2);

        expect(host.fail).not.toHaveBeenCalled();
    }));

    it('stops the clock when the player goes away', fakeAsync(() => {
        fire('loadstart');
        fixture.destroy();

        tick(MEDIA_STALL_MS * 2);

        expect(host.fail).not.toHaveBeenCalled();
    }));
});

describe('mediaFailure', () => {
    it('reads every MediaError code', () => {
        expect(mediaFailure({ code: 1 } as MediaError, 'mp4').reason).toContain('stopped');
        expect(mediaFailure({ code: 2 } as MediaError, 'mp4').reason).toContain('network');
        expect(mediaFailure({ code: 3 } as MediaError, 'mp4').reason).toContain('damaged');
        expect(mediaFailure({ code: 4 } as MediaError, 'mp4').reason).toContain('not supported');
        expect(mediaFailure(null, 'mp4').reason).toContain('could not play');
        expect(mediaFailure({ code: 4 } as MediaError, 'mp4', false).offersTab).toBeUndefined();
    });

    it('leaves the format out when there is none', () => {
        expect(mediaFailure(null, '').title).toBe("This browser can't play this file");
    });
});
