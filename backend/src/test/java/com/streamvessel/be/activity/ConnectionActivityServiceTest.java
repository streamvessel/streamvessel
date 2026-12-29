package com.streamvessel.be.activity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.activity.dto.ConnectionActivityPageDto;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.account.S3ConnectionService;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.stream.LongStream;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Limit;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class ConnectionActivityServiceTest {

    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private final ConnectionActivityRepository repository = mock(ConnectionActivityRepository.class);
    private final S3ConnectionService connections = mock(S3ConnectionService.class);
    private final UserRepository users = mock(UserRepository.class);
    private final ConnectionActivityService service = new ConnectionActivityService(repository, connections, users);

    private static ConnectionActivity row(long id) {
        ConnectionActivity row = ConnectionActivity.of(
                new ConnectionActor(CONNECTION, 1L, 2L, ActorKind.RECIPIENT, ActivityChannel.WEB, null, null),
                ConnectionActivityAction.RESTORE,
                ConnectionActivityOutcome.COMPLETED,
                "b",
                "a.txt",
                "v" + id,
                Instant.parse("2026-12-20T08:00:00Z"),
                Instant.parse("2026-12-27T10:00:00Z").plusSeconds(id));
        row.setId(id);
        return row;
    }

    private static List<ConnectionActivity> rows(long newest, int count) {
        return LongStream.range(0, count).mapToObj(i -> row(newest - i)).toList();
    }

    @Test
    void aFullPageSaysWhereTheNextOneStarts() {
        when(repository.findByConnectionIdOrderByIdDesc(CONNECTION, Limit.of(51)))
                .thenReturn(rows(100, 51));
        User recipient = new User();
        recipient.setId(2L);
        recipient.setEmail("r@test.com");
        recipient.setFirstName("Rae");
        when(users.findAllById(List.of(2L))).thenReturn(List.of(recipient));

        ConnectionActivityPageDto page = service.page(1L, CONNECTION, null, null);

        assertThat(page.entries()).hasSize(50);
        assertThat(page.entries().getFirst().id()).isEqualTo(100L);
        assertThat(page.entries().getFirst().actorName()).isEqualTo("Rae");
        assertThat(page.entries().getFirst().actorEmail()).isEqualTo("r@test.com");
        assertThat(page.nextBefore()).isEqualTo(51L);
    }

    @Test
    void theLastPageHasNoNextOne() {
        when(repository.findByConnectionIdAndIdLessThanOrderByIdDesc(CONNECTION, 51L, Limit.of(51)))
                .thenReturn(rows(50, 3));

        ConnectionActivityPageDto page = service.page(1L, CONNECTION, 51L, null);

        assertThat(page.entries()).hasSize(3);
        assertThat(page.nextBefore()).isNull();
        // An account that is gone reads with no name.
        assertThat(page.entries().getFirst().actorEmail()).isNull();
    }

    @Test
    void anyoneButTheOwnerGetsTheMissingConnections404() {
        when(connections.getConnection(3L, CONNECTION)).thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND));

        assertThatThrownBy(() -> service.page(3L, CONNECTION, null, null))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND));
        verify(repository, never()).findByConnectionIdOrderByIdDesc(any(), any());
    }

    @Test
    void aLimitAboveFiftyIsABadRequest() {
        assertThatThrownBy(() -> service.page(1L, CONNECTION, null, 51))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST));
    }
}
