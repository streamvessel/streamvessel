package com.streamvessel.be.mcp.audit;

import com.streamvessel.be.mcp.audit.dto.AuditLogPage;
import com.streamvessel.be.repository.entity.User;
import jakarta.persistence.EntityManager;
import jakarta.persistence.criteria.CriteriaBuilder;
import jakarta.persistence.criteria.CriteriaQuery;
import jakarta.persistence.criteria.Root;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Reads one account's log, newest first, a page at a time, continuing from the last row read ({@link AuditLogCursor}). */
@Service
@RequiredArgsConstructor
public class AuditLogReader {

    private static final int DEFAULT_PAGE_SIZE = 50;
    private static final int MAX_PAGE_SIZE = 200;

    private static final Sort NEWEST_FIRST = Sort.by(Sort.Order.desc("createdAt"), Sort.Order.desc("id"));

    private final AuditLogRepository repository;
    private final AuditLogNames names;
    private final EntityManager entityManager;

    @Transactional(readOnly = true)
    public AuditLogPage page(User user, AuditLogFilter filter, AuditLogCursor cursor, Integer size) {
        int limit = Math.clamp(size == null ? DEFAULT_PAGE_SIZE : size, 1, MAX_PAGE_SIZE);
        List<AuditLogEntry> rows = slice(user.getId(), filter, cursor, limit + 1);
        boolean more = rows.size() > limit;
        List<AuditLogEntry> shown = more ? rows.subList(0, limit) : rows;
        AuditLogNames.Lookup lookup = names.forUser(user);
        lookup.load(shown);
        String next = more ? AuditLogCursor.after(shown.getLast()).encode() : null;
        return new AuditLogPage(shown.stream().map(lookup::describe).toList(), next);
    }

    /**
     * Up to {@code limit} rows after {@code cursor}. Its own read-only transaction when called from
     * outside, so an export borrows a pooled connection per slice and gives it back between them.
     */
    @Transactional(readOnly = true)
    public List<AuditLogEntry> slice(Long userId, AuditLogFilter filter, AuditLogCursor cursor, int limit) {
        Specification<AuditLogEntry> specification = filter.toSpecification(userId);
        if (cursor != null) {
            specification = specification.and(olderThan(cursor));
        }
        return repository.findBy(
                specification, query -> query.sortBy(NEWEST_FIRST).limit(limit).all());
    }

    /** Whether the filter matches more than {@code count} rows; reads one id past them, nothing else. */
    @Transactional(readOnly = true)
    public boolean hasRowBeyond(Long userId, AuditLogFilter filter, int count) {
        CriteriaBuilder builder = entityManager.getCriteriaBuilder();
        CriteriaQuery<UUID> query = builder.createQuery(UUID.class);
        Root<AuditLogEntry> root = query.from(AuditLogEntry.class);
        query.select(root.get("id")).where(filter.toSpecification(userId).toPredicate(root, query, builder));
        return !entityManager
                .createQuery(query)
                .setFirstResult(count)
                .setMaxResults(1)
                .getResultList()
                .isEmpty();
    }

    /** The actions in the filter's time range, for the Action filter's options. */
    @Transactional(readOnly = true)
    public List<String> actions(Long userId, AuditLogFilter filter) {
        Instant to = filter.to() == null ? AuditLogFilter.LAST_STORABLE : filter.to();
        return repository.findActions(userId, filter.from(), to);
    }

    /** Rows older than the cursor's, written so the (user_id, created_at DESC) index bounds the scan. */
    private static Specification<AuditLogEntry> olderThan(AuditLogCursor cursor) {
        return (root, query, builder) -> builder.and(
                builder.lessThanOrEqualTo(root.get("createdAt"), cursor.createdAt()),
                builder.or(
                        builder.lessThan(root.get("createdAt"), cursor.createdAt()),
                        builder.lessThan(root.get("id"), cursor.id())));
    }
}
