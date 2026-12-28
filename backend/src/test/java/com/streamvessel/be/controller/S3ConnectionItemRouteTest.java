package com.streamvessel.be.controller;

import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.StorageItemService;
import com.streamvessel.be.service.account.ConnectionGrants;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * {@code GET /api/s3/connections/{id}/item} over Spring MVC: the JSON the web app reads
 * ({@code isFolder}, never {@code folder}), "missing" as a 200, and the refusals a client sees.
 */
class S3ConnectionItemRouteTest {

    private static final UUID CONNECTION = UUID.randomUUID();
    private static final String BUCKET = "bucket";
    private static final String ROUTE = "/api/s3/connections/" + CONNECTION + "/item";

    private final AuthService authService = mock(AuthService.class);
    private final StorageGateway owner = mock(StorageGateway.class);
    private final MockMvc mvc = MockMvcBuilders.standaloneSetup(new S3ConnectionController(
                    authService,
                    mock(S3ConnectionService.class),
                    mock(ConnectionShareService.class),
                    mock(ConnectionGrants.class),
                    new StorageItemService()))
            .build();

    private static StorageException notFound() {
        return StorageException.service("NotFound", 404, "Not Found", null);
    }

    private void asOwner() {
        when(owner.permissionAt(anyString(), anyString())).thenReturn(SharePermission.FULL);
        when(authService.getS3Client(CONNECTION, BUCKET)).thenReturn(owner);
    }

    @Test
    void aFileIsAnsweredWithItsRevisionAndLevel() throws Exception {
        asOwner();
        Map<String, Object> raw = new LinkedHashMap<>();
        raw.put("Content-Length", 12L);
        raw.put("ETag", "\"v1\"");
        raw.put("Content-Type", "text/markdown");
        when(owner.getObjectMetadata(BUCKET, "docs/a.md")).thenReturn(new ObjectMeta(raw, Map.of(), null));

        mvc.perform(get(ROUTE).param("bucket", BUCKET).param("key", "docs/a.md"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.exists").value(true))
                .andExpect(jsonPath("$.isFolder").value(false))
                .andExpect(jsonPath("$.folder").doesNotExist())
                .andExpect(jsonPath("$.size").value(12))
                .andExpect(jsonPath("$.etag").value("\"v1\""))
                .andExpect(jsonPath("$.contentType").value("text/markdown"))
                .andExpect(jsonPath("$.permission").value("FULL"));
    }

    @Test
    void aFolderAndAMissingKeyAreAnswersNotErrors() throws Exception {
        asOwner();
        when(owner.getObjectMetadata(BUCKET, "docs")).thenThrow(notFound());
        when(owner.listPage(BUCKET, "docs/", "/", 1, null))
                .thenReturn(new ObjectPage(
                        List.of(new S3ObjectBrief(BUCKET, "docs/a.md", 1L, new Date())), List.of(), null));
        when(owner.getObjectMetadata(BUCKET, "gone.md")).thenThrow(notFound());
        when(owner.listPage(BUCKET, "gone.md/", "/", 1, null)).thenReturn(new ObjectPage(List.of(), List.of(), null));

        mvc.perform(get(ROUTE).param("bucket", BUCKET).param("key", "docs"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.exists").value(true))
                .andExpect(jsonPath("$.isFolder").value(true));
        mvc.perform(get(ROUTE).param("bucket", BUCKET).param("key", "gone.md"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.exists").value(false))
                .andExpect(jsonPath("$.isFolder").value(false));
    }

    @Test
    void aBlankKeyIsRefusedWith400() throws Exception {
        asOwner();

        mvc.perform(get(ROUTE).param("bucket", BUCKET).param("key", "/")).andExpect(status().isBadRequest());
    }

    @Test
    void aKeyOutsideAShareRecipientsGrantIsRefusedWith403() throws Exception {
        when(owner.permissionAt(anyString(), anyString())).thenReturn(SharePermission.FULL);
        when(authService.getS3Client(CONNECTION, BUCKET))
                .thenReturn(new ScopedStorageGateway(
                        owner, new Grant(List.of(new ShareScope(BUCKET, "team/", SharePermission.READ)))));

        mvc.perform(get(ROUTE).param("bucket", BUCKET).param("key", "other/a.md"))
                .andExpect(status().isForbidden());
    }
}
