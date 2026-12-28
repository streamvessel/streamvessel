package com.streamvessel.be.controller.dto.settings;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.SharedConnection;
import com.streamvessel.be.util.BucketPath;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * What a recipient is told about a connection shared with them. The share rows record what the
 * owner chose; the grant is what those rows amount to once narrowed to the connection's own
 * scope. Anything describing what the caller may do has to come from the second, or the client
 * offers actions every request then refuses.
 */
class SharedConnectionDtoTest {

    private static final String BUCKET = "shared-bucket";

    private static ConnectionShareEntity share(String bucket, String prefix, SharePermission permission) {
        ConnectionShareEntity row = new ConnectionShareEntity();
        row.setId(UUID.randomUUID());
        row.setBucket(bucket);
        row.setKeyPrefix(prefix);
        row.setPermission(permission);
        return row;
    }

    private static S3ConnectionDto dtoFor(String bucketPath, ConnectionShareEntity... rows) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(UUID.randomUUID());
        connection.setUserId(1L);
        connection.setBucketPath(bucketPath);
        Grant grant = new Grant(List.of(rows).stream()
                        .map(r -> new com.streamvessel.be.service.share.ShareScope(
                                r.getBucket(), r.getKeyPrefix(), r.getPermission()))
                        .toList())
                .within(BucketPath.parse(bucketPath));
        return S3ConnectionDto.fromSharedConnection(
                new SharedConnection(connection, "owner@test.com", List.of(rows), grant));
    }

    /**
     * The owner shared a whole bucket at FULL, then narrowed the connection past it, leaving only
     * a READ share inside the new scope. Reading the level off the rows would badge FULL and put
     * delete affordances on a folder the storage layer refuses to delete from.
     */
    @Test
    void theReportedLevelComesFromWhatSurvivesTheNarrowing() {
        S3ConnectionDto dto = dtoFor(
                BUCKET + "/alpha/",
                share("other-bucket", "", SharePermission.FULL),
                share(BUCKET, "alpha/x/", SharePermission.READ));

        assertThat(dto.getPermission()).isEqualTo(SharePermission.READ);
        assertThat(dto.getBucketPath()).isEqualTo(BUCKET + "/alpha/x/");
    }

    @Test
    void anUnscopedConnectionReportsTheHighestLevelSharedAsBefore() {
        S3ConnectionDto dto =
                dtoFor(null, share(BUCKET, "a/", SharePermission.READ), share(BUCKET, "b/", SharePermission.FULL));

        assertThat(dto.getPermission()).isEqualTo(SharePermission.FULL);
    }

    /** A share wider than the connection keeps its level — narrowing moves where, not what. */
    @Test
    void aShareNarrowedButNotDroppedKeepsItsLevel() {
        S3ConnectionDto dto = dtoFor(BUCKET + "/alpha/", share(BUCKET, "", SharePermission.FULL));

        assertThat(dto.getPermission()).isEqualTo(SharePermission.FULL);
        assertThat(dto.getBucketPath()).isEqualTo(BUCKET + "/alpha/");
    }
}
