package com.streamvessel.be.service.share;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.util.BucketPath;
import java.util.List;
import org.junit.jupiter.api.Test;

/** A share's History setting, as the grant carries it to the decorator (docs/design-notes/versioning.md). */
class GrantHistoryTest {

    private static final String BUCKET = "acme-media";

    private static Grant grantOf(ShareScope... scopes) {
        return new Grant(List.of(scopes));
    }

    @Test
    void aScopeWithoutAHistorySeesNone() {
        Grant grant = grantOf(new ShareScope(BUCKET, "", SharePermission.FULL));

        assertThat(grant.historyAt(BUCKET, "a.txt")).isEqualTo(HistoryAccess.NONE);
        assertThat(grant.operationsAt(BUCKET, "a.txt"))
                .doesNotContain(FileOperation.HISTORY, FileOperation.PURGE)
                .containsAll(FileOperation.onCurrentFile());
    }

    @Test
    void anUploadOnlyScopeCannotHoldHistory() {
        ShareScope scope = new ShareScope(BUCKET, "", SharePermission.WRITE_ONLY, HistoryAccess.SEE);

        assertThat(scope.history()).isEqualTo(HistoryAccess.NONE);
    }

    @Test
    void purgeNeedsAFullScope() {
        assertThat(new ShareScope(BUCKET, "", SharePermission.WRITE, HistoryAccess.PURGE).history())
                .isEqualTo(HistoryAccess.SEE);
        assertThat(new ShareScope(BUCKET, "", SharePermission.READ, HistoryAccess.PURGE).history())
                .isEqualTo(HistoryAccess.SEE);
        assertThat(new ShareScope(BUCKET, "", SharePermission.FULL, HistoryAccess.PURGE).history())
                .isEqualTo(HistoryAccess.PURGE);
    }

    @Test
    void loweringFullTurnsPurgeIntoSee() {
        assertThat(HistoryAccess.PURGE.within(SharePermission.WRITE)).isEqualTo(HistoryAccess.SEE);
        assertThat(HistoryAccess.SEE.within(SharePermission.WRITE_ONLY)).isEqualTo(HistoryAccess.NONE);
    }

    @Test
    void historyAddsItsOperationsToTheLevels() {
        Grant grant = grantOf(new ShareScope(BUCKET, "team/", SharePermission.READ, HistoryAccess.SEE));

        assertThat(grant.operationsAt(BUCKET, "team/a.txt"))
                .containsExactlyInAnyOrder(FileOperation.LIST, FileOperation.OPEN, FileOperation.HISTORY);
        assertThat(grant.operationsAt(BUCKET, "elsewhere/a.txt")).isEmpty();
    }

    /** Where they overlap, Read only with history and Upload only make Read and write with history: the place restores. */
    @Test
    void readOnlyWithHistoryAndUploadOnlyOverOnePlaceMakeReadAndWriteWithHistory() {
        Grant grant = grantOf(
                new ShareScope(BUCKET, "team/", SharePermission.READ, HistoryAccess.SEE),
                new ShareScope(BUCKET, "team/", SharePermission.WRITE_ONLY));

        assertThat(grant.effectivePermission(BUCKET, "team/a.txt")).isEqualTo(SharePermission.WRITE);
        assertThat(grant.historyAt(BUCKET, "team/a.txt")).isEqualTo(HistoryAccess.SEE);
        assertThat(grant.operationsAt(BUCKET, "team/a.txt"))
                .contains(FileOperation.OPEN, FileOperation.HISTORY, FileOperation.REPLACE)
                .doesNotContain(FileOperation.PURGE, FileOperation.DELETE);
    }

    @Test
    void overlappingScopesTakeTheMostHistory() {
        Grant grant = grantOf(
                new ShareScope(BUCKET, "", SharePermission.FULL, HistoryAccess.PURGE),
                new ShareScope(BUCKET, "team/", SharePermission.READ));

        assertThat(grant.historyAt(BUCKET, "team/a.txt")).isEqualTo(HistoryAccess.PURGE);
    }

    @Test
    void anIntersectionTakesTheLowerHistory() {
        Grant share = grantOf(new ShareScope(BUCKET, "", SharePermission.FULL, HistoryAccess.SEE));

        assertThat(share.intersect(Grant.UNRESTRICTED).historyAt(BUCKET, "a.txt"))
                .isEqualTo(HistoryAccess.SEE);
        assertThat(Grant.UNRESTRICTED
                        .intersect(grantOf(new ShareScope(BUCKET, "", SharePermission.FULL)))
                        .historyAt(BUCKET, "a.txt"))
                .isEqualTo(HistoryAccess.NONE);
    }

    /** The owner's own scope says only where, so a scoped owner keeps every history operation inside it. */
    @Test
    void anOwnersConnectionScopeHoldsAllOfHistory() {
        Grant owner = Grant.ofConnectionScope(BucketPath.parse(BUCKET + "/team/"));

        assertThat(owner.historyAt(BUCKET, "team/a.txt")).isEqualTo(HistoryAccess.PURGE);
        assertThat(owner.historyAt(BUCKET, "other/a.txt")).isEqualTo(HistoryAccess.NONE);
        assertThat(Grant.UNRESTRICTED.historyAt(BUCKET, "a.txt")).isEqualTo(HistoryAccess.PURGE);
    }

    @Test
    void aShareNarrowedByTheConnectionKeepsItsHistory() {
        Grant share = grantOf(new ShareScope(BUCKET, "", SharePermission.READ, HistoryAccess.SEE));

        assertThat(share.within(BucketPath.parse(BUCKET + "/team/")).historyAt(BUCKET, "team/a.txt"))
                .isEqualTo(HistoryAccess.SEE);
    }

    @Test
    void aHistoryListingIsAnsweredOnlyFromScopesThatListWithHistory() {
        Grant grant = grantOf(
                new ShareScope(BUCKET, "seen/", SharePermission.READ, HistoryAccess.SEE),
                new ShareScope(BUCKET, "plain/", SharePermission.FULL),
                new ShareScope(BUCKET, "drop/", SharePermission.WRITE_ONLY));

        assertThat(grant.historyListing().scopes())
                .extracting(ShareScope::keyPrefix)
                .containsExactly("seen/");
        assertThat(grant.highestHistory()).isEqualTo(HistoryAccess.SEE);
    }
}
