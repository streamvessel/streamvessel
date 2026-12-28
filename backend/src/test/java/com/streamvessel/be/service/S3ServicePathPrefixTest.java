package com.streamvessel.be.service;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.service.model.ListMode;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

class S3ServicePathPrefixTest {

    @ParameterizedTest
    @NullAndEmptySource
    void nullOrEmptyPathListsTheBucketRoot(String path) {
        StorageGateway gw = gateway();

        new S3Service().listPage(gw, "bucket", path, ListMode.FOLDERS, 1000, null);

        verify(gw).listPage("bucket", "", "/", 1000, null);
    }

    @ParameterizedTest
    @ValueSource(strings = {"a", "a/"})
    void folderPathGetsExactlyOneTrailingSlash(String path) {
        StorageGateway gw = gateway();

        new S3Service().listPage(gw, "bucket", path, ListMode.FOLDERS, 1000, null);

        verify(gw).listPage("bucket", "a/", "/", 1000, null);
    }

    // A space is a legal S3 folder name, so it must not collapse to the bucket root.
    @Test
    void whitespacePathIsAFolderName() {
        StorageGateway gw = gateway();

        new S3Service().listPage(gw, "bucket", " ", ListMode.FOLDERS, 1000, null);

        verify(gw).listPage("bucket", " /", "/", 1000, null);
    }

    private static StorageGateway gateway() {
        StorageGateway gw = mock(StorageGateway.class);
        when(gw.listPage(any(), any(), any(), anyInt(), any())).thenReturn(new ObjectPage(List.of(), List.of(), null));
        return gw;
    }
}
