package com.streamvessel.be.service;

import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.ArgumentMatchers.startsWith;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import com.streamvessel.be.service.storage.StorageGateway;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

class S3ServiceTabLinkTest {

    private final StorageGateway gateway = mock(StorageGateway.class);
    private final S3Service s3Service = new S3Service();

    @ParameterizedTest
    @CsvSource(
            delimiter = '|',
            value = {
                "photos/a.JPG | image/jpeg",
                "scan.jpe | image/jpeg",
                "a.png | image/png",
                "x.webp | image/webp",
                "clip.mp4 | video/mp4",
                "song.mp3 | audio/mpeg",
                "doc.pdf | application/pdf",
                "notes.txt | text/plain; charset=utf-8",
                "app.log | text/plain; charset=utf-8",
            })
    void showsAPassiveFileInlineAsTheTypeItsNameSays(String key, String type) {
        s3Service.getInternalTabLink(gateway, "b", key, 180);

        verify(gateway).presignGet(eq("b"), eq(key), anyInt(), startsWith("inline"), eq(type));
    }

    // Opened inline, these would run their scripts on the bucket's origin.
    @ParameterizedTest
    // The rest: formats a tab cannot render (index.ts reads as an MPEG stream elsewhere, .psd and
    // .tif as images) would open as broken players rather than downloading.
    @ValueSource(
            strings = {
                "page.html",
                "icon.svg",
                "feed.xml",
                "app.js",
                "no-extension",
                ".png",
                "src/index.ts",
                "design.psd",
                "scan.tif",
                "list.m3u"
            })
    void leavesAnythingElseAnAttachment(String key) {
        s3Service.getInternalTabLink(gateway, "b", key, 180);

        verify(gateway).presignGet(eq("b"), eq(key), anyInt(), startsWith("attachment"), isNull());
    }
}
