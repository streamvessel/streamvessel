package com.streamvessel.be.activity;

import com.streamvessel.be.activity.dto.ConnectionActivityEntryDto;
import com.streamvessel.be.activity.dto.ConnectionActivityPageDto;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.account.S3ConnectionService;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Limit;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

/** Reads a connection's activity for its owner; see docs/design-notes/connection-activity.md. */
@Service
@RequiredArgsConstructor
public class ConnectionActivityService {

    public static final int PAGE_SIZE = 50;

    private final ConnectionActivityRepository repository;
    private final S3ConnectionService s3ConnectionService;
    private final UserRepository userRepository;

    /**
     * One page, newest first, of rows older than {@code before} (the first page without it). Anyone
     * but the owner gets the 404 a missing connection gives.
     */
    @Transactional(readOnly = true)
    public ConnectionActivityPageDto page(Long userId, UUID connectionId, Long before, Integer limit) {
        int size = limit == null ? PAGE_SIZE : limit;
        if (size < 1 || size > PAGE_SIZE) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "limit must be between 1 and " + PAGE_SIZE);
        }
        s3ConnectionService.getConnection(userId, connectionId);
        // One more than asked says whether another page follows.
        Limit fetch = Limit.of(size + 1);
        List<ConnectionActivity> rows = before == null
                ? repository.findByConnectionIdOrderByIdDesc(connectionId, fetch)
                : repository.findByConnectionIdAndIdLessThanOrderByIdDesc(connectionId, before, fetch);
        boolean more = rows.size() > size;
        List<ConnectionActivity> shown = more ? rows.subList(0, size) : rows;
        Map<Long, User> actors =
                userRepository
                        .findAllById(shown.stream()
                                .map(ConnectionActivity::getActorUserId)
                                .distinct()
                                .toList())
                        .stream()
                        .collect(Collectors.toMap(User::getId, Function.identity()));
        List<ConnectionActivityEntryDto> entries = shown.stream()
                .map(row -> toDto(row, actors.get(row.getActorUserId())))
                .toList();
        return new ConnectionActivityPageDto(entries, more ? shown.getLast().getId() : null);
    }

    private static ConnectionActivityEntryDto toDto(ConnectionActivity row, User actor) {
        return new ConnectionActivityEntryDto(
                row.getId(),
                row.getAt(),
                row.getAction(),
                row.getOutcome(),
                row.getActorKind(),
                actor == null ? null : displayName(actor),
                actor == null ? null : actor.getEmail(),
                row.getChannel(),
                row.getTokenName(),
                row.getBucket(),
                row.getObjectKey(),
                row.getVersionId(),
                row.getVersionLastModified(),
                row.getRecipientEmail(),
                row.getHistoryAccess());
    }

    private static String displayName(User user) {
        String name = String.join(
                        " ",
                        user.getFirstName() == null ? "" : user.getFirstName(),
                        user.getLastName() == null ? "" : user.getLastName())
                .trim();
        return name.isEmpty() ? null : name;
    }
}
