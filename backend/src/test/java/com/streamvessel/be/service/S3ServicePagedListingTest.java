package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.ListPageDto;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.service.model.ListMode;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Date;
import java.util.List;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

/** The paged listing answers one provider page per request. */
class S3ServicePagedListingTest {

    private final S3Service service = new S3Service();
    private final StorageGateway gw = mock(StorageGateway.class);

    private static List<S3ObjectBrief> objects(int count) {
        return IntStream.range(0, count)
                .mapToObj(i -> new S3ObjectBrief("b", "chunks/" + i, 1L, new Date()))
                .toList();
    }

    @Test
    void theFolderRowRidesOnlyTheFirstPage() {
        when(gw.listPage("b", "big/", "/", 2, null)).thenReturn(new ObjectPage(objects(2), List.of(), "t1"));
        when(gw.listPage("b", "big/", "/", 2, "t1")).thenReturn(new ObjectPage(objects(1), List.of(), null));

        ListPageDto first = service.listPage(gw, "b", "big", ListMode.CHILDREN, 2, null);
        ListPageDto second = service.listPage(gw, "b", "big", ListMode.CHILDREN, 2, "t1");

        assertThat(first.items()).extracting(S3ObjectBrief::getKey).contains("big/");
        assertThat(first.nextContinuationToken()).isEqualTo("t1");
        assertThat(second.items()).extracting(S3ObjectBrief::getKey).containsExactly("chunks/0");
        assertThat(second.nextContinuationToken()).isNull();
    }

    @Test
    void theRootListsTheWholeBucket() {
        when(gw.listPage("b", "", "/", 1000, null)).thenReturn(new ObjectPage(List.of(), List.of("a/"), null));

        ListPageDto page = service.listPage(gw, "b", null, ListMode.CHILDREN, 1000, null);

        assertThat(page.items()).extracting(S3ObjectBrief::getKey).containsExactly("a/", "");
    }

    @Test
    void aFoldersPageCarriesNoObjectsAndNoFolderRow() {
        when(gw.listPage("b", "big/", "/", 1000, "t1"))
                .thenReturn(new ObjectPage(objects(999), List.of("big/sub/"), "t2"));

        ListPageDto page = service.listPage(gw, "b", "big", ListMode.FOLDERS, 1000, "t1");

        assertThat(page.items()).extracting(S3ObjectBrief::getKey).containsExactly("big/sub/");
        assertThat(page.nextContinuationToken()).isEqualTo("t2");
    }

    @Test
    void allListsWithoutADelimiterAndCarriesNoFolderRow() {
        when(gw.listPage("b", "big/", null, 1000, null)).thenReturn(new ObjectPage(objects(2), List.of(), "t1"));

        ListPageDto page = service.listPage(gw, "b", "big", ListMode.ALL, 1000, null);

        assertThat(page.items()).extracting(S3ObjectBrief::getKey).containsExactly("chunks/0", "chunks/1");
        assertThat(page.nextContinuationToken()).isEqualTo("t1");
    }

    @Test
    void aPageLargerThanTheProviderCeilingIsRefused() {
        assertThatThrownBy(() -> service.listPage(gw, "b", "big", ListMode.CHILDREN, S3Service.MAX_PAGE_SIZE + 1, null))
                .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> service.listPage(gw, "b", "big", ListMode.ALL, 0, null))
                .isInstanceOf(ResponseStatusException.class);
        verify(gw, never()).listPage(any(), any(), any(), anyInt(), any());
    }
}
