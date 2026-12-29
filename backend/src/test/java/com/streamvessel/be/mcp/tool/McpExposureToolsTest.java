package com.streamvessel.be.mcp.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.BucketExposureDto;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.McpTestSecurityContext;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpBucketExposure;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.BucketExposureService;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.server.ResponseStatusException;

/** The refusals and the note wording; the round trip against a real backend is {@code McpExposureE2ETest}'s. */
@ExtendWith(MockitoExtension.class)
class McpExposureToolsTest {

    private static final UUID CONNECTION = UUID.randomUUID();
    private static final String BUCKET = "some-bucket";

    @Mock
    private S3ConnectionService s3ConnectionService;

    @Mock
    private BucketExposureService bucketExposureService;

    @Mock
    private UserService userService;

    @Mock
    private ConnectionShareService connectionShareService;

    @Mock
    private S3ClientProvider s3ClientProvider;

    private McpExposureTools tools;

    @BeforeEach
    void setUp() {
        tools = new McpExposureTools(
                new McpCallContext(userService, connectionShareService, s3ClientProvider),
                s3ConnectionService,
                bucketExposureService);
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void anUnauthenticatedCallerIsRefused() {
        assertThatThrownBy(() -> tools.checkBucketExposure(CONNECTION, BUCKET))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Not authenticated");

        verifyNoInteractions(s3ConnectionService, bucketExposureService, userService, connectionShareService);
    }

    /**
     * The whole point of this tool's resolution: it never asks {@code ConnectionShareService}
     * whether the caller reaches the connection through a share, only whether they own the row.
     */
    @Test
    void resolvesOwnerOnlyAndNeverConsultsSharing() {
        McpTestSecurityContext.authenticate(1L, McpScope.READ);
        when(s3ConnectionService.getConnection(1L, CONNECTION)).thenReturn(new S3ConnectionEntity());
        when(bucketExposureService.checkExposure(any(), any(), any())).thenReturn(publicDto());

        tools.checkBucketExposure(CONNECTION, BUCKET);

        verifyNoInteractions(connectionShareService, userService, s3ClientProvider);
    }

    /**
     * Owner-only and token-scoped are two different restrictions, and this tool skips {@code
     * authorize} for the first — which silently skipped the second until a review caught it. A
     * token minted for connection A must get the same not-found on connection B that a wrong id
     * gets, even though the account owns both, or {@code list_connections} stops being the whole
     * answer to what that token can reach.
     */
    @Test
    void aTokenScopedToAnotherConnectionIsRefusedWithoutLookingTheConnectionUp() {
        McpTestSecurityContext.authenticate(
                1L,
                McpScope.READ.filePermissions(),
                TokenScopes.of(List.of(McpTestAccess.scope(UUID.randomUUID(), null, null))));

        assertThatThrownBy(() -> tools.checkBucketExposure(CONNECTION, BUCKET))
                .isInstanceOf(McpToolException.class)
                .hasMessage("S3 connection not found.");

        verifyNoInteractions(s3ConnectionService, bucketExposureService);
    }

    /**
     * The other half of the same grant, one layer down: connection-level scoping alone let a token
     * granted connection A bucket {@code b1} ask about {@code b2} on the same connection and be
     * told whether a stranger can read it. The bucket parameter is the caller's, and the probes
     * are unsigned requests to the bucket itself, so no gateway stands between the name and the
     * answer: this check is the only thing that refuses it.
     */
    @Test
    void aTokenGrantedOneBucketIsRefusedAnotherOnTheSameConnection() {
        McpTestSecurityContext.authenticate(
                1L,
                McpScope.READ.filePermissions(),
                TokenScopes.of(List.of(McpTestAccess.scope(CONNECTION, "granted-bucket", null))));

        assertThatThrownBy(() -> tools.checkBucketExposure(CONNECTION, BUCKET))
                .isInstanceOf(McpToolException.class)
                .hasMessage("S3 connection not found.");

        verifyNoInteractions(s3ConnectionService, bucketExposureService);
    }

    /**
     * The token's grant reaches the service, not only the bucket check: key selection is what
     * holds the probed key inside a granted prefix, and it can only do that with the grant in
     * hand. {@code BucketExposureServiceTest} shows what the service does with it.
     */
    @Test
    void theTokensGrantIsWhatTheServiceIsGiven() {
        McpTestSecurityContext.authenticate(
                1L,
                McpScope.READ.filePermissions(),
                TokenScopes.of(List.of(McpTestAccess.scope(CONNECTION, BUCKET, "team/"))));
        S3ConnectionEntity connection = new S3ConnectionEntity();
        when(s3ConnectionService.getConnection(1L, CONNECTION)).thenReturn(connection);
        Grant teamOnly = new Grant(List.of(ShareScope.place(BUCKET, "team/")));
        when(bucketExposureService.checkExposure(connection, BUCKET, teamOnly)).thenReturn(publicDto());

        assertThat(tools.checkBucketExposure(CONNECTION, BUCKET).bucket()).isEqualTo(BUCKET);
    }

    /** The same token reaches the bucket it WAS granted, or the check above is just a broken tool. */
    @Test
    void aTokenGrantedThisBucketReachesIt() {
        McpTestSecurityContext.authenticate(
                1L,
                McpScope.READ.filePermissions(),
                TokenScopes.of(List.of(McpTestAccess.scope(CONNECTION, BUCKET, null))));
        when(s3ConnectionService.getConnection(1L, CONNECTION)).thenReturn(new S3ConnectionEntity());
        when(bucketExposureService.checkExposure(any(), any(), any())).thenReturn(publicDto());

        assertThat(tools.checkBucketExposure(CONNECTION, BUCKET).bucket()).isEqualTo(BUCKET);
    }

    /**
     * A token scoped to a connection without naming buckets reaches every bucket on it — the
     * "every bucket" answer `grantedBuckets()` gives as `Optional.empty()`. Without this, the
     * refusal above would read as "any scoped token is refused", which is a different and wrong
     * rule.
     */
    @Test
    void aTokenScopedToTheConnectionWithoutNamingBucketsReachesThisOne() {
        McpTestSecurityContext.authenticate(
                1L,
                McpScope.READ.filePermissions(),
                TokenScopes.of(List.of(McpTestAccess.scope(CONNECTION, null, null))));
        when(s3ConnectionService.getConnection(1L, CONNECTION)).thenReturn(new S3ConnectionEntity());
        when(bucketExposureService.checkExposure(any(), any(), any())).thenReturn(publicDto());

        assertThat(tools.checkBucketExposure(CONNECTION, BUCKET).bucket()).isEqualTo(BUCKET);
    }

    /**
     * A GitHub or Drive connection has no bucket to probe. Refused in words naming the connector,
     * as {@code McpCallContext#authorize} refuses one for every other tool, and before the service
     * is asked: its own guard is a 400, which reaches a model as "the request could not be
     * completed", and before that guard existed this read as an {@code unaddressable} verdict.
     */
    @Test
    void aConnectionThatIsNotS3IsRefusedInWordsNamingTheConnector() {
        McpTestSecurityContext.authenticate(1L, McpScope.READ);
        S3ConnectionEntity github = new S3ConnectionEntity();
        github.setConnector(Connector.GITHUB);
        when(s3ConnectionService.getConnection(1L, CONNECTION)).thenReturn(github);

        assertThatThrownBy(() -> tools.checkBucketExposure(CONNECTION, BUCKET))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("github")
                .hasMessageContaining("retrying will not help");

        verifyNoInteractions(bucketExposureService);
    }

    @Test
    void anAzureConnectionIsRefusedInWordsThatLeaveTheOtherToolsStanding() {
        McpTestSecurityContext.authenticate(1L, McpScope.READ);
        S3ConnectionEntity azure = new S3ConnectionEntity();
        azure.setConnector(Connector.AZURE);
        when(s3ConnectionService.getConnection(1L, CONNECTION)).thenReturn(azure);

        assertThatThrownBy(() -> tools.checkBucketExposure(CONNECTION, BUCKET))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("S3 connections only")
                .hasMessageNotContaining("none of them apply");

        verifyNoInteractions(bucketExposureService);
    }

    /**
     * A connection shared with the caller, or one that never existed, is not theirs to probe and
     * must answer the same not-found a wrong id would — the REST endpoint's own contract
     * (S3Controller#checkBucketExposure), mirrored here rather than reached through it.
     */
    @Test
    void aConnectionTheCallerDoesNotOwnAnswersTheSameNotFoundAWrongIdWould() {
        McpTestSecurityContext.authenticate(1L, McpScope.READ);
        when(s3ConnectionService.getConnection(1L, CONNECTION))
                .thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND, "S3 connection not found"));

        assertThatThrownBy(() -> tools.checkBucketExposure(CONNECTION, BUCKET))
                .isInstanceOf(McpToolException.class)
                .hasMessage("S3 connection not found.");

        verifyNoInteractions(bucketExposureService);
    }

    @Test
    void bothReadingsPublicIsSummarisedAsPubliclyReadable() {
        McpTestSecurityContext.authenticate(1L, McpScope.READ);
        when(s3ConnectionService.getConnection(1L, CONNECTION)).thenReturn(new S3ConnectionEntity());
        when(bucketExposureService.checkExposure(any(), any(), any())).thenReturn(publicDto());

        McpBucketExposure result = tools.checkBucketExposure(CONNECTION, BUCKET);

        assertThat(result.bucket()).isEqualTo(BUCKET);
        assertThat(result.listing()).isEqualTo("public");
        assertThat(result.objects()).isEqualTo("public");
        assertThat(result.probedKey()).isEqualTo("hello.txt");
        assertThat(result.checkedAt()).isEqualTo("2026-09-21T12:00:00Z");
        assertThat(result.note()).contains("publicly readable").contains("list its contents and read objects from it");
    }

    @Test
    void onlyOneReadingPublicStillCountsAsPublic() {
        McpTestSecurityContext.authenticate(1L, McpScope.READ);
        when(s3ConnectionService.getConnection(1L, CONNECTION)).thenReturn(new S3ConnectionEntity());
        when(bucketExposureService.checkExposure(any(), any(), any()))
                .thenReturn(new BucketExposureDto(BUCKET, "private", "public", null, null, "hello.txt", "now"));

        McpBucketExposure result = tools.checkBucketExposure(CONNECTION, BUCKET);

        assertThat(result.note())
                .as("public wins outright: a bucket readable one way is exposed, whatever the other reading says")
                .contains("publicly readable")
                .contains("read at least one object in it by key")
                .doesNotContain("list its contents");
    }

    @Test
    void bothReadingsPrivateIsSummarisedAsRefusedNotSafe() {
        McpTestSecurityContext.authenticate(1L, McpScope.READ);
        when(s3ConnectionService.getConnection(1L, CONNECTION)).thenReturn(new S3ConnectionEntity());
        when(bucketExposureService.checkExposure(any(), any(), any()))
                .thenReturn(new BucketExposureDto(BUCKET, "private", "private", null, null, null, "now"));

        McpBucketExposure result = tools.checkBucketExposure(CONNECTION, BUCKET);

        assertThat(result.note()).contains("refused both probes");
    }

    /** Neither reading answers confidently, and each has its own reason: the note must carry both,
     *  in plain language rather than the raw reason code. */
    @Test
    void distinctUnknownReasonsAreBothNamed() {
        McpTestSecurityContext.authenticate(1L, McpScope.READ);
        when(s3ConnectionService.getConnection(1L, CONNECTION)).thenReturn(new S3ConnectionEntity());
        when(bucketExposureService.checkExposure(any(), any(), any()))
                .thenReturn(new BucketExposureDto(BUCKET, "unknown", "unknown", "timeout", "empty", null, "now"));

        McpBucketExposure result = tools.checkBucketExposure(CONNECTION, BUCKET);

        assertThat(result.note())
                .contains("Could not get a confident reading")
                .contains("no answer in 5 seconds")
                .contains("nothing in the bucket to check");
    }

    /** The frontend's {@code noteFor} never repeats a reason both readings share; this mirrors it. */
    @Test
    void aSharedUnknownReasonIsNamedOnce() {
        McpTestSecurityContext.authenticate(1L, McpScope.READ);
        when(s3ConnectionService.getConnection(1L, CONNECTION)).thenReturn(new S3ConnectionEntity());
        BucketExposureDto bothUnaddressable =
                new BucketExposureDto(BUCKET, "unknown", "unknown", "unaddressable", "unaddressable", null, "now");
        when(bucketExposureService.checkExposure(any(), any(), any())).thenReturn(bothUnaddressable);

        McpBucketExposure result = tools.checkBucketExposure(CONNECTION, BUCKET);

        assertThat(result.note())
                .contains("could not tell where to ask")
                .containsOnlyOnce("could not tell where to ask");
    }

    private static BucketExposureDto publicDto() {
        return new BucketExposureDto(BUCKET, "public", "public", null, null, "hello.txt", "2026-09-21T12:00:00Z");
    }
}
