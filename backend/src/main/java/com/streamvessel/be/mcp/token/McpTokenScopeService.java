package com.streamvessel.be.mcp.token;

import com.streamvessel.be.mcp.token.dto.McpTokenDto;
import com.streamvessel.be.mcp.token.dto.McpTokenOnMyConnectionsDto;
import com.streamvessel.be.mcp.token.dto.McpTokenScopeDto;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import java.time.Clock;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

/**
 * Adds and removes places on a key or app after it was made, and shows a connection's owner the
 * keys other users hold on it. A change applies from the token's next MCP call: the bearer filter
 * reads the scope rows on every request, for a personal token and an OAuth grant alike.
 */
@Service
@RequiredArgsConstructor
public class McpTokenScopeService {

    private final McpAccessTokenRepository tokenRepository;
    private final McpTokenScopeRepository scopeRepository;
    private final McpTokenScopeChangeRepository changeRepository;
    private final S3ConnectionRepository connectionRepository;
    private final UserRepository userRepository;
    private final TokenScopeRows tokenScopeRows;
    private final Clock clock;

    /** 404 for a token {@link #lockEditable} refuses; 400 or 404 for a place a mint would refuse. */
    @Transactional
    public McpTokenDto add(User user, UUID tokenId, McpTokenScopeDto place) {
        McpAccessToken token = lockEditable(user.getId(), tokenId);
        List<McpTokenScope> rows = scopeRepository.findAllByTokenId(tokenId);
        if (rows.isEmpty()) {
            throw new McpTokenScopeConflictException(McpTokenScopeConflict.TokenUnscoped);
        }
        McpTokenScope added = tokenScopeRows.resolveOne(user, place);
        if (rows.stream().anyMatch(row -> samePlace(row, added))) {
            throw new McpTokenScopeConflictException(McpTokenScopeConflict.TokenScopeDuplicate);
        }
        if (rows.size() >= TokenScopeRows.MAX_SCOPES) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "A key may have at most " + TokenScopeRows.MAX_SCOPES + " places");
        }
        added.setTokenId(tokenId);
        McpTokenScope saved = scopeRepository.save(added);
        changeRepository.save(
                McpTokenScopeChange.of(saved, McpTokenScopeChange.Action.PLACE_ADDED, user.getId(), clock.instant()));
        return withPlaces(token, Stream.concat(rows.stream(), Stream.of(saved)).toList());
    }

    /** 404 for a token {@link #lockEditable} refuses, or a place it does not have. */
    @Transactional
    public McpTokenDto remove(User user, UUID tokenId, UUID scopeId) {
        McpAccessToken token = lockEditable(user.getId(), tokenId);
        List<McpTokenScope> rows = scopeRepository.findAllByTokenId(tokenId);
        McpTokenScope removed = rows.stream()
                .filter(row -> row.getId().equals(scopeId))
                .findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if (rows.size() == 1) {
            throw new McpTokenScopeConflictException(McpTokenScopeConflict.LastTokenScope);
        }
        scopeRepository.delete(removed);
        changeRepository.save(McpTokenScopeChange.of(
                removed, McpTokenScopeChange.Action.PLACE_REMOVED, user.getId(), clock.instant()));
        return withPlaces(token, rows.stream().filter(row -> row != removed).toList());
    }

    /**
     * Other users' live agent keys and apps that name a connection {@code ownerId} owns, each with
     * only its places on those connections. A whole-account key names no connection, so it is not
     * listed.
     */
    @Transactional(readOnly = true)
    public List<McpTokenOnMyConnectionsDto> onConnectionsOf(Long ownerId) {
        Set<UUID> owned = connectionRepository.findAllByUserId(ownerId).stream()
                .map(S3ConnectionEntity::getId)
                .collect(Collectors.toSet());
        if (owned.isEmpty()) {
            return List.of();
        }
        Map<UUID, List<McpTokenScope>> rowsByToken = scopeRepository.findAllByConnectionIdIn(owned).stream()
                .collect(Collectors.groupingBy(McpTokenScope::getTokenId));
        Instant now = clock.instant();
        List<McpAccessToken> tokens = tokenRepository.findAllById(rowsByToken.keySet()).stream()
                .filter(token -> !token.getUserId().equals(ownerId))
                .filter(token -> token.getPurpose() == McpTokenPurpose.AGENT)
                .filter(token -> token.isLiveAt(now))
                .toList();
        Map<Long, String> emails =
                userRepository
                        .findAllById(
                                tokens.stream().map(McpAccessToken::getUserId).collect(Collectors.toSet()))
                        .stream()
                        .filter(holder -> holder.getEmail() != null)
                        .collect(Collectors.toMap(User::getId, User::getEmail));
        return tokens.stream()
                .map(token -> new McpTokenOnMyConnectionsDto(
                        token.getId(),
                        emails.get(token.getUserId()),
                        token.getName(),
                        token.getKind(),
                        List.copyOf(token.getFilePermissions().granted()),
                        token.getExpiresAt(),
                        token.getLastUsedAt(),
                        rowsByToken.get(token.getId()).stream()
                                .map(McpTokenScopeDto::from)
                                .toList()))
                .sorted(Comparator.comparing(
                                McpTokenOnMyConnectionsDto::holderEmail,
                                Comparator.nullsLast(String.CASE_INSENSITIVE_ORDER))
                        .thenComparing(McpTokenOnMyConnectionsDto::name, String.CASE_INSENSITIVE_ORDER)
                        .thenComparing(dto -> dto.tokenId().toString()))
                .toList();
    }

    /** Only a live agent key or app of the user's; anything else is 404. */
    private McpAccessToken lockEditable(Long userId, UUID tokenId) {
        return tokenRepository
                .findByIdAndUserIdAndLock(tokenId, userId)
                .filter(token -> token.getPurpose() == McpTokenPurpose.AGENT)
                .filter(token -> token.isLiveAt(clock.instant()))
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    private static boolean samePlace(McpTokenScope a, McpTokenScope b) {
        return a.getConnectionId().equals(b.getConnectionId())
                && a.getBucket().equals(b.getBucket())
                && a.getKeyPrefix().equals(b.getKeyPrefix());
    }

    private static McpTokenDto withPlaces(McpAccessToken token, List<McpTokenScope> rows) {
        return McpTokenDto.from(token, rows.stream().map(McpTokenScopeDto::from).toList());
    }
}
