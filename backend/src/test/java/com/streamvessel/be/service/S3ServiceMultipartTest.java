package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.PresignedPartDto;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Captor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * The rules that keep a multi-gigabyte upload from being wasted by a client-side variation: what a
 * caller may ask to sign, how a part ETag is normalised, and which provider errors mean "the upload
 * actually succeeded" rather than "it failed".
 */
@ExtendWith(MockitoExtension.class)
class S3ServiceMultipartTest {

    private static final String BUCKET = "bucket";
    private static final String KEY = "videos/big.mp4";
    /** Real MD5s and the ETags S3 derives from them. */
    private static final String PART_ONE = "5d41402abc4b2a76b9719d911017c592";

    private static final String PART_TWO = "7d793037a0760186574b0282f2f435e7";
    private static final String ONE_PART_OBJECT = "62109206880d38a4010a98e11243924a-1";
    private static final String TWO_PART_OBJECT = "065947336a2f2a95ba8899f3675c3be6-2";
    /** A different file, also one part. */
    private static final String SOMEONE_ELSES_ONE_PART_OBJECT = "9ba1aed56ed8d47ef759822fb2b31ba8-1";

    private static final String UPLOAD_ID = "upload-id-1";

    @Mock
    private StorageGateway gateway;

    @Captor
    private ArgumentCaptor<List<MultipartPart>> partsCaptor;

    private final S3Service s3Service = new S3Service();

    // --- presigning a window of parts ----------------------------------------

    @Test
    void presignUploadParts_signsEveryRequestedPartInOrder() {
        when(gateway.presignUploadPart(eq(BUCKET), eq(KEY), eq(UPLOAD_ID), anyInt(), anyInt()))
                .thenAnswer(call -> "https://example.test/part/" + call.getArgument(3));

        List<PresignedPartDto> parts = s3Service.presignUploadParts(
                gateway, BUCKET, KEY, UPLOAD_ID, List.of(1, 2, 3), S3Service.PART_URL_EXPIRATION_MINUTES);

        assertThat(parts).extracting(PresignedPartDto::partNumber).containsExactly(1, 2, 3);
        assertThat(parts)
                .extracting(PresignedPartDto::url)
                .containsExactly(
                        "https://example.test/part/1", "https://example.test/part/2", "https://example.test/part/3");
    }

    /** Reading a lifetime can wait on STS, so input only the caller can fix is refused first. */
    @Test
    void theWebAppsPartUrls_refuseABadPartNumberBeforeTheLifetimeIsRead() {
        assertThatThrownBy(() -> s3Service.presignUploadParts(gateway, BUCKET, KEY, UPLOAD_ID, List.of(0)))
                .isInstanceOf(ResponseStatusException.class);
        verify(gateway, never()).effectivePresignMinutes(anyInt());
    }

    @Test
    void theWebAppsPartUrls_reportTheLifetimeTheyAreSignedFor() {
        when(gateway.effectivePresignMinutes(S3Service.PART_URL_EXPIRATION_MINUTES))
                .thenReturn(42);
        when(gateway.presignUploadPart(BUCKET, KEY, UPLOAD_ID, 1, 42)).thenReturn("https://example.test/part/1");

        var parts = s3Service.presignUploadParts(gateway, BUCKET, KEY, UPLOAD_ID, List.of(1));

        assertThat(parts.expiresInMinutes()).isEqualTo(42);
        assertThat(parts.parts()).extracting(PresignedPartDto::url).containsExactly("https://example.test/part/1");
    }

    @Test
    void presignUploadParts_beyondTheWindowCap_isRejected() {
        List<Integer> tooMany = IntStream.rangeClosed(1, 101).boxed().toList();

        assertThatThrownBy(() -> s3Service.presignUploadParts(
                        gateway, BUCKET, KEY, UPLOAD_ID, tooMany, S3Service.PART_URL_EXPIRATION_MINUTES))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
    }

    @Test
    void presignUploadParts_withAPartNumberOutsideTheS3Range_isRejected() {
        assertThatThrownBy(() -> s3Service.presignUploadParts(
                        gateway, BUCKET, KEY, UPLOAD_ID, List.of(10_001), S3Service.PART_URL_EXPIRATION_MINUTES))
                .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> s3Service.presignUploadParts(
                        gateway, BUCKET, KEY, UPLOAD_ID, List.of(0), S3Service.PART_URL_EXPIRATION_MINUTES))
                .isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void presignUploadParts_withNoPartNumbers_isRejected() {
        assertThatThrownBy(() -> s3Service.presignUploadParts(
                        gateway, BUCKET, KEY, UPLOAD_ID, List.of(), S3Service.PART_URL_EXPIRATION_MINUTES))
                .isInstanceOf(ResponseStatusException.class);
    }

    /** `@RequestParam String uploadId` accepts "uploadId=" — without this guard a blank id would be
     *  signed into a whole window of useless URLs before S3 ever sees it. */
    @Test
    void presignUploadParts_withABlankUploadId_isRejected() {
        assertThatThrownBy(() -> s3Service.presignUploadParts(
                        gateway, BUCKET, KEY, "  ", List.of(1), S3Service.PART_URL_EXPIRATION_MINUTES))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
        verify(gateway, never()).presignUploadPart(anyString(), anyString(), anyString(), anyInt(), anyInt());
    }

    /** A duplicate is an easy front-end retry bug; caught here it costs a 400, caught by S3 it
     *  costs the whole upload. */
    @Test
    void presignUploadParts_withADuplicatePartNumber_isRejected() {
        assertThatThrownBy(() -> s3Service.presignUploadParts(
                        gateway, BUCKET, KEY, UPLOAD_ID, List.of(1, 2, 2), S3Service.PART_URL_EXPIRATION_MINUTES))
                .isInstanceOf(ResponseStatusException.class);
    }

    // --- completing ----------------------------------------------------------

    @Test
    void completeMultipartUpload_sortsPartsAscendingBeforeDelegating() {
        headReturns(1024L);

        s3Service.completeMultipartUpload(
                gateway,
                BUCKET,
                KEY,
                UPLOAD_ID,
                List.of(new MultipartPart(3, "\"c\""), new MultipartPart(1, "\"a\""), new MultipartPart(2, "\"b\"")));

        verify(gateway).completeMultipartUpload(eq(BUCKET), eq(KEY), eq(UPLOAD_ID), partsCaptor.capture());
        assertThat(partsCaptor.getValue()).extracting(MultipartPart::partNumber).containsExactly(1, 2, 3);
    }

    /** fetch() returns the raw header, quotes included, and an intermediary may weaken it. A
     *  mismatch surfaces as InvalidPart only after the whole file has been uploaded. Covers plain,
     *  quoted, weak-and-quoted, weak-and-unquoted, and the degenerate single-quote-character input. */
    @Test
    void completeMultipartUpload_normalisesETagQuotingAndWeakness() {
        headReturns(1024L);

        s3Service.completeMultipartUpload(
                gateway,
                BUCKET,
                KEY,
                UPLOAD_ID,
                List.of(
                        new MultipartPart(1, "abc"),
                        new MultipartPart(2, "\"def\""),
                        new MultipartPart(3, "W/\"ghi\""),
                        new MultipartPart(4, "W/jkl"),
                        new MultipartPart(5, "\"")));

        verify(gateway).completeMultipartUpload(eq(BUCKET), eq(KEY), eq(UPLOAD_ID), partsCaptor.capture());
        assertThat(partsCaptor.getValue())
                .extracting(MultipartPart::eTag)
                .containsExactly("\"abc\"", "\"def\"", "\"ghi\"", "\"jkl\"", "\"\"");
    }

    @Test
    void completeMultipartUpload_returnsTheObjectBriefWithTheHeadSize() {
        headReturns(21_474_836_480L);

        S3ObjectBrief brief = s3Service.completeMultipartUpload(
                gateway, BUCKET, KEY, UPLOAD_ID, List.of(new MultipartPart(1, "\"a\"")));

        assertThat(brief.getBucket()).isEqualTo(BUCKET);
        assertThat(brief.getKey()).isEqualTo(KEY);
        assertThat(brief.getSize()).isEqualTo(21_474_836_480L);
    }

    /** The upload has already succeeded by the time we HEAD; a failing HEAD must not turn it into
     *  an error the front end reports as a failed upload. */
    @Test
    void completeMultipartUpload_whenTheHeadFails_stillReportsSuccessWithNoSize() {
        when(gateway.getObjectMetadata(BUCKET, KEY)).thenThrow(serviceError("AccessDenied", 403));

        S3ObjectBrief brief = s3Service.completeMultipartUpload(
                gateway, BUCKET, KEY, UPLOAD_ID, List.of(new MultipartPart(1, "\"a\"")));

        assertThat(brief.getKey()).isEqualTo(KEY);
        assertThat(brief.getSize()).isNull();
    }

    /**
     * S3 answers 200 early and can take minutes to finalize, so a lost response leads the front end
     * to retry — and the second call gets NoSuchUpload because the id is consumed. Reporting 404
     * there would fail an upload that actually succeeded, and per the abort contract the front end
     * would then delete it.
     */
    @Test
    void completeMultipartUpload_retriedAfterItAlreadySucceeded_reportsSuccess() {
        doThrow(serviceError("NoSuchUpload", 404))
                .when(gateway)
                .completeMultipartUpload(eq(BUCKET), eq(KEY), eq(UPLOAD_ID), any());
        headReturns(1024L, quoted(ONE_PART_OBJECT));

        S3ObjectBrief brief = s3Service.completeMultipartUpload(
                gateway, BUCKET, KEY, UPLOAD_ID, List.of(new MultipartPart(1, quoted(PART_ONE))));

        assertThat(brief.getKey()).isEqualTo(KEY);
    }

    /** A one-part object at the key that came from a different file must not read as this
     *  upload's own result. */
    @Test
    void completeMultipartUpload_whenAnUnrelatedObjectHasTheSamePartCount_isNotReportedAsSuccess() {
        doThrow(serviceError("NoSuchUpload", 404))
                .when(gateway)
                .completeMultipartUpload(eq(BUCKET), eq(KEY), eq(UPLOAD_ID), any());
        headReturns(1024L, quoted(SOMEONE_ELSES_ONE_PART_OBJECT));

        assertThatThrownBy(() -> s3Service.completeMultipartUpload(
                        gateway, BUCKET, KEY, UPLOAD_ID, List.of(new MultipartPart(1, quoted(PART_ONE)))))
                .isInstanceOfSatisfying(ResponseStatusException.class, e -> {
                    assertThat(e.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
                    assertThat(e.getReason()).contains("not the one it would have produced");
                });
    }

    @Test
    void completeMultipartUpload_whenTheETagCannotBeChecked_isNotReportedAsSuccess() {
        doThrow(serviceError("NoSuchUpload", 404))
                .when(gateway)
                .completeMultipartUpload(eq(BUCKET), eq(KEY), eq(UPLOAD_ID), any());
        headReturns(1024L, "\"not-an-md5-at-all-1\"");

        assertThatThrownBy(() -> s3Service.completeMultipartUpload(
                        gateway, BUCKET, KEY, UPLOAD_ID, List.of(new MultipartPart(1, quoted(PART_ONE)))))
                .isInstanceOf(ResponseStatusException.class);
    }

    /** The service sorts by part number before computing anything. */
    @Test
    void completeMultipartUpload_retriedOnATwoPartUpload_matchesOnThePartsOnceOrdered() {
        doThrow(serviceError("NoSuchUpload", 404))
                .when(gateway)
                .completeMultipartUpload(eq(BUCKET), eq(KEY), eq(UPLOAD_ID), any());
        headReturns(2048L, quoted(TWO_PART_OBJECT));

        S3ObjectBrief brief = s3Service.completeMultipartUpload(
                gateway,
                BUCKET,
                KEY,
                UPLOAD_ID,
                List.of(new MultipartPart(2, quoted(PART_TWO)), new MultipartPart(1, quoted(PART_ONE))));

        assertThat(brief.getKey()).isEqualTo(KEY);
        assertThat(brief.getSize()).isEqualTo(2048L);
    }

    /**
     * A completed upload reports the caller's level like any other brief. Clients gate their
     * actions on this field, so leaving it null made a freshly uploaded multi-gigabyte object look
     * untouchable until the listing was refreshed — on both the plain path and the retry-after-
     * success one, which is the path a slow finalize actually takes.
     */
    @Test
    void completeMultipartUpload_reportsThePermissionAtTheKey() {
        when(gateway.permissionAt(BUCKET, KEY)).thenReturn(SharePermission.WRITE);
        headReturns(1024L);

        assertThat(s3Service
                        .completeMultipartUpload(
                                gateway, BUCKET, KEY, UPLOAD_ID, List.of(new MultipartPart(1, "\"a\"")))
                        .getPermission())
                .isEqualTo(SharePermission.WRITE);
    }

    @Test
    void completeMultipartUpload_retriedAfterItAlreadySucceeded_reportsThePermissionToo() {
        doThrow(serviceError("NoSuchUpload", 404))
                .when(gateway)
                .completeMultipartUpload(eq(BUCKET), eq(KEY), eq(UPLOAD_ID), any());
        when(gateway.permissionAt(BUCKET, KEY)).thenReturn(SharePermission.FULL);
        headReturns(1024L, quoted(ONE_PART_OBJECT));

        assertThat(s3Service
                        .completeMultipartUpload(
                                gateway, BUCKET, KEY, UPLOAD_ID, List.of(new MultipartPart(1, quoted(PART_ONE))))
                        .getPermission())
                .isEqualTo(SharePermission.FULL);
    }

    @Test
    void completeMultipartUpload_withAnUnknownUploadIdAndNoObject_is404() {
        doThrow(serviceError("NoSuchUpload", 404))
                .when(gateway)
                .completeMultipartUpload(eq(BUCKET), eq(KEY), eq(UPLOAD_ID), any());
        when(gateway.getObjectMetadata(BUCKET, KEY)).thenThrow(serviceError("NoSuchKey", 404));

        assertThatThrownBy(() -> s3Service.completeMultipartUpload(
                        gateway, BUCKET, KEY, UPLOAD_ID, List.of(new MultipartPart(1, "\"a\""))))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
    }

    /** A credential with PutObject but not HeadObject makes the HEAD itself fail. That must still
     *  resolve to the 404 NoSuchUpload otherwise produces, not escape as a 500. */
    @Test
    void completeMultipartUpload_withAnUnknownUploadIdAndAFailingExistenceCheck_is404NotServerError() {
        doThrow(serviceError("NoSuchUpload", 404))
                .when(gateway)
                .completeMultipartUpload(eq(BUCKET), eq(KEY), eq(UPLOAD_ID), any());
        when(gateway.getObjectMetadata(BUCKET, KEY))
                .thenThrow(new RuntimeException("403 Forbidden: missing s3:HeadObject"));

        Throwable thrown = catchThrowable(() -> s3Service.completeMultipartUpload(
                gateway, BUCKET, KEY, UPLOAD_ID, List.of(new MultipartPart(1, "\"a\""))));

        assertThat(thrown).isInstanceOf(ResponseStatusException.class);
        assertThat(((ResponseStatusException) thrown).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    /** The 5 MiB floor is the one S3 rule the backend cannot enforce (it never sees the bytes), so
     *  this is the most likely field error and must arrive as an actionable 400 — with the S3 error
     *  code attached (design §8), since it's the front end's only way to tell this apart from
     *  InvalidPart: one is worth retrying, the other never will be. */
    @Test
    void completeMultipartUpload_withAnUndersizedPart_is400WithTheS3ErrorCode() {
        assertClientPartErrorMapsTo("EntityTooSmall");
    }

    @Test
    void completeMultipartUpload_withAMismatchedPartETag_is400WithTheS3ErrorCode() {
        assertClientPartErrorMapsTo("InvalidPart");
    }

    @Test
    void completeMultipartUpload_withPartsOutOfOrder_is400WithTheS3ErrorCode() {
        assertClientPartErrorMapsTo("InvalidPartOrder");
    }

    /** Asserts the thrown exception is still a {@link ResponseStatusException} BAD_REQUEST (so
     *  removing the dedicated handler would degrade gracefully) and, being the concrete
     *  {@link MultipartUploadException}, also carries the S3 error code the front end needs. */
    private void assertClientPartErrorMapsTo(String s3ErrorCode) {
        doThrow(serviceError(s3ErrorCode, 400))
                .when(gateway)
                .completeMultipartUpload(eq(BUCKET), eq(KEY), eq(UPLOAD_ID), any());

        Throwable thrown = catchThrowable(() -> s3Service.completeMultipartUpload(
                gateway, BUCKET, KEY, UPLOAD_ID, List.of(new MultipartPart(1, "\"a\""))));

        assertThat(thrown).isInstanceOf(ResponseStatusException.class);
        assertThat(((ResponseStatusException) thrown).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(thrown).isInstanceOf(MultipartUploadException.class);
        assertThat(((MultipartUploadException) thrown).getS3ErrorCode()).isEqualTo(s3ErrorCode);
    }

    @Test
    void completeMultipartUpload_withNoParts_isRejected() {
        assertThatThrownBy(() -> s3Service.completeMultipartUpload(gateway, BUCKET, KEY, UPLOAD_ID, List.of()))
                .isInstanceOf(ResponseStatusException.class);
        verify(gateway, never()).completeMultipartUpload(anyString(), anyString(), anyString(), any());
    }

    /** A JSON body escapes both Tomcat's maxPostSize and the multipart size cap, so an unbounded
     *  manifest would be a cheap way to pressure a 512MB instance. */
    @Test
    void completeMultipartUpload_withMorePartsThanS3Allows_isRejected() {
        List<MultipartPart> tooMany = IntStream.rangeClosed(1, 10_001)
                .mapToObj(n -> new MultipartPart(n, "\"e" + n + "\""))
                .toList();

        assertThatThrownBy(() -> s3Service.completeMultipartUpload(gateway, BUCKET, KEY, UPLOAD_ID, tooMany))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
        verify(gateway, never()).completeMultipartUpload(anyString(), anyString(), anyString(), any());
    }

    @Test
    void completeMultipartUpload_withDuplicatePartNumbers_isRejected() {
        assertThatThrownBy(() -> s3Service.completeMultipartUpload(
                        gateway,
                        BUCKET,
                        KEY,
                        UPLOAD_ID,
                        List.of(new MultipartPart(1, "\"a\""), new MultipartPart(1, "\"b\""))))
                .isInstanceOf(ResponseStatusException.class);
    }

    /**
     * The retry lands on a key that already held an object — the very object this upload was
     * replacing — whose parts were aborted or expired. Answering 200 here reports the *old* file's
     * size and last-modified as the new upload's result, so the user is told a replace succeeded
     * while the bytes they sent were discarded. A single-PUT object carries no "-N" suffix, which
     * is what separates it from this upload's own result.
     */
    @Test
    void completeMultipartUpload_retriedWhenTheKeyStillHoldsTheObjectItWouldHaveReplaced_is404() {
        doThrow(serviceError("NoSuchUpload", 404))
                .when(gateway)
                .completeMultipartUpload(eq(BUCKET), eq(KEY), eq(UPLOAD_ID), any());
        headReturns(512L, "\"9a0364b9e99bb480dd25e1f0284c8555\"");

        assertThatThrownBy(() -> s3Service.completeMultipartUpload(
                        gateway, BUCKET, KEY, UPLOAD_ID, List.of(new MultipartPart(1, "\"a\""))))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
    }

    /** Same trap, but the key holds an older multipart object. */
    @Test
    void completeMultipartUpload_retriedWhenTheKeyHoldsAMultipartObjectOfADifferentPartCount_is404() {
        doThrow(serviceError("NoSuchUpload", 404))
                .when(gateway)
                .completeMultipartUpload(eq(BUCKET), eq(KEY), eq(UPLOAD_ID), any());
        headReturns(512L, "\"9a0364b9e99bb480dd25e1f0284c8555-7\"");

        assertThatThrownBy(() -> s3Service.completeMultipartUpload(
                        gateway,
                        BUCKET,
                        KEY,
                        UPLOAD_ID,
                        List.of(new MultipartPart(1, quoted(PART_ONE)), new MultipartPart(2, quoted(PART_TWO)))))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
    }

    // --- aborting ------------------------------------------------------------

    /** The front end fires abort from both an explicit cancel and beforeunload, which can race. */
    @Test
    void abortMultipartUpload_whenTheUploadIsAlreadyGone_succeedsAnyway() {
        doThrow(serviceError("NoSuchUpload", 404)).when(gateway).abortMultipartUpload(BUCKET, KEY, UPLOAD_ID);

        s3Service.abortMultipartUpload(gateway, BUCKET, KEY, UPLOAD_ID);
    }

    /** Some providers answer a stale uploadId with a bare 404 and no NoSuchUpload code. That is
     *  still the desired end state, so abort (unlike complete, where a bare 404 can also mean
     *  NoSuchBucket) must treat it as idempotent rather than 500 a beforeunload-fired abort. */
    @Test
    void abortMultipartUpload_whenTheProviderAnswers404WithoutTheNoSuchUploadCode_succeedsAnyway() {
        doThrow(serviceError("NotFound", 404)).when(gateway).abortMultipartUpload(BUCKET, KEY, UPLOAD_ID);

        s3Service.abortMultipartUpload(gateway, BUCKET, KEY, UPLOAD_ID);
    }

    /**
     * A 404 that names its cause is not the already-gone case. Swallowing NoSuchBucket answers 204
     * to the one call whose whole purpose is stopping the charges on parts that were never reached,
     * so the front end reports the cleanup it never got.
     */
    @Test
    void abortMultipartUpload_whenTheBucketDoesNotExist_surfaces() {
        doThrow(serviceError("NoSuchBucket", 404)).when(gateway).abortMultipartUpload(BUCKET, KEY, UPLOAD_ID);

        assertThatThrownBy(() -> s3Service.abortMultipartUpload(gateway, BUCKET, KEY, UPLOAD_ID))
                .isInstanceOf(StorageException.class);
    }

    @Test
    void abortMultipartUpload_onAGenuineFailure_surfaces() {
        doThrow(serviceError("AccessDenied", 403)).when(gateway).abortMultipartUpload(BUCKET, KEY, UPLOAD_ID);

        assertThatThrownBy(() -> s3Service.abortMultipartUpload(gateway, BUCKET, KEY, UPLOAD_ID))
                .isInstanceOf(StorageException.class);
    }

    // --- helpers -------------------------------------------------------------

    private void headReturns(long contentLength) {
        headReturns(contentLength, "\"d41d8cd98f00b204e9800998ecf8427e-1\"");
    }

    private void headReturns(long contentLength, String eTag) {
        when(gateway.getObjectMetadata(BUCKET, KEY))
                .thenReturn(new ObjectMeta(
                        Map.of("Content-Length", contentLength, "Last-Modified", new Date(), "ETag", eTag),
                        Map.of(),
                        null));
    }

    private static StorageException serviceError(String code, int status) {
        return StorageException.service(code, status, code, null);
    }

    /** S3 quotes an ETag in the header, and the SDK keeps the quotes. */
    private static String quoted(String eTag) {
        return "\"" + eTag + "\"";
    }
}
