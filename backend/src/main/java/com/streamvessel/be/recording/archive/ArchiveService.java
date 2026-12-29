package com.streamvessel.be.recording.archive;

import com.streamvessel.be.recording.CompanyConnectionsOffException;
import com.streamvessel.be.recording.RecordingSource;
import com.streamvessel.be.recording.RecordingSources;
import com.streamvessel.be.recording.SourceUser;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.storage.azure.AzureAccount;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

/**
 * Reads and writes a recordings connection's archive rule; the worker runs it. Every method names
 * the connector its controller serves, and refuses a connection of any other.
 */
@Service
@RequiredArgsConstructor
public class ArchiveService {

    private static final String NOT_A_DESTINATION = "The destination must be one of your own S3 or Azure connections";

    public static final Set<Integer> INTERVALS = Set.of(1, 6, 12, 24, 168);
    public static final String KEEP = "KEEP";
    public static final String TRASH = "TRASH";
    public static final String DELETE = "DELETE";
    static final int MAX_PREFIX = 1023;
    static final int RECENT_FAILURES = 10;

    private final RecordingSources sources;
    private final S3ConnectionService connections;
    private final ArchiveRuleRepository rules;
    private final ArchiveItemRepository items;
    private final Clock clock;
    private final ArchiveUploads uploads;

    @Transactional(readOnly = true)
    public ArchiveRuleDto get(Long userId, UUID connectionId, Connector connector) {
        RecordingSource source = requireSource(userId, connectionId, connector);
        ArchiveRule rule = rule(userId, connectionId);
        // The worker skips such a rule, so nothing else would say why it no longer runs.
        return toDto(
                rule,
                source.offered(connectionId)
                        ? rule.getLastError()
                        : CompanyConnectionsOffException.message(source.displayName()));
    }

    // Not @Transactional: checking users calls the provider, and no connection is held across that.
    public ArchiveRuleDto save(Long userId, UUID connectionId, Connector connector, ArchiveRuleDto body) {
        RecordingSource source = requireSource(userId, connectionId, connector);
        boolean personal = source.personal(connectionId);
        if (body == null) {
            throw badRequest("A rule is required");
        }
        Connector destination = requireOwnedObjectStorage(userId, body.destinationConnectionId());
        String bucket =
                body.destinationBucket() == null ? "" : body.destinationBucket().strip();
        if (bucket.isEmpty() || bucket.length() > 255) {
            throw badRequest("destinationBucket is required");
        }
        String prefix = normalizePrefix(body.destinationPrefix());
        if (destination == Connector.AZURE && AzureAccount.hasDotSegment(prefix)) {
            throw badRequest("Azure cannot store files under a folder named “.” or “..”");
        }
        List<String> kinds = kinds(source.kinds(), body.kinds());
        List<String> requestedUsers = scopeUsers(personal, body.userIds());
        String afterCopy =
                body.afterCopy() == null ? "" : body.afterCopy().strip().toUpperCase();
        if (!KEEP.equals(afterCopy) && !TRASH.equals(afterCopy) && !DELETE.equals(afterCopy)) {
            throw badRequest("afterCopy must be KEEP, TRASH or DELETE");
        }
        // Otherwise files never archived would go with the recording.
        if (!KEEP.equals(afterCopy) && source.trashesWholeRecordings() && !kinds.containsAll(source.kinds())) {
            throw badRequest(source.displayName() + " removes a whole recording at once, so choose every kind"
                    + " of file to copy, or keep the recordings");
        }
        int trashAfterDays = body.trashAfterDays() == null ? 0 : body.trashAfterDays();
        if (trashAfterDays < 0 || trashAfterDays > 30) {
            throw badRequest("trashAfterDays must be 0 to 30");
        }
        if (body.intervalHours() == null || !INTERVALS.contains(body.intervalHours())) {
            throw badRequest("intervalHours must be one of 1, 6, 12, 24, 168");
        }
        LocalDate archiveFrom = date(body.archiveFrom());
        boolean enabled = body.enabled() == null || body.enabled();
        // Pausing stays possible, as deleting does.
        if (enabled) {
            requireOffered(source, connectionId);
        }
        // A paused rule runs nothing, so the users it already holds are kept without asking the provider.
        List<SourceUser> kept = enabled
                ? List.of()
                : rules.findBySourceConnectionIdAndUserId(connectionId, userId)
                        .map(ArchiveService::users)
                        .orElse(List.of());
        List<SourceUser> scope =
                requestedUsers == null ? null : resolveUsers(source, connectionId, requestedUsers, kept);
        String users = scope == null
                ? null
                : String.join(",", scope.stream().map(SourceUser::id).toList());

        Instant now = clock.instant();
        ArchiveRule rule = rules.findBySourceConnectionIdAndUserId(connectionId, userId)
                .orElseGet(() -> {
                    ArchiveRule created = new ArchiveRule();
                    created.setUserId(userId);
                    created.setSourceConnectionId(connectionId);
                    created.setCreatedAt(now);
                    return created;
                });
        String joinedKinds = String.join(",", kinds);
        // A wider scope must walk back over recordings the watermark already passed; the items
        // already copied keep that from copying anything twice.
        if (!archiveFrom.equals(rule.getArchiveFrom())
                || !joinedKinds.equals(rule.getKinds())
                || !Objects.equals(users, rule.getSourceUserIds())) {
            rule.setWatermark(null);
        }
        rule.setDestinationConnectionId(body.destinationConnectionId());
        rule.setDestinationBucket(bucket);
        rule.setDestinationPrefix(prefix);
        rule.setKinds(joinedKinds);
        rule.setSourceUserIds(users);
        rule.setSourceUserEmails(
                scope == null
                        ? null
                        : String.join(",", scope.stream().map(SourceUser::email).toList()));
        rule.setAfterCopy(afterCopy);
        rule.setTrashAfterDays(trashAfterDays);
        rule.setIntervalHours(body.intervalHours());
        rule.setArchiveFrom(archiveFrom);
        rule.setEnabled(enabled);
        rule.setNextRunAt(nextRun(rule, now));
        if (enabled) {
            rule.setLastError(null);
        }
        rule.setUpdatedAt(now);
        ArchiveRule saved = rules.save(rule);
        return toDto(saved, saved.getLastError());
    }

    @Transactional
    public void delete(Long userId, UUID connectionId, Connector connector) {
        requireSource(userId, connectionId, connector);
        ArchiveRule rule = rule(userId, connectionId);
        uploads.abandon(rule);
        items.deleteByRuleId(rule.getId());
        rules.delete(rule);
    }

    @Transactional
    public void runNow(Long userId, UUID connectionId, Connector connector) {
        requireOffered(requireSource(userId, connectionId, connector), connectionId);
        ArchiveRule rule = rule(userId, connectionId);
        rule.setNextRunAt(clock.instant());
        rule.setUpdatedAt(clock.instant());
        rules.save(rule);
    }

    private ArchiveRuleDto toDto(ArchiveRule rule, String lastError) {
        UUID id = rule.getId();
        Map<String, Long> counts = new HashMap<>();
        for (Object[] row : items.countByStatus(id)) {
            counts.put((String) row[0], (Long) row[1]);
        }
        long trashed = counts.getOrDefault(ArchiveItem.TRASHED, 0L);
        long deleted = counts.getOrDefault(ArchiveItem.DELETED, 0L);
        long copied = counts.getOrDefault(ArchiveItem.COPIED, 0L) + trashed + deleted;
        long failed = counts.getOrDefault(ArchiveItem.FAILED, 0L);
        List<ArchiveRuleDto.Failure> recent = items
                .findByRuleIdAndStatusOrderByUpdatedAtDesc(id, ArchiveItem.FAILED, PageRequest.of(0, RECENT_FAILURES))
                .stream()
                .map(i -> new ArchiveRuleDto.Failure(i.getName(), i.getError(), iso(i.getUpdatedAt())))
                .toList();
        return new ArchiveRuleDto(
                rule.getDestinationConnectionId(),
                rule.getDestinationBucket(),
                rule.getDestinationPrefix(),
                split(rule.getKinds()),
                rule.getSourceUserIds() == null ? null : split(rule.getSourceUserIds()),
                rule.getAfterCopy(),
                rule.getTrashAfterDays(),
                rule.getIntervalHours(),
                rule.getArchiveFrom().toString(),
                rule.isEnabled(),
                iso(rule.getNextRunAt()),
                iso(rule.getLastRunAt()),
                rule.getLastRunStatus(),
                lastError,
                copied,
                trashed,
                deleted,
                failed,
                recent,
                null,
                rule.getSourceUserIds() == null
                        ? null
                        : users(rule).stream()
                                .map(u -> new ArchiveRuleDto.User(u.id(), u.email()))
                                .toList());
    }

    /** A new rule runs now; an edited one keeps its schedule unless the new interval brings it sooner. */
    private static Instant nextRun(ArchiveRule rule, Instant now) {
        if (rule.getLastRunAt() == null) {
            return now;
        }
        Instant byInterval = rule.getLastRunAt().plus(Duration.ofHours(rule.getIntervalHours()));
        Instant earliest = byInterval.isBefore(now) ? now : byInterval;
        return rule.getNextRunAt() == null || earliest.isBefore(rule.getNextRunAt()) ? earliest : rule.getNextRunAt();
    }

    /** The caller's own connection of that connector, and its source: 404 when missing, 400 when another kind. */
    private RecordingSource requireSource(Long userId, UUID connectionId, Connector connector) {
        S3ConnectionEntity connection = connections.getConnection(userId, connectionId);
        if (Connector.orDefault(connection.getConnector()) != connector) {
            throw badRequest("That is not a " + sources.require(connector).displayName() + " connection");
        }
        return sources.require(connector);
    }

    private static void requireOffered(RecordingSource source, UUID connectionId) {
        if (!source.offered(connectionId)) {
            throw new CompanyConnectionsOffException(source.displayName());
        }
    }

    private ArchiveRule rule(Long userId, UUID connectionId) {
        return rules.findBySourceConnectionIdAndUserId(connectionId, userId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "No archive rule"));
    }

    private Connector requireOwnedObjectStorage(Long userId, UUID destinationId) {
        if (destinationId == null) {
            throw badRequest("destinationConnectionId is required");
        }
        S3ConnectionEntity destination;
        try {
            destination = connections.getConnection(userId, destinationId);
        } catch (ResponseStatusException e) {
            throw badRequest(NOT_A_DESTINATION);
        }
        if (!ConnectorGuard.isObjectStorage(destination.getConnector())) {
            throw badRequest(NOT_A_DESTINATION);
        }
        return Connector.orDefault(destination.getConnector());
    }

    static String normalizePrefix(String prefix) {
        if (prefix == null) {
            return "";
        }
        String trimmed = prefix.strip().replaceAll("/{2,}", "/");
        while (trimmed.startsWith("/")) {
            trimmed = trimmed.substring(1);
        }
        if (trimmed.isEmpty()) {
            return "";
        }
        String normalized = trimmed.endsWith("/") ? trimmed : trimmed + "/";
        if (normalized.length() > MAX_PREFIX) {
            throw badRequest("destinationPrefix is too long");
        }
        return normalized;
    }

    private static List<String> kinds(Set<String> offered, List<String> requested) {
        if (requested == null || requested.isEmpty()) {
            throw badRequest("Choose at least one kind");
        }
        Set<String> kinds = new LinkedHashSet<>();
        for (String kind : requested) {
            String upper = kind == null ? "" : kind.strip().toUpperCase();
            if (!offered.contains(upper)) {
                throw badRequest("Unknown kind: " + kind);
            }
            kinds.add(upper);
        }
        return List.copyOf(kinds);
    }

    private static List<String> scopeUsers(boolean personal, List<String> requested) {
        if (personal || requested == null) {
            return null;
        }
        List<String> ids = requested.stream()
                .filter(id -> id != null && !id.isBlank())
                .map(String::strip)
                .distinct()
                .toList();
        if (ids.isEmpty()) {
            throw badRequest("Choose at least one user, or null for everyone");
        }
        if (ids.stream().anyMatch(id -> id.contains(","))) {
            throw badRequest("A user id has no comma");
        }
        return ids;
    }

    /**
     * The rule's users: one in {@code kept} (by id, or email ignoring case) as it is, every other one
     * checked with the provider, so an enabled rule never changes while one of its users is gone.
     * Duplicates collapse by id.
     */
    private static List<SourceUser> resolveUsers(
            RecordingSource source, UUID connectionId, List<String> requested, List<SourceUser> kept) {
        List<String> toCheck =
                requested.stream().filter(entry -> find(kept, entry) == null).toList();
        Iterator<SourceUser> checked = toCheck.isEmpty()
                ? Collections.emptyIterator()
                : source.resolveUsers(connectionId, toCheck).iterator();
        Map<String, SourceUser> byId = new LinkedHashMap<>();
        for (String entry : requested) {
            SourceUser user = find(kept, entry);
            if (user == null) {
                user = checked.next();
            }
            byId.putIfAbsent(user.id(), user);
        }
        return List.copyOf(byId.values());
    }

    private static SourceUser find(List<SourceUser> users, String entry) {
        return users.stream()
                .filter(u -> u.id().equals(entry) || u.email().equalsIgnoreCase(entry))
                .findFirst()
                .orElse(null);
    }

    /** The rule's users with their emails; empty for every user or a personal connection. */
    public static List<SourceUser> users(ArchiveRule rule) {
        List<String> ids = split(rule.getSourceUserIds());
        List<String> emails = split(rule.getSourceUserEmails());
        List<SourceUser> users = new ArrayList<>(ids.size());
        for (int i = 0; i < ids.size(); i++) {
            users.add(new SourceUser(ids.get(i), i < emails.size() ? emails.get(i) : ids.get(i)));
        }
        return users;
    }

    private static LocalDate date(String value) {
        if (value == null || value.isBlank()) {
            throw badRequest("archiveFrom is required");
        }
        try {
            return LocalDate.parse(value.strip().length() > 10 ? value.strip().substring(0, 10) : value.strip());
        } catch (DateTimeParseException e) {
            throw badRequest("archiveFrom must be an ISO date");
        }
    }

    public static List<String> split(String joined) {
        return joined == null || joined.isBlank()
                ? List.of()
                : Arrays.stream(joined.split(",")).filter(s -> !s.isBlank()).toList();
    }

    private static String iso(Instant instant) {
        return instant == null ? null : instant.toString();
    }

    private static ResponseStatusException badRequest(String message) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
    }
}
