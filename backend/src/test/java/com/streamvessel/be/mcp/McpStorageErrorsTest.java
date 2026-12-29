package com.streamvessel.be.mcp;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.security.SecretDecryptionException;
import com.streamvessel.be.service.MultipartUploadException;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageException;
import java.io.IOException;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.server.ResponseStatusException;

/**
 * A storage failure reaches the model as a tool error carrying the S3 error code.
 *
 * <p>Every assertion goes through {@link #delivered}, which reproduces Spring AI's own error-text
 * construction rather than reading {@code McpToolException#getMessage()} — the latter passes green
 * for a message the transport throws away.
 * {@link com.streamvessel.be.integration.McpToolErrorE2ETest} pins the same behaviour over the real
 * transport; this file is the fast feedback loop.
 */
class McpStorageErrorsTest {

    private static final Long USER = 42L;
    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private Logger errorsLogger;
    private ListAppender<ILoggingEvent> logs;

    @BeforeEach
    void captureLogs() {
        errorsLogger = (Logger) LoggerFactory.getLogger(McpStorageErrors.class);
        logs = new ListAppender<>();
        logs.start();
        errorsLogger.addAppender(logs);
    }

    @AfterEach
    void detachLogs() {
        errorsLogger.detachAppender(logs);
    }

    @Test
    void aServiceFailureCarriesTheS3ErrorCode() {
        assertThat(delivered(() -> {
                    throw StorageException.service(
                            "NoSuchBucket",
                            404,
                            "The specified bucket does not exist (Service: S3, Status Code: 404, "
                                    + "Request ID: abc, Extended Request ID: def) (SDK Attempt Count: 1)",
                            new IllegalStateException("raw SDK cause"));
                }))
                .isEqualTo("Storage error NoSuchBucket (HTTP 404).")
                .doesNotContain("Request ID", "SDK Attempt Count", "raw SDK cause");
    }

    @Test
    void anAccessDeniedFailureNamesTheCode() {
        assertThat(delivered(() -> {
                    throw StorageException.service("AccessDenied", 403, "Access Denied", null);
                }))
                .isEqualTo("Storage error AccessDenied (HTTP 403).");
    }

    /** A backend that answers with a status but no parseable error code still gets a usable line. */
    @Test
    void aServiceFailureWithoutAnErrorCodeStillReportsTheStatus() {
        assertThat(delivered(() -> {
                    throw StorageException.service(null, 500, "Internal Error", null);
                }))
                .isEqualTo("Storage request failed with HTTP 500.");
    }

    /** A code-less instance must not NPE the switch on its way to the model. */
    @Test
    void aMultipartFailureWithoutACodeStillGetsALine() {
        assertThat(delivered(() -> {
                    throw new MultipartUploadException(HttpStatus.NOT_IMPLEMENTED, null);
                }))
                .isEqualTo("The provider refused the request without naming a reason.");
    }

    @Test
    void anUnresolvableEndpointIsReportedWithoutAnSdkMessage() {
        assertThat(delivered(() -> {
                    throw StorageException.client(
                            true,
                            "Unable to execute HTTP request: nodename nor servname",
                            new IllegalStateException("nodename nor servname provided"));
                }))
                .isEqualTo("Storage endpoint could not be resolved for this connection.")
                .doesNotContain("nodename");
    }

    /** A reachable host that refuses the connection must not relay {@code SdkClientException}'s
     *  own "Unable to execute HTTP request: ... (SDK Attempt Count: N)" text. */
    @Test
    void aGenericClientFailureIsReportedWithoutTheSdkNoise() {
        assertThat(delivered(() -> {
                    throw StorageException.client(
                            false,
                            "Unable to execute HTTP request: Connect to 127.0.0.1:1 [/127.0.0.1] failed: "
                                    + "Connection refused (SDK Attempt Count: 4)",
                            new IOException("Connection refused"));
                }))
                .isEqualTo("Storage endpoint could not be reached for this connection.")
                .doesNotContain("SDK Attempt Count", "Connection refused", "127.0.0.1");
    }

    /** A missing id and another user's id both arrive as the same 404, and the tool error must not
     *  carry {@link ResponseStatusException}'s own {@code 404 NOT_FOUND "..."} rendering. */
    @Test
    void aNotFoundConnectionBecomesAPlainToolError() {
        assertThat(delivered(() -> {
                    throw new ResponseStatusException(HttpStatus.NOT_FOUND, "S3 connection not found");
                }))
                .isEqualTo("S3 connection not found.")
                .doesNotContain("404", "NOT_FOUND", "user");
    }

    /**
     * A scope refusal must read as a boundary, not as a transient failure — "the request could not
     * be completed" invites the model to retry the same call against the same bucket.
     */
    @Test
    void anOutOfScopeRefusalTellsTheModelWhereToLookForTheBoundary() {
        assertThat(delivered(() -> {
                    throw ScopeDeniedException.outOfScope();
                }))
                .contains("outside", "list_connections", "bucketPath")
                .doesNotContain("OUT_OF_SCOPE", "403");
    }

    @Test
    void aShareLevelRefusalIsRecognisedByTypeEvenIfItsWordingChanges() {
        assertThat(delivered(() -> {
                    throw new ScopeDeniedException(ScopedStorageGateway.Scoping.SHARE, "reworded");
                }))
                .contains("shared", "list_connections", "owner")
                .doesNotContain("403");
    }

    /**
     * The wording is not what the mapper matches on, so rewording a refusal cannot silently drop
     * the model back to the uninformative line — which is the whole reason the type exists.
     */
    @Test
    void aForbiddenFromAnywhereElseIsNotEchoedToTheModel() {
        assertThat(delivered(() -> {
                    throw new ResponseStatusException(
                            HttpStatus.FORBIDDEN, "policy 4711 denies principal arn:aws:iam::9:user/svc");
                }))
                .isEqualTo("The request could not be completed.")
                .doesNotContain("arn:aws", "4711");
    }

    /** Only a 404's reason is vetted for the model; any other status gets a fixed line. */
    @Test
    void aNonNotFoundStatusReasonIsNotEchoedToTheModel() {
        assertThat(delivered(() -> {
                    throw new ResponseStatusException(
                            HttpStatus.INTERNAL_SERVER_ERROR,
                            "decrypt failed for connection 11111111 with key material 0xdead");
                }))
                .isEqualTo("The request could not be completed.")
                .doesNotContain("decrypt", "0xdead");
    }

    /** The non-404 branch used to log only the status, leaving the operator nothing to debug. */
    @Test
    void aNonNotFoundStatusExceptionIsLoggedForTheOperator() {
        var thrown = new ResponseStatusException(
                HttpStatus.INTERNAL_SERVER_ERROR, "decrypt failed for connection 11111111 with key material 0xdead");

        delivered(() -> {
            throw thrown;
        });

        assertThat(logs.list)
                .as("the exception itself (not just its status) must reach the WARN log")
                .anySatisfy(event -> assertThat(event.getThrowableProxy().getClassName())
                        .isEqualTo(ResponseStatusException.class.getName()));
    }

    @Test
    void aSuccessfulCallIsPassedThroughUntouched() {
        assertThat(McpStorageErrors.mapped(USER, CONNECTION, () -> "ok")).isEqualTo("ok");
    }

    /** A scope rejection raised inside the call must not be reworded as a storage failure. */
    @Test
    void anExistingToolExceptionSurvives() {
        assertThat(delivered(() -> {
                    throw new McpToolException("This token has READ scope; FULL is required.");
                }))
                .isEqualTo("This token has READ scope; FULL is required.");
    }

    /** Against the real {@link McpCallContext}: every shipped tool gates before entering
     *  {@code mapped}, so this guards the property for a tool that gates from inside it. */
    @Test
    void aRealScopeRejectionFromInsideTheCallSurvivesMappedUntouched() {
        McpTestSecurityContext.authenticate(USER, McpScope.READ);
        try {
            McpCallContext callContext = new McpCallContext(
                    mock(UserService.class), mock(ConnectionShareService.class), mock(S3ClientProvider.class));

            assertThat(delivered(() -> callContext.requireOperations(Set.of(FileOperation.DELETE))))
                    .isEqualTo("This token was not given \"Replace and delete\", which this operation needs. "
                            + "The user can make a new token with it on the MCP access page.");
        } finally {
            SecurityContextHolder.clearContext();
        }
    }

    /** The catch-all: any RuntimeException with no branch of its own (an unreadable secret now has one). */
    @Test
    void anUnmappedRuntimeExceptionIsLoggedAndRepresentedGenerically() {
        assertThat(delivered(() -> {
                    throw new IllegalStateException("Tag mismatch");
                }))
                .isEqualTo("The request could not be completed.")
                .doesNotContain("Tag mismatch");

        assertThat(logs.list)
                .as("the operator must still get the detail that was kept from the model")
                .anySatisfy(event -> {
                    assertThat(event.getLevel()).isEqualTo(Level.WARN);
                    assertThat(event.getFormattedMessage()).contains(USER.toString(), CONNECTION.toString());
                    assertThat(event.getThrowableProxy().getMessage()).isEqualTo("Tag mismatch");
                });
    }

    /**
     * An unreadable stored secret used to land in the generic branch above, so a model was
     * told only that "the request could not be completed" — and would sensibly retry a call that
     * can never succeed until a human acts.
     */
    @Test
    void anUnreadableStoredSecretTellsTheModelThatRetryingCannotHelp() {
        assertThat(delivered(() -> {
                    throw SecretDecryptionException.forConnection(CONNECTION);
                }))
                .isEqualTo("The stored secret for this connection could not be read. "
                        + "The user must re-enter it; retrying will not help.");
        assertThat(logs.list)
                .as("ConnectionSecrets already recorded it; a second WARN restores the volume")
                .isEmpty();
    }

    @Test
    void aNameAzureCannotReachIsExplained() {
        assertThat(delivered(() -> {
                    throw StorageException.service("InvalidBlobName", 400, "detail", null);
                }))
                .contains("“.” or “..”")
                .doesNotContain("detail");
    }

    @Test
    void metadataNamesThatWouldBeOneOnAzureAreExplained() {
        assertThat(delivered(() -> {
                    throw StorageException.service("InvalidMetadata", 400, "detail", null);
                }))
                .contains("letters, digits and _")
                .doesNotContain("detail");
    }

    /** The cause-free invariant stated directly, so reattaching a cause fails with a message that
     *  names the reason rather than only as a text mismatch above. */
    @Test
    void theToolErrorCarriesNoCauseBecauseSpringAiReportsTheRootCausesMessage() {
        assertThatThrownBy(() -> McpStorageErrors.mapped(USER, CONNECTION, () -> {
                    throw StorageException.service("NoSuchBucket", 404, "boom", new IllegalStateException("root"));
                }))
                .isInstanceOf(McpToolException.class)
                .as("Spring AI unwraps to the root cause, so any cause here replaces the mapped message")
                .hasNoCause();
    }

    /**
     * What the client reads. Mirrors Spring AI's {@code AbstractSyncMcpToolMethodCallback}: the
     * error text is built from the <em>root</em> of the cause chain.
     */
    private static String delivered(Supplier<?> call) {
        try {
            McpStorageErrors.mapped(USER, CONNECTION, call);
        } catch (RuntimeException thrown) {
            Throwable root = new RuntimeException("Error invoking method: aTool", thrown);
            while (root.getCause() != null && root.getCause() != root) {
                root = root.getCause();
            }
            return root.getMessage();
        }
        throw new AssertionError("expected the call to fail");
    }
}
