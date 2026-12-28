package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.UnfinishedUploadDto;
import com.streamvessel.be.controller.dto.UnfinishedUploadPartsDto;
import com.streamvessel.be.service.storage.MultipartUploadPage;
import com.streamvessel.be.service.storage.MultipartUploadSummary;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.UploadedPart;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * The drain, its ceiling and the status mapping behind the Maintenance page's two GET endpoints.
 * The page reads 403 as no permission, 501 as a provider without the operation, and 404 or 405 as
 * a backend without the endpoints, so the mapping is the contract.
 */
@ExtendWith(MockitoExtension.class)
class S3ServiceUnfinishedUploadsTest {

    private static final String BUCKET = "bucket";
    private static final String KEY = "videos/big.mp4";
    private static final String UPLOAD_ID = "upload-id-1";

    @Mock
    private StorageGateway gateway;

    private final S3Service s3Service = new S3Service();

    // --- the drain ------------------------------------------------------------

    @Test
    void listing_followsTheMarkersUntilTheProviderSaysNotTruncated() {
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), isNull(), isNull()))
                .thenReturn(new MultipartUploadPage(
                        List.of(new MultipartUploadSummary("a.bin", "u1", new Date(0))), true, "a.bin", "u1"));
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), eq("a.bin"), eq("u1")))
                .thenReturn(new MultipartUploadPage(List.of(new MultipartUploadSummary("b.bin", "u2", null)), false));

        List<UnfinishedUploadDto> uploads = s3Service.listUnfinishedUploads(gateway, BUCKET, "");

        assertThat(uploads).extracting(UnfinishedUploadDto::key).containsExactly("a.bin", "b.bin");
        assertThat(uploads).extracting(UnfinishedUploadDto::bucket).containsOnly(BUCKET);
        assertThat(uploads.get(0).initiated()).isEqualTo("1970-01-01T00:00:00.000Z");
    }

    /** The frontend declares the field a string and sorts on it; null would throw in the table. */
    @Test
    void listing_writesAnEmptyStringForAnUploadWithNoStartTime() {
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), isNull(), isNull()))
                .thenReturn(new MultipartUploadPage(List.of(new MultipartUploadSummary("b.bin", "u2", null)), false));

        assertThat(s3Service.listUnfinishedUploads(gateway, BUCKET, "").get(0).initiated())
                .isEqualTo("");
    }

    /** A provider that says truncated and hands back no position would otherwise be asked for the
     *  first page forever. */
    @Test
    void listing_stopsOnATruncatedPageWithNoMarkers() {
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), isNull(), isNull()))
                .thenReturn(new MultipartUploadPage(List.of(new MultipartUploadSummary("a.bin", "u1", null)), true));

        assertThat(s3Service.listUnfinishedUploads(gateway, BUCKET, "")).hasSize(1);
        verify(gateway, times(1)).listMultipartUploads(eq(BUCKET), eq(""), anyInt(), any(), any());
    }

    @Test
    void listing_stopsOnATruncatedPageWhoseMarkersAreEmptyStrings() {
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), isNull(), isNull()))
                .thenReturn(new MultipartUploadPage(
                        List.of(new MultipartUploadSummary("a.bin", "u1", null)), true, "", ""));

        assertThat(s3Service.listUnfinishedUploads(gateway, BUCKET, "")).hasSize(1);
        verify(gateway, times(1)).listMultipartUploads(eq(BUCKET), eq(""), anyInt(), any(), any());
    }

    /** A provider that answers every page as truncated, with zero rows and a marker pair that never
     *  changes, would otherwise drain forever: the row ceiling never fires on an empty page. */
    @Test
    void listing_stopsAfterAHundredPagesWhenAMarkerNeverAdvances() {
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), any(), any()))
                .thenReturn(new MultipartUploadPage(List.of(), true, "k", "u"));

        assertThat(s3Service.listUnfinishedUploads(gateway, BUCKET, "")).isEmpty();
        verify(gateway, times(S3Service.MAX_UNFINISHED_UPLOAD_PAGES))
                .listMultipartUploads(eq(BUCKET), eq(""), anyInt(), any(), any());
    }

    @Test
    void listing_stopsAtTheCeiling() {
        List<MultipartUploadSummary> thousand = new ArrayList<>();
        for (int i = 0; i < 1000; i++) {
            thousand.add(new MultipartUploadSummary("k" + i, "u" + i, null));
        }
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), any(), any()))
                .thenReturn(new MultipartUploadPage(thousand, true, "k999", "u999"));

        assertThat(s3Service.listUnfinishedUploads(gateway, BUCKET, ""))
                .hasSize(S3Service.MAX_UNFINISHED_UPLOADS_LISTED);
        verify(gateway, times(10)).listMultipartUploads(eq(BUCKET), eq(""), anyInt(), any(), any());
    }

    @Test
    void listing_passesThePrefixThrough() {
        when(gateway.listMultipartUploads(eq(BUCKET), eq("team/"), anyInt(), isNull(), isNull()))
                .thenReturn(new MultipartUploadPage(List.of(), false));

        assertThat(s3Service.listUnfinishedUploads(gateway, BUCKET, "team/")).isEmpty();
    }

    // --- the status mapping ---------------------------------------------------

    @Test
    void listing_mapsAccessDeniedTo403() {
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), isNull(), isNull()))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));

        assertThatThrownBy(() -> s3Service.listUnfinishedUploads(gateway, BUCKET, ""))
                .isInstanceOfSatisfying(MultipartUploadException.class, e -> {
                    assertThat(e.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
                    assertThat(e.getS3ErrorCode()).isEqualTo("AccessDenied");
                });
    }

    /** Bad keys are no denial of this bucket: the provider's 403 goes to StorageExceptionAdvice as it is. */
    @Test
    void listing_passesBadKeysThroughUnmapped() {
        StorageException badKeys = StorageException.service("InvalidAccessKeyId", 403, "Forbidden", null);
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), isNull(), isNull()))
                .thenThrow(badKeys);

        assertThatThrownBy(() -> s3Service.listUnfinishedUploads(gateway, BUCKET, ""))
                .isSameAs(badKeys);
    }

    /** A refused key trade keeps StorageExceptionAdvice's answer, which names the role field. */
    @Test
    void listing_passesARefusedKeyTradeThroughUnmapped() {
        StorageException stsRefused =
                StorageException.service("AccessDenied", 403, "Forbidden", null).fromSts(false);
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), isNull(), isNull()))
                .thenThrow(stsRefused);

        assertThatThrownBy(() -> s3Service.listUnfinishedUploads(gateway, BUCKET, ""))
                .isSameAs(stsRefused);
    }

    @Test
    void listing_mapsACodelessDenialTo403() {
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), isNull(), isNull()))
                .thenThrow(StorageException.service(null, 403, "Forbidden", null));

        assertThatThrownBy(() -> s3Service.listUnfinishedUploads(gateway, BUCKET, ""))
                .isInstanceOfSatisfying(
                        MultipartUploadException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN));
    }

    @Test
    void listing_mapsAProviderWithoutTheOperationTo501() {
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), isNull(), isNull()))
                .thenThrow(StorageException.service(null, 501, "Not Implemented", null));

        assertThatThrownBy(() -> s3Service.listUnfinishedUploads(gateway, BUCKET, ""))
                .isInstanceOfSatisfying(MultipartUploadException.class, e -> {
                    assertThat(e.getStatusCode()).isEqualTo(HttpStatus.NOT_IMPLEMENTED);
                    assertThat(e.getS3ErrorCode()).isEqualTo("NotImplemented");
                });
    }

    @Test
    void listing_mapsAMissingBucketTo400NeverTo404() {
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), isNull(), isNull()))
                .thenThrow(StorageException.service("NoSuchBucket", 404, "The specified bucket does not exist", null));

        assertThatThrownBy(() -> s3Service.listUnfinishedUploads(gateway, BUCKET, ""))
                .isInstanceOfSatisfying(MultipartUploadException.class, e -> {
                    assertThat(e.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
                    assertThat(e.getS3ErrorCode()).isEqualTo("NoSuchBucket");
                });
    }

    /** A network fault is a failure, not a provider that lacks the operation: it stays what it is,
     *  a 500 the page shows as the bucket having failed. */
    @Test
    void listing_leavesAClientSideFailureAsItIs() {
        StorageException network = StorageException.client(false, "Connect to 127.0.0.1:1 failed", null);
        when(gateway.listMultipartUploads(eq(BUCKET), eq(""), anyInt(), isNull(), isNull()))
                .thenThrow(network);

        assertThat(catchThrowable(() -> s3Service.listUnfinishedUploads(gateway, BUCKET, "")))
                .isSameAs(network);
    }

    // --- measuring ------------------------------------------------------------

    @Test
    void measuring_sumsThePartsThatLanded() {
        when(gateway.listParts(BUCKET, KEY, UPLOAD_ID))
                .thenReturn(List.of(new UploadedPart(1, "e1", 5_000_000L), new UploadedPart(2, "e2", 1_024L)));

        UnfinishedUploadPartsDto measured = s3Service.measureUnfinishedUpload(gateway, BUCKET, KEY, UPLOAD_ID);

        assertThat(measured.partCount()).isEqualTo(2);
        assertThat(measured.bytes()).isEqualTo(5_001_024L);
    }

    @Test
    void measuring_anUploadWithNoPartsYetIsZero() {
        when(gateway.listParts(BUCKET, KEY, UPLOAD_ID)).thenReturn(List.of());

        UnfinishedUploadPartsDto measured = s3Service.measureUnfinishedUpload(gateway, BUCKET, KEY, UPLOAD_ID);

        assertThat(measured.partCount()).isZero();
        assertThat(measured.bytes()).isZero();
    }

    /** A bare 404 is how some providers answer a stale id; it must reach the page as 400, since
     *  404 means "this backend has no such endpoint". */
    @Test
    void measuring_mapsAVanishedUploadTo400NeverTo404() {
        when(gateway.listParts(BUCKET, KEY, UPLOAD_ID))
                .thenThrow(StorageException.service(null, 404, "Not Found", null));

        assertThatThrownBy(() -> s3Service.measureUnfinishedUpload(gateway, BUCKET, KEY, UPLOAD_ID))
                .isInstanceOfSatisfying(MultipartUploadException.class, e -> {
                    assertThat(e.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
                    assertThat(e.getS3ErrorCode()).isEqualTo("NoSuchUpload");
                });
    }

    @Test
    void measuring_refusesBlankCoordinatesBeforeAskingTheProvider() {
        assertThatThrownBy(() -> s3Service.measureUnfinishedUpload(gateway, BUCKET, KEY, " "))
                .isInstanceOf(ResponseStatusException.class)
                .isNotInstanceOf(MultipartUploadException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
        verifyNoInteractions(gateway);
    }
}
