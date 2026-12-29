package com.streamvessel.be.mcp.token;

import static com.streamvessel.be.service.storage.FileOperation.DELETE;
import static com.streamvessel.be.service.storage.FileOperation.HISTORY;
import static com.streamvessel.be.service.storage.FileOperation.LIST;
import static com.streamvessel.be.service.storage.FileOperation.OPEN;
import static com.streamvessel.be.service.storage.FileOperation.PURGE;
import static com.streamvessel.be.service.storage.FileOperation.REPLACE;
import static com.streamvessel.be.service.storage.FileOperation.WRITE;
import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.storage.FileOperation;
import java.util.List;
import org.junit.jupiter.api.Test;

/** The one place permissions turn into operations, and the OAuth scopes that name them. */
class FilePermissionsTest {

    @Test
    void eachPermissionAloneAllowsOnlyItsOwnOperation() {
        assertThat(FilePermissions.of(FilePermission.LIST).operations()).containsExactly(LIST);
        assertThat(FilePermissions.of(FilePermission.OPEN).operations()).containsExactly(OPEN);
        assertThat(FilePermissions.of(FilePermission.WRITE).operations()).containsExactly(WRITE);
        assertThat(FilePermissions.of(FilePermission.REPLACE_AND_DELETE).operations())
                .containsExactly(DELETE);
    }

    /** Overwriting is both: Write alone creates only, and Replace and delete alone cannot write. */
    @Test
    void replacingNeedsWriteAndReplaceAndDelete() {
        assertThat(FilePermissions.of(FilePermission.WRITE, FilePermission.REPLACE_AND_DELETE)
                        .operations())
                .containsExactlyInAnyOrder(WRITE, REPLACE, DELETE);
    }

    @Test
    void allFourAllowEveryFileOperation() {
        assertThat(FilePermissions.ON_CURRENT_FILE.operations())
                .containsExactlyInAnyOrder(LIST, OPEN, WRITE, REPLACE, DELETE);
    }

    /** The four on current files hold no history: today's keys, mcp:full and the web session gain none. */
    @Test
    void allFourHoldNoHistoryOrPurge() {
        assertThat(FilePermissions.ON_CURRENT_FILE.allows(FileOperation.HISTORY))
                .isFalse();
        assertThat(FilePermissions.ON_CURRENT_FILE.allows(FileOperation.PURGE)).isFalse();
        assertThat(McpScope.FULL.filePermissions().operations()).doesNotContain(HISTORY, PURGE);
    }

    @Test
    void theHistoryPermissionsEachAllowTheirOwnOperation() {
        assertThat(FilePermissions.of(FilePermission.HISTORY).operations()).containsExactly(HISTORY);
        assertThat(FilePermissions.of(FilePermission.PURGE_HISTORY).operations())
                .containsExactly(PURGE);
        assertThat(FilePermissions.neededFor(HISTORY)).containsExactly(FilePermission.HISTORY);
        assertThat(FilePermissions.neededFor(PURGE)).containsExactly(FilePermission.PURGE_HISTORY);
    }

    @Test
    void theHistoryScopesAreAskedForByName() {
        assertThat(FilePermissions.fromOAuthScopes(List.of("files:history")))
                .contains(FilePermissions.of(FilePermission.HISTORY));
        assertThat(FilePermissions.fromOAuthScopes(List.of("files:purge")))
                .contains(FilePermissions.of(FilePermission.PURGE_HISTORY));
    }

    /** A key with history still reads as FULL to a client that knows only the old tiers. */
    @Test
    void theHistoryPermissionsLeaveTheNearestTierAlone() {
        var withHistory = FilePermissions.of(
                FilePermission.LIST,
                FilePermission.OPEN,
                FilePermission.WRITE,
                FilePermission.REPLACE_AND_DELETE,
                FilePermission.HISTORY,
                FilePermission.PURGE_HISTORY);

        assertThat(withHistory.nearestTier()).isEqualTo(McpScope.FULL);
        assertThat(FilePermissions.of(FilePermission.LIST, FilePermission.OPEN, FilePermission.HISTORY)
                        .nearestTier())
                .isEqualTo(McpScope.READ);
    }

    @Test
    void anEmptySetAllowsNothing() {
        assertThat(FilePermissions.of().isEmpty()).isTrue();
        assertThat(FilePermissions.of().operations()).isEmpty();
    }

    @Test
    void theFileScopesNameOnePermissionEach() {
        assertThat(FilePermissions.fromOAuthScopes(List.of("files:list")))
                .contains(FilePermissions.of(FilePermission.LIST));
        assertThat(FilePermissions.fromOAuthScopes(List.of("files:read")))
                .contains(FilePermissions.of(FilePermission.OPEN));
        assertThat(FilePermissions.fromOAuthScopes(List.of("files:write")))
                .contains(FilePermissions.of(FilePermission.WRITE));
        assertThat(FilePermissions.fromOAuthScopes(List.of("files:delete")))
                .contains(FilePermissions.of(FilePermission.REPLACE_AND_DELETE));
    }

    /** The shorthands stay for good, and a grant holds the union of everything its scopes name. */
    @Test
    void shorthandsAndFileScopesAreAUnion() {
        assertThat(FilePermissions.fromOAuthScopes(List.of("mcp:read"))).contains(McpScope.READ.filePermissions());
        assertThat(FilePermissions.fromOAuthScopes(List.of("mcp:write"))).contains(McpScope.WRITE.filePermissions());
        assertThat(FilePermissions.fromOAuthScopes(List.of("mcp:full"))).contains(FilePermissions.ON_CURRENT_FILE);
        assertThat(FilePermissions.fromOAuthScopes(List.of("mcp:read", "files:write", "offline_access")))
                .contains(FilePermissions.of(FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE));
    }

    @Test
    void scopesThatAreNotOursNameNothing() {
        assertThat(FilePermissions.fromOAuthScopes(List.of("openid", "files:everything")))
                .isEmpty();
        assertThat(FilePermissions.fromOAuthScopes(List.of())).isEmpty();
    }

    @Test
    void oauthScopesRoundTrip() {
        var set = FilePermissions.of(FilePermission.WRITE, FilePermission.LIST);

        assertThat(set.oauthScopes()).containsExactly("files:list", "files:write");
        assertThat(FilePermissions.fromOAuthScopes(set.oauthScopes())).contains(set);
    }

    @Test
    void withinIsASubsetTest() {
        var readWrite = McpScope.WRITE.filePermissions();

        assertThat(McpScope.READ.filePermissions().within(readWrite)).isTrue();
        assertThat(FilePermissions.of(FilePermission.REPLACE_AND_DELETE).within(readWrite))
                .isFalse();
    }

    /** The old field answers the highest shorthand whose set the permissions include. */
    @Test
    void theNearestTierIsTheHighestShorthandIncluded() {
        assertThat(FilePermissions.ON_CURRENT_FILE.nearestTier()).isEqualTo(McpScope.FULL);
        assertThat(McpScope.WRITE.filePermissions().nearestTier()).isEqualTo(McpScope.WRITE);
        assertThat(McpScope.READ.filePermissions().nearestTier()).isEqualTo(McpScope.READ);
        assertThat(FilePermissions.of(FilePermission.WRITE).nearestTier()).isNull();
        assertThat(FilePermissions.of(FilePermission.LIST).nearestTier()).isNull();
    }

    @Test
    void neededForNamesWhatEachOperationAsksFor() {
        assertThat(FilePermissions.neededFor(REPLACE))
                .containsExactly(FilePermission.WRITE, FilePermission.REPLACE_AND_DELETE);
        assertThat(FilePermissions.neededFor(DELETE)).containsExactly(FilePermission.REPLACE_AND_DELETE);
    }

    /** A share level is a set of operations too, so a token and a share compose by intersection. */
    @Test
    void shareLevelsAreOperationsToo() {
        assertThat(FileOperation.allowedBy(SharePermission.READ)).containsExactlyInAnyOrder(LIST, OPEN);
        assertThat(FileOperation.allowedBy(SharePermission.WRITE))
                .containsExactlyInAnyOrder(LIST, OPEN, WRITE, REPLACE);
        assertThat(FileOperation.allowedBy(SharePermission.FULL))
                .as("no share level holds a file's history")
                .containsExactlyInAnyOrder(LIST, OPEN, WRITE, REPLACE, DELETE);
        assertThat(FileOperation.allowedBy(null)).isEmpty();
    }

    @Test
    void theConverterStoresNamesInDeclarationOrderAndReadsThemBack() {
        var converter = new FilePermissionsConverter();

        assertThat(converter.convertToDatabaseColumn(FilePermissions.of(FilePermission.WRITE, FilePermission.LIST)))
                .isEqualTo("LIST,WRITE");
        assertThat(converter.convertToEntityAttribute("LIST,OPEN,WRITE,REPLACE_AND_DELETE"))
                .isEqualTo(FilePermissions.ON_CURRENT_FILE);
        assertThat(converter.convertToEntityAttribute("").isEmpty()).isTrue();
        assertThat(converter.convertToEntityAttribute("LIST,OPEN,HISTORY,PURGE_HISTORY"))
                .isEqualTo(FilePermissions.of(
                        FilePermission.LIST,
                        FilePermission.OPEN,
                        FilePermission.HISTORY,
                        FilePermission.PURGE_HISTORY));
    }
}
