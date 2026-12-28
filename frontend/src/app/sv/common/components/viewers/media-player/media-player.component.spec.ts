import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { NgxFilesizeModule } from 'ngx-filesize';
import { formatDuration, MediaPlayerComponent } from './media-player.component';
import { MediaStateDirective } from '../media-state/media-state.directive';
import { MediaRenewalDirective } from '../media-renewal.directive';
import { By } from '@angular/platform-browser';
import { of } from 'rxjs';
import { AnalyticsService } from '../../../../../service/analytics.service';
import { AppMessagesService } from '../../../../../service/app-messages.service';
import { ViewerHost } from '../../../../storage-manager/file-actions/file-viewer/viewer-host';
import { spyObj } from '../../../../../../testing/spy-obj';

describe('MediaPlayerComponent', () => {
    let fixture: ComponentFixture<MediaPlayerComponent>;
    let component: MediaPlayerComponent;
    let host: MockedObject<ViewerHost>;
    let analytics: MockedObject<AnalyticsService>;
    const video = (): HTMLVideoElement | null => fixture.nativeElement.querySelector('video');
    const card = (): HTMLElement | null => fixture.nativeElement.querySelector('[data-testid="audio-card"]');
    const text = (testId: string) => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim();

    function create(name: string, renew?: () => any): void {
        const extension = name.slice(name.lastIndexOf('.') + 1);
        TestBed.overrideProvider(DynamicDialogConfig, {
            useValue: { data: { url: 'https://signed/' + name, event: { name, extension, size: 3_000_000 }, renew } },
        });
        fixture = TestBed.createComponent(MediaPlayerComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    }

    beforeEach(() => {
        host = spyObj<ViewerHost>('ViewerHost', ['setLoading', 'fail']);
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackVideoPlay', 'trackVideoPause', 'trackAudioPlay', 'trackAudioPause']);
        TestBed.configureTestingModule({
            declarations: [MediaPlayerComponent, MediaStateDirective, MediaRenewalDirective],
            imports: [NgxFilesizeModule],
            providers: [
                { provide: DynamicDialogConfig, useValue: { data: {} } },
                { provide: AnalyticsService, useValue: analytics },
                { provide: ViewerHost, useValue: host },
                { provide: AppMessagesService, useValue: spyObj<AppMessagesService>('AppMessagesService', ['showWarn']) },
            ],
        });
    });

    // The window lowers its spinner just before creating a viewer; one that buffers raises it.
    it('raises the window\'s spinner as it is created', () => {
        create('clip.webm');
        expect(host.setLoading).toHaveBeenCalledTimes(1);
        expect(host.setLoading).toHaveBeenCalledWith(true);
    });

    // Every file used to be announced as mp4.
    it('sets the link on the element and announces no type', () => {
        create('clip.webm');
        expect(video()!.getAttribute('src')).toBe('https://signed/clip.webm');
        expect(fixture.nativeElement.querySelector('source')).toBeNull();
        expect(fixture.nativeElement.innerHTML).not.toContain('video/mp4');
    });

    it('reads only the metadata up front, plays inline and is named', () => {
        create('clip.webm');
        expect(video()!.getAttribute('preload')).toBe('metadata');
        expect(video()!.hasAttribute('playsinline')).toBe(true);
        expect(video()!.getAttribute('aria-label')).toBe('Video: clip.webm');
    });

    it('frames a video that has a picture', () => {
        create('clip.webm');
        component.onMetadata({ videoWidth: 1920, videoHeight: 1080, duration: 3 } as HTMLVideoElement);
        fixture.detectChanges();

        expect(card()).toBeNull();
    });

    it('shows an audio file as a card with its name, size and duration', () => {
        create('episode.mp3');
        expect(card()).not.toBeNull();
        expect(text('audio-card-name')).toBe('episode.mp3');
        expect(text('audio-card-size')).toBe('3 MB');
        expect(video()!.getAttribute('aria-label')).toBe('Audio: episode.mp3');

        component.onMetadata({ videoWidth: 0, videoHeight: 0, duration: 125.4 } as HTMLVideoElement);
        fixture.detectChanges();

        expect(text('audio-card-duration')).toBe('2:05');
        expect(text('audio-card-note')).toBeUndefined();
    });

    // A stream may know its length only after the metadata (Infinity until then).
    it('updates the duration when the element learns it later', () => {
        create('episode.mp3');
        component.onMetadata({ videoWidth: 0, videoHeight: 0, duration: Infinity } as HTMLVideoElement);
        fixture.detectChanges();
        expect(text('audio-card-duration')).toBeUndefined();

        Object.defineProperty(video()!, 'duration', { configurable: true, value: 61 });
        video()!.dispatchEvent(new Event('durationchange'));
        fixture.detectChanges();

        expect(text('audio-card-duration')).toBe('1:01');
    });

    // An Ogg of Vorbis has no picture, and showed an empty box above its controls. The element
    // stays: swapping it for another fetched the file again and flickered the spinner.
    it('turns into the card around the same element for a video with no picture', () => {
        create('clip.webm');
        const before = video();

        component.onMetadata({ videoWidth: 0, videoHeight: 0, duration: 5 } as HTMLVideoElement);
        fixture.detectChanges();

        expect(card()).not.toBeNull();
        expect(video()).toBe(before);
        expect(card()!.contains(before)).toBe(true);
        expect(text('audio-card-note')).toBeUndefined();
    });

    // HEVC from an iPhone, in Chrome: the sound plays and the picture does not.
    it('says why a picture container plays only its sound', () => {
        create('clip.mov');

        component.onMetadata({ videoWidth: 0, videoHeight: 0, duration: 5 } as HTMLVideoElement);
        fixture.detectChanges();

        expect(text('audio-card-note')).toContain("can't show its picture");
    });

    // A presigned link expires mid-viewing; the renewal gets a fresh one and the failure is not shown.
    it('hands a link that can expire its renewal, and tells the failure handling so', () => {
        const renew = () => of('https://signed/fresh');
        create('clip.webm', renew);

        const element = fixture.debugElement.query(By.css('video'));
        expect(element.injector.get(MediaRenewalDirective).renew).toBe(renew);
        expect(element.injector.get(MediaStateDirective).renewable).toBe(true);
    });

    it('counts play and pause as audio or video by what the file is', () => {
        create('episode.mp3');
        component.onPlay();
        expect(analytics.trackAudioPlay).toHaveBeenCalled();
        expect(analytics.trackVideoPlay).not.toHaveBeenCalled();
    });
});

describe('formatDuration', () => {
    it('reads minutes, and hours from an hour up', () => {
        expect(formatDuration(5)).toBe('0:05');
        expect(formatDuration(3725)).toBe('1:02:05');
    });

    it('says nothing for a duration it does not know', () => {
        expect(formatDuration(undefined)).toBe('');
        expect(formatDuration(Infinity)).toBe('');
        expect(formatDuration(NaN)).toBe('');
    });
});
