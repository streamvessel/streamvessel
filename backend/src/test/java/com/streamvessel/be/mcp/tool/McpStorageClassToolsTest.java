package com.streamvessel.be.mcp.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.McpTestSecurityContext;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpStorageClassChange;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.model.StorageClassReading;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.security.core.context.SecurityContextHolder;

class McpStorageClassToolsTest {

    private final S3Service s3Service = mock(S3Service.class);
    private final UserService userService = mock(UserService.class);
    private final ConnectionShareService connectionShareService = mock(ConnectionShareService.class);
    private final S3ClientProvider s3ClientProvider = mock(S3ClientProvider.class);
    private final StorageGateway gateway = mock(StorageGateway.class);
    private final McpStorageClassTools tools = new McpStorageClassTools(
            new McpCallContext(userService, connectionShareService, s3ClientProvider), s3Service);
    private final UUID connectionId = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        McpTestAccess.asOwner(userService, connectionShareService, 1L, new S3ConnectionEntity());
        when(s3ClientProvider.getStorageGateway(any(ConnectionAccess.class), any(Grant.class), anySet(), any()))
                .thenReturn(gateway);
        McpTestSecurityContext.authenticate(1L, McpScope.FULL);
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void aClassReadFromTheListingSaysSo() {
        when(s3Service.readStorageClass(gateway, "b", "a.txt")).thenReturn(reading("STANDARD", "BUCKET_LISTING"));

        var result = tools.getStorageClass(connectionId, "b", "a.txt");

        assertThat(result.storageClass()).isEqualTo("STANDARD");
        assertThat(result.reportedBy()).isEqualTo("BUCKET_LISTING");
        assertThat(result.note()).contains("listing");
    }

    /** No class anywhere is an answer with its reason, never an error or a guessed STANDARD. */
    @Test
    void aClassNoOneReportsIsAnAnswerThatSaysWhy() {
        when(s3Service.readStorageClass(gateway, "b", "a.txt")).thenReturn(reading(null, "NOT_REPORTED"));

        var result = tools.getStorageClass(connectionId, "b", "a.txt");

        assertThat(result.storageClass()).isNull();
        assertThat(result.reportedBy()).isEqualTo("NOT_REPORTED");
        assertThat(result.note()).isEqualTo(McpStorageClassTools.NOT_REPORTED_NOTE);
    }

    @Test
    void anAzureBlobsAccessTierIsReadAndNotChanged() {
        S3ConnectionEntity azure = new S3ConnectionEntity();
        azure.setConnector(Connector.AZURE);
        McpTestAccess.asOwner(userService, connectionShareService, 1L, azure);
        when(s3Service.readStorageClass(gateway, "b", "a.txt")).thenReturn(reading("Cool", "OBJECT_HEADERS"));

        assertThat(tools.getStorageClass(connectionId, "b", "a.txt").storageClass())
                .isEqualTo("Cool");
        assertThatThrownBy(() -> tools.setStorageClass(connectionId, "b", "a.txt", "Archive"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("access tier")
                .hasMessageContaining("Nothing was changed");
        verify(s3Service, never()).changeStorageClass(any(), any(), any(), any(), any());
    }

    @Test
    void aFolderHasNoStorageClass() {
        assertThatThrownBy(() -> tools.getStorageClass(connectionId, "b", "logs/"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("folder");
    }

    @Test
    void changingNeedsReplaceAndDelete() {
        McpTestSecurityContext.authenticate(1L, McpScope.WRITE);

        assertThatThrownBy(() -> tools.setStorageClass(connectionId, "b", "a.txt", "STANDARD_IA"))
                .isInstanceOf(McpToolException.class);

        verify(s3Service, never()).changeStorageClass(any(), any(), any(), any(), any());
    }

    /** Sent as spelled: some providers name custom classes in lower case. */
    @Test
    void aClassNameIsSentAsSpelledAndAnyOtherShapeIsRefused() {
        StorageClassReading before = reading("STANDARD", "BUCKET_LISTING");
        when(s3Service.readStorageClass(gateway, "b", "a.txt"))
                .thenReturn(before, reading("STANDARD_IA", "OBJECT_HEADERS"));

        McpStorageClassChange result = tools.setStorageClass(connectionId, "b", "a.txt", " STANDARD_IA ");

        verify(s3Service).changeStorageClass(gateway, "b", "a.txt", before, "STANDARD_IA");
        assertThat(result.outcome()).isEqualTo(McpStorageClassChange.Outcome.CHANGED);
        assertThat(result.previousStorageClass()).isEqualTo("STANDARD");
        assertThat(result.storageClass()).isEqualTo("STANDARD_IA");
        assertThatThrownBy(() -> tools.setStorageClass(connectionId, "b", "a.txt", "Infrequent Access"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("STANDARD_IA");
    }

    /** Rewriting an object already in the class would cost a write and, from IA, a retrieval. */
    @Test
    void anObjectAlreadyInTheClassIsNotRewritten() {
        when(s3Service.readStorageClass(gateway, "b", "a.txt")).thenReturn(reading("STANDARD_IA", "OBJECT_HEADERS"));

        McpStorageClassChange result = tools.setStorageClass(connectionId, "b", "a.txt", "STANDARD_IA");

        assertThat(result.outcome()).isEqualTo(McpStorageClassChange.Outcome.ALREADY_IN_CLASS);
        verify(s3Service, never()).changeStorageClass(any(), any(), any(), any(), any());
    }

    @Test
    void aProviderThatKeepsTheOldClassIsNotReportedAsChanged() {
        StorageClassReading before = reading("STANDARD", "BUCKET_LISTING");
        when(s3Service.readStorageClass(gateway, "b", "a.txt")).thenReturn(before);

        McpStorageClassChange result = tools.setStorageClass(connectionId, "b", "a.txt", "GLACIER");

        assertThat(result.outcome()).isEqualTo(McpStorageClassChange.Outcome.PROVIDER_KEPT_CLASS);
        assertThat(result.note()).contains("still reports STANDARD");
    }

    /** The copy landed, so a read-back that fails must not be told as "nothing was changed". */
    @Test
    void aReadBackThatFailsAfterTheCopyIsNotConfirmedNotRefused() {
        StorageClassReading before = reading("STANDARD_IA", "OBJECT_HEADERS");
        when(s3Service.readStorageClass(gateway, "b", "a.txt"))
                .thenReturn(before)
                .thenThrow(StorageException.service("InternalError", 500, "boom", "boom", null, null));

        McpStorageClassChange result = tools.setStorageClass(connectionId, "b", "a.txt", "STANDARD");

        verify(s3Service).changeStorageClass(gateway, "b", "a.txt", before, "STANDARD");
        assertThat(result.outcome()).isEqualTo(McpStorageClassChange.Outcome.NOT_CONFIRMED);
        assertThat(result.reportedBy()).isNull();
        assertThat(result.note()).doesNotContain("Nothing was changed");
    }

    @Test
    void aListingTheProviderRefusesIsExplained() {
        when(s3Service.readStorageClass(gateway, "b", "a.txt")).thenReturn(reading(null, "LISTING_REFUSED"));

        var result = tools.getStorageClass(connectionId, "b", "a.txt");

        assertThat(result.reportedBy()).isEqualTo("LISTING_REFUSED");
        assertThat(result.note()).isEqualTo(McpStorageClassTools.LISTING_REFUSED_NOTE);
    }

    /** No answer from the provider is no proof nothing was written: the class is read back. */
    @Test
    void anUnansweredCopyThatLandedIsReportedAsChanged() {
        StorageClassReading before = reading("STANDARD", "BUCKET_LISTING");
        when(s3Service.readStorageClass(gateway, "b", "a.txt"))
                .thenReturn(before, reading("STANDARD_IA", "OBJECT_HEADERS"));
        doThrow(StorageException.client(false, "timed out", null))
                .when(s3Service)
                .changeStorageClass(gateway, "b", "a.txt", before, "STANDARD_IA");

        McpStorageClassChange result = tools.setStorageClass(connectionId, "b", "a.txt", "STANDARD_IA");

        assertThat(result.outcome()).isEqualTo(McpStorageClassChange.Outcome.CHANGED);
    }

    @Test
    void anUnansweredCopyThatCannotBeConfirmedSaysItMayHaveApplied() {
        StorageClassReading before = reading("STANDARD", "BUCKET_LISTING");
        when(s3Service.readStorageClass(gateway, "b", "a.txt")).thenReturn(before);
        doThrow(StorageException.service("InternalError", 500, "boom", "boom", null, null))
                .when(s3Service)
                .changeStorageClass(gateway, "b", "a.txt", before, "STANDARD_IA");

        assertThatThrownBy(() -> tools.setStorageClass(connectionId, "b", "a.txt", "STANDARD_IA"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("may or may not have been applied")
                .hasMessageContaining("now reports STANDARD")
                .hasMessageNotContaining("Nothing was changed")
                .hasNoCause();
    }

    @ParameterizedTest
    @CsvSource({
        "InvalidStorageClass, 400, does not offer storage class",
        "InvalidObjectState, 403, restored",
        "NotImplemented, 501, does not support changing",
        "PreconditionFailed, 412, was replaced while",
        "AccessDenied, 403, Storage error AccessDenied"
    })
    void aRefusedCopyIsExplainedByItsErrorCode(String code, int status, String expected) {
        StorageClassReading before = reading("STANDARD", "BUCKET_LISTING");
        when(s3Service.readStorageClass(gateway, "b", "a.txt")).thenReturn(before);
        doThrow(StorageException.service(code, status, "x", "x", null, null))
                .when(s3Service)
                .changeStorageClass(gateway, "b", "a.txt", before, "DEEP_ARCHIVE");

        assertThatThrownBy(() -> tools.setStorageClass(connectionId, "b", "a.txt", "DEEP_ARCHIVE"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining(expected)
                .hasMessageContaining("Nothing was changed")
                .hasNoCause();
    }

    private static StorageClassReading reading(String storageClass, String source) {
        return new StorageClassReading(
                storageClass, StorageClassReading.Source.valueOf(source), new ObjectMeta(Map.of(), Map.of(), null));
    }
}
