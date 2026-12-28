package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.StorageItemService;
import com.streamvessel.be.service.model.StorageItem;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;

/**
 * The lookup against a real provider: what it answers a HEAD on a key with no object is what tells
 * a folder from nothing, and no stub can say what that answer is.
 */
class StorageItemServiceIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "storage-item-it";
    private static final byte[] CONTENT = "# Guide\n".getBytes(StandardCharsets.UTF_8);

    private final StorageItemService service = new StorageItemService();

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        adminS3()
                .putObject(
                        b -> b.bucket(BUCKET).key("docs/guide.md").contentType("text/markdown"),
                        RequestBody.fromBytes(CONTENT));
        adminS3().putObject(b -> b.bucket(BUCKET).key("team/notes/a.md"), RequestBody.fromBytes(CONTENT));
    }

    @Test
    void anObjectIsDescribedWithItsSizeRevisionAndTheOwnersLevel() {
        StorageItem item = service.describe(gateway(), BUCKET, "docs/guide.md");

        assertThat(item.exists()).isTrue();
        assertThat(item.folder()).isFalse();
        assertThat(item.size()).isEqualTo(CONTENT.length);
        assertThat(item.etag()).isNotBlank();
        assertThat(item.contentType()).isEqualTo("text/markdown");
        assertThat(item.lastModified()).isNotNull();
        assertThat(item.permission()).isEqualTo(SharePermission.FULL);
    }

    @Test
    void aFolderWithNoMarkerObjectIsAFolder() {
        StorageItem item = service.describe(gateway(), BUCKET, "docs");

        assertThat(item.exists()).isTrue();
        assertThat(item.folder()).isTrue();
    }

    @Test
    void aKeyWithNothingThereIsMissing() {
        StorageItem item = service.describe(gateway(), BUCKET, "docs/gone.md");

        assertThat(item.exists()).isFalse();
        // The level a write there would have: the owner's own.
        assertThat(item.permission()).isEqualTo(SharePermission.FULL);
    }

    @Test
    void aShareRecipientIsAnsweredAtTheirGrantsLevel() {
        var recipient = new ScopedStorageGateway(
                gateway(), new Grant(List.of(new ShareScope(BUCKET, "team/", SharePermission.READ))));

        StorageItem file = service.describe(recipient, BUCKET, "team/notes/a.md");
        StorageItem missing = service.describe(recipient, BUCKET, "team/notes/gone.md");
        StorageItem above = service.describe(recipient, BUCKET, "team");

        assertThat(file.permission()).isEqualTo(SharePermission.READ);
        assertThat(missing.exists()).isFalse();
        assertThat(above.folder()).isTrue();
    }
}
