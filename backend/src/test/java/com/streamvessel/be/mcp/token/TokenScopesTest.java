package com.streamvessel.be.mcp.token;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.share.ShareScope;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** What a token may reach, before the connection's own limits apply. */
class TokenScopesTest {

    private static final UUID CONNECTION = UUID.randomUUID();
    private static final UUID OTHER = UUID.randomUUID();

    private static McpTokenScope row(UUID connectionId, String bucket, String keyPrefix) {
        return McpTestAccess.scope(connectionId, bucket, keyPrefix);
    }

    /** Every token minted before scoping existed has no rows, and must be unchanged by it. */
    @Test
    void noRowsIsAWholeAccountToken() {
        TokenScopes scopes = TokenScopes.of(List.of());

        assertThat(scopes.isUnrestricted()).isTrue();
        assertThat(scopes.covers(CONNECTION)).isTrue();
        assertThat(scopes.grantFor(CONNECTION).isUnrestricted()).isTrue();
    }

    @Test
    void aConnectionTheTokenDoesNotNameIsNotCovered() {
        TokenScopes scopes = TokenScopes.of(List.of(row(CONNECTION, "", "")));

        assertThat(scopes.covers(CONNECTION)).isTrue();
        assertThat(scopes.covers(OTHER)).isFalse();
        assertThat(scopes.grantFor(OTHER).isEmpty()).isTrue();
    }

    @Test
    void severalRowsOnOneConnectionBecomeOneGrant() {
        TokenScopes scopes = TokenScopes.of(List.of(row(CONNECTION, "b", "logs/"), row(CONNECTION, "b", "reports/")));

        assertThat(scopes.grantFor(CONNECTION).scopes())
                .containsExactlyInAnyOrder(
                        new ShareScope("b", "logs/", SharePermission.FULL),
                        new ShareScope("b", "reports/", SharePermission.FULL));
    }

    /**
     * A row says only where. What the token may do there is its file permissions, applied beside
     * the grant, so the grant itself restricts nothing about what.
     */
    @Test
    void eachScopeSaysOnlyWhere() {
        assertThat(TokenScopes.of(List.of(row(CONNECTION, "b", "")))
                        .grantFor(CONNECTION)
                        .allows("b", "k", SharePermission.FULL))
                .isTrue();
    }

    /** The trailing slash is the boundary: alpha must not admit alpha-secret. */
    @Test
    void aPrefixScopeDoesNotAdmitASiblingWithTheSameStem() {
        TokenScopes scopes = TokenScopes.of(List.of(row(CONNECTION, "b", "projects/alpha/")));

        assertThat(scopes.grantFor(CONNECTION).allows("b", "projects/alpha/notes.txt", SharePermission.READ))
                .isTrue();
        assertThat(scopes.grantFor(CONNECTION).allows("b", "projects/alpha-secret/notes.txt", SharePermission.READ))
                .isFalse();
    }
}
