package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.WrittenObjectDto;
import com.streamvessel.be.service.storage.IfMatchCheck;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ProviderCapabilities;
import com.streamvessel.be.service.storage.ProviderCapabilities.Provider;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.web.server.ResponseStatusException;

class S3ServiceSaveObjectTest {

    private static final ProviderCapabilities AWS = ProviderCapabilities.of(Provider.AWS);
    private static final ProviderCapabilities S3_COMPATIBLE = ProviderCapabilities.of(Provider.S3_COMPATIBLE);

    private final StorageGateway gateway = mock(StorageGateway.class);
    private final S3Service s3Service = new S3Service();

    @BeforeEach
    void onAws() {
        when(gateway.capabilities()).thenReturn(AWS);
    }

    @Test
    void saveObjectFromBytesPutsTheContentWithItsExactLength() {
        byte[] content = "hello mcp".getBytes(StandardCharsets.UTF_8);

        WrittenObjectDto brief = s3Service.saveObject(gateway, "bucket", "notes/a.txt", content, "text/plain", null);

        ArgumentCaptor<InputStream> body = ArgumentCaptor.forClass(InputStream.class);
        ArgumentCaptor<ObjectAttributes> attributes = ArgumentCaptor.forClass(ObjectAttributes.class);
        verify(gateway)
                .putObject(
                        eq("bucket"),
                        eq("notes/a.txt"),
                        body.capture(),
                        attributes.capture(),
                        eq((long) content.length),
                        isNull());
        assertThat(attributes.getValue().contentType()).isEqualTo("text/plain");
        assertThat(brief.key()).isEqualTo("notes/a.txt");
        assertThat(brief.size()).isEqualTo(content.length);
    }

    /** Refused as a 400 the user can act on, rather than failing inside the SDK as a server fault. */
    @Test
    void anUploadWhoseContentTypeNoHeaderCanCarryIsABadRequest() {
        var file = new MockMultipartFile("file", "a.txt", "text/plain\u0007", new byte[] {1});

        assertThatThrownBy(() -> s3Service.saveObject(gateway, "bucket", "a.txt", file, null))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST))
                .hasMessageContaining("contentType contains a character an HTTP header cannot carry");

        verify(gateway, never())
                .putObject(any(), any(), any(InputStream.class), any(ObjectAttributes.class), anyLong(), any());
    }

    /** The byte path, which MCP write_object takes, is held to the same rule. */
    @Test
    void bytesWhoseContentTypeNoHeaderCanCarryAreABadRequest() {
        assertThatThrownBy(() -> s3Service.saveObject(gateway, "bucket", "a.txt", new byte[] {1}, "text/\u65e5", null))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST));

        verify(gateway, never())
                .putObject(any(), any(), any(InputStream.class), any(ObjectAttributes.class), anyLong(), any());
    }

    /** The upload stream is closed whatever the gateway does with it: a large part is a temp file. */
    @Test
    void theUploadStreamIsClosed() {
        AtomicBoolean closed = new AtomicBoolean();
        var file = new MockMultipartFile("file", "a.txt", "text/plain", new byte[] {1}) {
            @Override
            public InputStream getInputStream() {
                return new ByteArrayInputStream(new byte[] {1}) {
                    @Override
                    public void close() {
                        closed.set(true);
                    }
                };
            }
        };

        s3Service.saveObject(gateway, "bucket", "a.txt", file, null);

        assertThat(closed).isTrue();
    }

    /** The ETag the provider answered is what the editor sends as If-Match on its next save. */
    @Test
    void theAnswerCarriesTheETagOfTheRevisionWritten() {
        when(gateway.putObject(any(), any(), any(InputStream.class), any(), anyLong(), any()))
                .thenReturn("\"v2\"");
        var file = new MockMultipartFile("file", "a.txt", "text/plain", new byte[] {1});

        assertThat(s3Service
                        .saveObject(gateway, "bucket", "a.txt", file, "\"v1\"")
                        .etag())
                .isEqualTo("\"v2\"");
        assertThat(s3Service
                        .saveObject(gateway, "bucket", "a.txt", new byte[] {1}, "text/plain", null)
                        .etag())
                .isEqualTo("\"v2\"");
    }

    @Test
    void aLostIfMatchIsAWriteConflict() {
        StorageException stale = StorageException.service("PreconditionFailed", 412, "condition failed", null);
        when(gateway.putObject(any(), any(), any(InputStream.class), any(), anyLong(), eq("\"old\"")))
                .thenThrow(stale);

        assertThatThrownBy(() -> s3Service.saveObject(gateway, "bucket", "a.txt", new byte[] {1}, null, "\"old\""))
                .isInstanceOfSatisfying(
                        WriteConflictException.class,
                        e -> assertThat(e.getStorageFailure()).containsSame(stale));
    }

    /** Without If-Match a 412 is no conflict of the caller's making and stays the storage failure. */
    @Test
    void a412WithoutIfMatchStaysAStorageFailure() {
        when(gateway.putObject(any(), any(), any(InputStream.class), any(), anyLong(), isNull()))
                .thenThrow(StorageException.service("PreconditionFailed", 412, "condition failed", null));

        assertThatThrownBy(() -> s3Service.saveObject(gateway, "bucket", "a.txt", new byte[] {1}, null, null))
                .isInstanceOf(StorageException.class);
    }

    /** The editor's If-Match reaches the gateway; a blank header is no condition. */
    @Test
    void theETagToMatchReachesTheGateway() {
        var file = new MockMultipartFile("file", "a.txt", "text/plain", new byte[] {1});

        s3Service.saveObject(gateway, "bucket", "a.txt", file, "\"abc\"");
        s3Service.saveObject(gateway, "bucket", "b.txt", file, " ");

        verify(gateway).putObject(eq("bucket"), eq("a.txt"), any(InputStream.class), any(), eq(1L), eq("\"abc\""));
        verify(gateway).putObject(eq("bucket"), eq("b.txt"), any(InputStream.class), any(), eq(1L), isNull());
    }

    /** A file under one part and one over it used to differ here: one sent an empty Content-Type, one none. */
    @Test
    void aBlankContentTypeIsLeftUnset() {
        var file = new MockMultipartFile("file", "a.txt", " ", new byte[] {1});

        s3Service.saveObject(gateway, "bucket", "a.txt", file, null);

        ArgumentCaptor<ObjectAttributes> attributes = ArgumentCaptor.forClass(ObjectAttributes.class);
        verify(gateway)
                .putObject(eq("bucket"), eq("a.txt"), any(InputStream.class), attributes.capture(), eq(1L), isNull());
        assertThat(attributes.getValue().contentType()).isNull();
    }

    /** A provider that holds If-Match itself needs no read first, and the answer says so. */
    @Test
    void onAProviderThatHonoursIfMatchTheConditionIsLeftToIt() {
        WrittenObjectDto written = s3Service.saveObject(gateway, "bucket", "a.txt", new byte[] {1}, null, "\"v1\"");

        assertThat(written.ifMatchCheck()).isEqualTo(IfMatchCheck.CHECKED_BY_PROVIDER);
        verify(gateway, never()).getObjectMetadata(any(), any());
    }

    @Test
    void aWriteWithoutIfMatchReportsNoCheck() {
        when(gateway.capabilities()).thenReturn(S3_COMPATIBLE);
        WrittenObjectDto written = s3Service.saveObject(gateway, "bucket", "a.txt", new byte[] {1}, null, null);

        assertThat(written.ifMatchCheck()).isNull();
        verify(gateway, never()).getObjectMetadata(any(), any());
    }

    /** Elsewhere the ETag is compared first, and the header still goes out for a provider that does honour it. */
    @Test
    void onAnyOtherProviderTheRevisionIsComparedBeforeWriting() {
        when(gateway.capabilities()).thenReturn(S3_COMPATIBLE);
        when(gateway.getObjectMetadata("bucket", "a.txt")).thenReturn(withETag("\"v1\""));

        WrittenObjectDto written = s3Service.saveObject(gateway, "bucket", "a.txt", new byte[] {1}, null, "\"v1\"");

        assertThat(written.ifMatchCheck()).isEqualTo(IfMatchCheck.CHECKED_BEFORE_WRITE);
        verify(gateway).putObject(eq("bucket"), eq("a.txt"), any(InputStream.class), any(), eq(1L), eq("\"v1\""));
    }

    /** The case the issue is about: a provider that would ignore If-Match never gets the stale write. */
    @Test
    void aRevisionThatChangedIsAConflictAndNothingIsWritten() {
        when(gateway.capabilities()).thenReturn(S3_COMPATIBLE);
        when(gateway.getObjectMetadata("bucket", "a.txt")).thenReturn(withETag("\"v2\""));

        assertThatThrownBy(() -> s3Service.saveObject(gateway, "bucket", "a.txt", new byte[] {1}, null, "\"v1\""))
                .isInstanceOfSatisfying(
                        WriteConflictException.class,
                        e -> assertThat(e.getStorageFailure()).isEmpty());
        verify(gateway, never())
                .putObject(any(), any(), any(InputStream.class), any(ObjectAttributes.class), anyLong(), any());
    }

    /** As AWS answers If-Match on a missing key: the provider's 404, so MCP can say it no longer exists. */
    @Test
    void aDeletedObjectFailsTheComparisonAsTheProviders404() {
        when(gateway.capabilities()).thenReturn(S3_COMPATIBLE);
        StorageException missing = StorageException.service("NoSuchKey", 404, "not found", null);
        when(gateway.getObjectMetadata("bucket", "a.txt")).thenThrow(missing);

        assertThatThrownBy(() -> s3Service.saveObject(gateway, "bucket", "a.txt", new byte[] {1}, null, "\"v1\""))
                .isSameAs(missing);
        verify(gateway, never())
                .putObject(any(), any(), any(InputStream.class), any(ObjectAttributes.class), anyLong(), any());
    }

    /** Without the listing, the agent would be told to write without ifMatch to a bucket that is gone. */
    @Test
    void aMissingBucketIsReportedAsTheBucketNotAsADeletedObject() {
        when(gateway.capabilities()).thenReturn(S3_COMPATIBLE);
        when(gateway.getObjectMetadata("bucket", "a.txt"))
                .thenThrow(StorageException.service(null, 404, "Not Found", null));
        StorageException noBucket = StorageException.service("NoSuchBucket", 404, "no bucket", null);
        when(gateway.listPage("bucket", "a.txt", null, 1, null)).thenThrow(noBucket);

        assertThatThrownBy(() -> s3Service.saveObject(gateway, "bucket", "a.txt", new byte[] {1}, null, "\"v1\""))
                .isSameAs(noBucket);
    }

    @Test
    void revisionsCompareInAnyCaseAndAcrossAnIfMatchList() {
        assertThat(S3Service.sameRevision("\"ABC\"", "\"abc\"")).isTrue();
        assertThat(S3Service.sameRevision("\"v1\", \"v2\"", "\"v2\"")).isTrue();
        assertThat(S3Service.sameRevision("\"v1\", \"v2\"", "\"v3\"")).isFalse();
        assertThat(S3Service.sameRevision("*", null)).isTrue();
    }

    @Test
    void revisionsCompareAsHttpComparesETags() {
        assertThat(S3Service.sameRevision("\"abc\"", "\"abc\"")).isTrue();
        assertThat(S3Service.sameRevision("abc", "\"abc\"")).isTrue();
        // Strong comparison: a weak validator cannot show the bytes are unchanged.
        assertThat(S3Service.sameRevision("W/\"abc\"", "\"abc\"")).isFalse();
        assertThat(S3Service.sameRevision("\"abc\"", "W/\"abc\"")).isFalse();
        assertThat(S3Service.sameRevision("*", "\"abc\"")).isTrue();
        assertThat(S3Service.sameRevision("\"abc\"", "\"abd\"")).isFalse();
        assertThat(S3Service.sameRevision("\"abc\"", null)).isFalse();
    }

    private static ObjectMeta withETag(String etag) {
        return new ObjectMeta(Map.of("ETag", etag), Map.of(), null);
    }
}
