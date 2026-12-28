package com.streamvessel.be.mcp.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.McpTestProperties;
import com.streamvessel.be.mcp.McpTestSecurityContext;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpObjectEntry;
import com.streamvessel.be.mcp.dto.McpObjectMatches;
import com.streamvessel.be.mcp.dto.McpPrefixStats;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.util.BucketPath;
import java.time.Instant;
import java.util.Arrays;
import java.util.Date;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.core.context.SecurityContextHolder;

@ExtendWith(MockitoExtension.class)
class McpSearchToolsTest {

    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");

    @Mock
    private UserService userService;

    @Mock
    private ConnectionShareService connectionShareService;

    @Mock
    private S3ClientProvider s3ClientProvider;

    @Mock
    private StorageGateway gateway;

    private final S3ConnectionEntity connection = new S3ConnectionEntity();

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void theScopeGateRunsBeforeAnyStorageCall() {
        assertThatThrownBy(() -> tools().findObjects(CONNECTION, "bucket", null, "*.csv", null, null, null))
                .isInstanceOf(McpToolException.class);
        assertThatThrownBy(() -> tools().statPrefix(CONNECTION, "bucket", null, null))
                .isInstanceOf(McpToolException.class);

        verifyNoInteractions(userService, connectionShareService, s3ClientProvider);
    }

    /** The pattern is the caller's argument, so it is refused before a connection is resolved. */
    @Test
    void aMissingPatternIsRefusedWithoutResolvingTheConnection() {
        authenticate();

        assertThatThrownBy(() -> tools().findObjects(CONNECTION, "bucket", null, null, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("exactly one");

        verifyNoInteractions(connectionShareService, s3ClientProvider);
    }

    @Test
    void findReturnsOnlyTheMatchesAndReportsWhatItExamined() {
        authenticate();
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(eq("bucket"), eq("data/"), any(), anyInt(), any()))
                .thenReturn(page(null, "data/2024/q1.csv", "data/notes.txt", "data/2025/q1.csv"));

        McpObjectMatches matches = tools().findObjects(CONNECTION, "bucket", "data/", "*.csv", null, null, null);

        assertThat(matches.objects())
                .extracting(McpObjectEntry::key)
                .containsExactly("data/2024/q1.csv", "data/2025/q1.csv");
        assertThat(matches.scanned())
                .as("the cost of the call, not the size of the answer")
                .isEqualTo(3);
        assertThat(matches.truncated()).isFalse();
        assertThat(matches.note()).contains("Examined 3 keys").contains("every match");
    }

    /**
     * A capped search that reported {@code truncated:false} would have the model tell the user
     * there is one CSV in a bucket holding thousands.
     */
    @Test
    void aSearchStoppedByTheScanCeilingSaysSo() {
        authenticate();
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page("more", "a.csv", "b.txt"));

        McpObjectMatches matches = toolsWith(McpTestProperties.scanMaxKeys(2))
                .findObjects(CONNECTION, "bucket", "", "*.csv", null, null, null);

        assertThat(matches.objects()).hasSize(1);
        assertThat(matches.truncated()).isTrue();
        assertThat(matches.note()).contains("stopped before the end");
    }

    /**
     * The walk takes a page whole, so the last one can carry more matches than were asked for. The
     * overshoot is proof more exist even though the listing itself ran out.
     */
    @Test
    void moreMatchesInThePageThanWereAskedForTrimsAndReportsTruncation() {
        authenticate();
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page(null, "a.csv", "b.csv", "c.csv"));

        McpObjectMatches matches = tools().findObjects(CONNECTION, "bucket", "", "*.csv", null, 2, null);

        assertThat(matches.objects()).extracting(McpObjectEntry::key).containsExactly("a.csv", "b.csv");
        assertThat(matches.truncated())
                .as("the listing was exhausted, but not the matches")
                .isTrue();
    }

    /** Exactly as many matches as were asked for, with nothing left behind, is not truncation. */
    @Test
    void fillingTheResultLimitOnTheLastPageIsNotTruncation() {
        authenticate();
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page(null, "a.csv", "b.csv"));

        McpObjectMatches matches = tools().findObjects(CONNECTION, "bucket", "", "*.csv", null, 2, null);

        assertThat(matches.objects()).hasSize(2);
        assertThat(matches.truncated()).isFalse();
    }

    /** Three matches against a ceiling of one: with the clamp deleted, all three come back. */
    @Test
    void anOversizedResultLimitIsClampedToTheListingMaximum() {
        authenticate();
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page(null, "a.csv", "b.csv", "c.csv"));

        McpObjectMatches matches = toolsWith(McpTestProperties.listMaxKeys(1))
                .findObjects(CONNECTION, "bucket", "", "*.csv", null, 5_000, null);

        assertThat(matches.objects()).extracting(McpObjectEntry::key).containsExactly("a.csv");
        assertThat(matches.truncated()).isTrue();
    }

    /**
     * A model relays the note verbatim, so a truncated search must not put a match total in it: the
     * scan stops matching once the limit is met, and any number it gave would be a floor read as a
     * total.
     */
    @Test
    void aTruncatedSearchReportsWhatItListedAndClaimsNoMatchTotal() {
        authenticate();
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(any(), any(), any(), anyInt(), any()))
                .thenReturn(page(null, "a.csv", "b.csv", "c.csv", "d.csv"));

        McpObjectMatches matches = tools().findObjects(CONNECTION, "bucket", "", "*.csv", null, 2, null);

        assertThat(matches.objects()).hasSize(2);
        assertThat(matches.note())
                .contains("listed 2 matches")
                .contains("more may match")
                .doesNotContain("matched 2");
    }

    @Test
    void statAddsUpThePrefixAndNamesTheNewestAndLargest() {
        authenticate();
        resolvesTheGatewayFor("bucket");
        Date older = Date.from(Instant.parse("2026-01-01T00:00:00Z"));
        Date newer = Date.from(Instant.parse("2026-08-11T10:15:30Z"));
        when(gateway.listPage(eq("bucket"), eq("logs/"), any(), anyInt(), any()))
                .thenReturn(new ObjectPage(
                        List.of(
                                new S3ObjectBrief("bucket", "logs/small.txt", 10L, newer),
                                new S3ObjectBrief("bucket", "logs/big.txt", 900L, older)),
                        List.of(),
                        null));

        McpPrefixStats stats = tools().statPrefix(CONNECTION, "bucket", "logs/", null);

        assertThat(stats.objects()).isEqualTo(2);
        assertThat(stats.totalBytes()).isEqualTo(910L);
        assertThat(stats.newest().key()).isEqualTo("logs/small.txt");
        assertThat(stats.largest().key()).isEqualTo("logs/big.txt");
        assertThat(stats.truncated()).isFalse();
    }

    /** Both figures are a floor once the walk stopped, and the note has to say which. */
    @Test
    void aTruncatedStatSaysItsFiguresAreAFloor() {
        authenticate();
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(any(), any(), any(), anyInt(), any()))
                .thenReturn(page("more", "logs/a.txt", "logs/b.txt"));

        McpPrefixStats stats =
                toolsWith(McpTestProperties.scanMaxKeys(2)).statPrefix(CONNECTION, "bucket", "logs/", null);

        assertThat(stats.objects()).isEqualTo(2);
        assertThat(stats.truncated()).isTrue();
        assertThat(stats.note()).contains("floor");
    }

    @Test
    void anEmptyPrefixHasNoNewestOrLargestRatherThanFailing() {
        authenticate();
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page(null));

        McpPrefixStats stats = tools().statPrefix(CONNECTION, "bucket", "gone/", null);

        assertThat(stats.objects()).isZero();
        assertThat(stats.totalBytes()).isZero();
        assertThat(stats.newest()).isNull();
        assertThat(stats.largest()).isNull();
    }

    /** A null prefix is the whole bucket, which is what an omitted argument arrives as. */
    @Test
    void anOmittedPrefixSearchesFromTheRoot() {
        authenticate();
        resolvesTheGatewayFor("bucket");
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page(null, "a.csv"));

        tools().findObjects(CONNECTION, "bucket", null, "*.csv", null, null, null);

        verify(gateway).listPage("bucket", "", null, 1000, null);
    }

    /**
     * A flat walk starting above the grant is refused, not quietly narrowed to it. Deliberate, and
     * pinned because narrowing looks like an obvious improvement: {@code ObjectPage} carries no
     * record of a prefix the decorator rewrote, so every figure these tools report would describe
     * a prefix the caller never named - "4 objects, 900 bytes under ''" for a bucket holding
     * millions. The one-level listing navigates down to the grant instead.
     */
    @Test
    void aFlatWalkAboveTheGrantIsRefusedRatherThanNarrowedToIt() {
        authenticate();
        McpTestAccess.asOwner(userService, connectionShareService, 42L, connection);
        when(s3ClientProvider.getStorageGateway(any(ConnectionAccess.class), any(Grant.class), anySet(), eq("bucket")))
                .thenReturn(new ScopedStorageGateway(
                        gateway,
                        Grant.ofConnectionScope(BucketPath.parse("bucket/team/")),
                        ScopedStorageGateway.Caller.OWNER));

        assertThatThrownBy(() -> tools().findObjects(CONNECTION, "bucket", "", "*.csv", null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("outside the part of the storage this connection reaches");
        assertThatThrownBy(() -> tools().statPrefix(CONNECTION, "bucket", "", null))
                .isInstanceOf(McpToolException.class);

        verify(gateway, never()).listPage(any(), any(), any(), anyInt(), any());
    }

    private McpSearchTools tools() {
        return toolsWith(McpTestProperties.defaults());
    }

    private McpSearchTools toolsWith(McpProperties properties) {
        return new McpSearchTools(
                new McpCallContext(userService, connectionShareService, s3ClientProvider), properties);
    }

    private void resolvesTheGatewayFor(String bucket) {
        McpTestAccess.asOwner(userService, connectionShareService, 42L, connection);
        when(s3ClientProvider.getStorageGateway(any(ConnectionAccess.class), any(Grant.class), anySet(), eq(bucket)))
                .thenReturn(gateway);
    }

    private static void authenticate() {
        McpTestSecurityContext.authenticate(42L, McpScope.READ);
    }

    private static ObjectPage page(String continuationToken, String... keys) {
        return new ObjectPage(
                Arrays.stream(keys)
                        .map(key -> new S3ObjectBrief("bucket", key, 1L, null))
                        .toList(),
                List.of(),
                continuationToken);
    }
}
