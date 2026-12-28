import type { MockedObject } from 'vitest';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { Subject } from 'rxjs';
import { FileDownloaderComponent } from './file-downloader.component';
import { FileDownloaderService } from './file-downloader.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('FileDownloaderComponent', () => {
    let fileDownloaderServiceSpy: MockedObject<FileDownloaderService>;

    beforeEach(() => {
        fileDownloaderServiceSpy = spyObj<FileDownloaderService>('FileDownloaderService', ['downloads']);

        TestBed.configureTestingModule({
            declarations: [FileDownloaderComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: FileDownloaderService, useValue: fileDownloaderServiceSpy },
            ],
        });
    });

    it('takes the file name and url from an emission and triggers the anchor', fakeAsync(() => {
        const downloads$ = new Subject<any>();
        fileDownloaderServiceSpy.downloads.mockReturnValue(downloads$);

        const fixture = TestBed.createComponent(FileDownloaderComponent);
        const component = fixture.componentInstance;
        // Nothing is rendered, so the real click would TypeError out of tick().
        const click = vi.spyOn(component as any, 'downloadWithAnchorElement').mockImplementation(() => undefined);

        downloads$.next({ downloadFileName: 'b.txt', downloadUrl: 'https://signed/url' });
        tick(500);

        expect(click).toHaveBeenCalledWith('https://signed/url', 'b.txt');
    }));

    // A selection's links arrive within the delay of each other; a bound href pointed
    // every click at the last one.
    it('clicks each download with its own link and name', fakeAsync(() => {
        const downloads$ = new Subject<any>();
        fileDownloaderServiceSpy.downloads.mockReturnValue(downloads$);
        const fixture = TestBed.createComponent(FileDownloaderComponent);
        const clicked: string[] = [];
        const anchor = document.createElement('a');
        anchor.click = () => clicked.push(`${anchor.download} ${anchor.href}`);
        fixture.componentInstance.anchorElementRef = { nativeElement: anchor };

        downloads$.next({ downloadFileName: 'a.txt', downloadUrl: 'https://signed/a' });
        downloads$.next({ downloadFileName: 'b.txt', downloadUrl: 'https://signed/b' });
        tick(500);

        expect(clicked).toEqual(['a.txt https://signed/a', 'b.txt https://signed/b']);
        tick(60_000);
    }));

    // The click comes half a second after the menu's: one that got out closed a menu opened since.
    it('keeps its own click from the rest of the page', fakeAsync(() => {
        const downloads$ = new Subject<any>();
        fileDownloaderServiceSpy.downloads.mockReturnValue(downloads$);
        const fixture = TestBed.createComponent(FileDownloaderComponent);
        fixture.detectChanges();
        const anchor: HTMLAnchorElement = fixture.componentInstance.anchorElementRef.nativeElement;
        const onAnchor = vi.fn((event: Event) => event.preventDefault());
        const onPage = vi.fn();
        anchor.addEventListener('click', onAnchor);
        document.addEventListener('click', onPage);

        downloads$.next({ downloadFileName: 'a.txt', downloadUrl: 'https://signed/a' });
        tick(60_500);
        document.removeEventListener('click', onPage);

        expect(onAnchor).toHaveBeenCalledTimes(1);
        expect(onPage).not.toHaveBeenCalled();
    }));

    it('revokes an object URL once the download has had time to start, and leaves a link alone', fakeAsync(() => {
        const downloads$ = new Subject<any>();
        fileDownloaderServiceSpy.downloads.mockReturnValue(downloads$);
        const fixture = TestBed.createComponent(FileDownloaderComponent);
        fixture.componentInstance.anchorElementRef = { nativeElement: document.createElement('a') };
        fixture.componentInstance.anchorElementRef.nativeElement.click = () => undefined;
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

        downloads$.next({ downloadFileName: 'a.txt', downloadUrl: 'blob:x' });
        tick(500);
        expect(revoke).not.toHaveBeenCalled();
        tick(60_000);
        expect(revoke).toHaveBeenCalledWith('blob:x');

        downloads$.next({ downloadFileName: 'b.txt', downloadUrl: 'https://signed/url' });
        tick(60_500);
        expect(revoke).toHaveBeenCalledTimes(1);
    }));
});
