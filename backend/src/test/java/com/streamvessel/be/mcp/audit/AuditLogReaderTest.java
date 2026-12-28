package com.streamvessel.be.mcp.audit;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.mcp.audit.dto.AuditLogEntryDto;
import com.streamvessel.be.mcp.audit.dto.AuditLogPage;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAccessToken;
import com.streamvessel.be.mcp.token.McpAccessTokenRepository;
import com.streamvessel.be.mcp.token.McpTokenKind;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.User;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

/** The reader against a real (H2) table: paging, filters and the account boundary. */
@SpringBootTest(classes = StreamVesselApplication.class)
class AuditLogReaderTest {

    private static final Instant BASE = Instant.parse("2026-12-01T00:00:00Z");

    @Autowired
    private AuditLogReader reader;

    @Autowired
    private AuditLogRepository entries;

    @Autowired
    private UserRepository users;

    @Autowired
    private McpAccessTokenRepository tokens;

    private User reader1;
    private User other;

    @BeforeEach
    void seed() {
        entries.deleteAll();
        reader1 = user("audit-reader-" + UUID.randomUUID() + "@example.com");
        other = user("audit-other-" + UUID.randomUUID() + "@example.com");
    }

    @Test
    void pagesWalkEveryRowOnceNewestFirstEvenWhenRowsShareATime() {
        List<UUID> written = new ArrayList<>();
        for (int i = 0; i < 23; i++) {
            // Pairs of rows share a time, so the id has to break the tie.
            written.add(save(reader1, "read_object", AuditOutcome.OK, BASE.plusSeconds(i / 2), null, "b", "k" + i)
                    .getId());
        }

        List<UUID> read = new ArrayList<>();
        AuditLogCursor cursor = null;
        int pages = 0;
        do {
            AuditLogPage page = reader.page(reader1, all(), cursor, 5);
            page.items().forEach(item -> read.add(item.id()));
            cursor = AuditLogCursor.decode(page.nextCursor());
            pages++;
        } while (cursor != null);

        assertThat(pages).isEqualTo(5);
        assertThat(read).hasSize(23).doesNotHaveDuplicates().containsExactlyInAnyOrderElementsOf(written);
        List<Instant> times = read.stream()
                .map(id -> entries.findById(id).orElseThrow().getCreatedAt())
                .toList();
        assertThat(times).isSortedAccordingTo((a, b) -> b.compareTo(a));
    }

    @Test
    void anotherAccountsRowsAreNeverRead() {
        save(other, "delete_object", AuditOutcome.OK, BASE, null, "b", "secret");
        save(reader1, "read_object", AuditOutcome.OK, BASE, null, "b", "mine");

        AuditLogPage page = reader.page(reader1, all(), null, 50);

        assertThat(page.items()).extracting(AuditLogEntryDto::objectKey).containsExactly("mine");
        assertThat(page.nextCursor()).isNull();
    }

    @Test
    void eachFilterNarrowsTheRows() {
        McpAccessToken token = token(reader1, "Claude", McpTokenKind.OAUTH);
        UUID connection = UUID.randomUUID();
        AuditLogEntry match =
                save(reader1, "delete_object", AuditOutcome.ERROR, BASE, token.getId(), "photos", "2026/50%_off.jpg");
        match.setConnectionId(connection);
        entries.save(match);
        save(reader1, "read_object", AuditOutcome.OK, BASE.plusSeconds(1), null, "docs", "2026/50 off.jpg");
        save(
                reader1,
                "delete_object",
                AuditOutcome.ERROR,
                BASE.minus(40, ChronoUnit.DAYS),
                token.getId(),
                "photos",
                "old.jpg");

        assertThat(keys(filter(List.of("delete_object"), null, null, null, null, null)))
                .containsExactly("2026/50%_off.jpg");
        assertThat(keys(filter(null, List.of("ERROR"), null, null, null, null))).containsExactly("2026/50%_off.jpg");
        assertThat(keys(filter(null, null, List.of(token.getId().toString()), null, null, null)))
                .containsExactly("2026/50%_off.jpg");
        assertThat(keys(filter(null, null, List.of("none"), null, null, null))).containsExactly("2026/50 off.jpg");
        assertThat(keys(filter(null, null, null, List.of(connection.toString()), null, null)))
                .containsExactly("2026/50%_off.jpg");
        assertThat(keys(filter(null, null, null, null, "docs", null))).containsExactly("2026/50 off.jpg");
        // % and _ are literal, and the match ignores case.
        assertThat(keys(filter(null, null, null, null, null, "50%_OFF"))).containsExactly("2026/50%_off.jpg");
    }

    @Test
    void aRowNamesItsTokenAndSaysWhenItWasRevoked() {
        McpAccessToken token = token(reader1, "laptop", McpTokenKind.PERSONAL);
        token.setRevokedAt(BASE);
        tokens.save(token);
        McpAccessToken foreign = token(other, "not yours", McpTokenKind.PERSONAL);
        save(reader1, "read_object", AuditOutcome.OK, BASE, token.getId(), "b", "k");
        save(reader1, "read_object", AuditOutcome.OK, BASE.plusSeconds(1), foreign.getId(), "b", "forged");

        List<AuditLogEntryDto> items = reader.page(reader1, all(), null, 50).items();

        assertThat(items.get(0).objectKey()).isEqualTo("forged");
        assertThat(items.get(0).tokenName()).isNull();
        assertThat(items.get(1).tokenName()).isEqualTo("laptop");
        assertThat(items.get(1).tokenKind()).isEqualTo(McpTokenKind.PERSONAL);
        assertThat(items.get(1).tokenRevoked()).isTrue();
    }

    @Test
    void knowsWhenAFilterMatchesMoreRowsThanACap() {
        for (int i = 0; i < 4; i++) {
            save(reader1, "read_object", AuditOutcome.OK, BASE.plusSeconds(i), null, "b", "k" + i);
        }

        assertThat(reader.hasRowBeyond(reader1.getId(), all(), 3)).isTrue();
        assertThat(reader.hasRowBeyond(reader1.getId(), all(), 4)).isFalse();
    }

    @Test
    void listsEachActionInTheRangeOnce() {
        save(reader1, "read_object", AuditOutcome.OK, BASE, null, "b", "a");
        save(reader1, "read_object", AuditOutcome.OK, BASE.plusSeconds(1), null, "b", "b");
        save(reader1, "delete_object", AuditOutcome.OK, BASE.plusSeconds(2), null, "b", "c");
        save(reader1, "copy_object", AuditOutcome.OK, BASE.minus(60, ChronoUnit.DAYS), null, "b", "d");
        save(other, "write_object", AuditOutcome.OK, BASE, null, "b", "e");

        assertThat(reader.actions(reader1.getId(), all())).containsExactly("delete_object", "read_object");
    }

    private List<String> keys(AuditLogFilter filter) {
        return reader.page(reader1, filter, null, 50).items().stream()
                .map(AuditLogEntryDto::objectKey)
                .toList();
    }

    private static AuditLogFilter all() {
        return filter(null, null, null, null, null, null);
    }

    private static AuditLogFilter filter(
            List<String> actions,
            List<String> outcomes,
            List<String> tokenIds,
            List<String> connectionIds,
            String bucket,
            String search) {
        return AuditLogFilter.of(
                BASE.minus(1, ChronoUnit.DAYS),
                BASE.plus(1, ChronoUnit.DAYS),
                actions,
                outcomes,
                tokenIds,
                connectionIds,
                bucket,
                search,
                BASE);
    }

    private AuditLogEntry save(
            User user, String action, AuditOutcome outcome, Instant at, UUID tokenId, String bucket, String key) {
        AuditLogEntry entry = new AuditLogEntry();
        entry.setUserId(user.getId());
        entry.setAction(action);
        entry.setOutcome(outcome);
        entry.setCreatedAt(at);
        entry.setTokenId(tokenId);
        entry.setBucket(bucket);
        entry.setObjectKey(key);
        return entries.save(entry);
    }

    private McpAccessToken token(User user, String name, McpTokenKind kind) {
        McpAccessToken token = new McpAccessToken();
        token.setUserId(user.getId());
        token.setName(name);
        token.setKind(kind);
        token.setFilePermissions(FilePermissions.of());
        token.setCreatedAt(BASE);
        token.setExpiresAt(BASE.plus(365, ChronoUnit.DAYS));
        return tokens.save(token);
    }

    private User user(String email) {
        User user = new User();
        user.setEmail(email);
        user.setAcceptedTermsOfService(true);
        return users.save(user);
    }
}
