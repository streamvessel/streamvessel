package com.streamvessel.be.mcp.suggestion;

import com.streamvessel.be.mcp.suggestion.dto.SuggestedPlaceDto;
import com.streamvessel.be.mcp.token.McpTokenScope;
import com.streamvessel.be.mcp.token.TokenScopeRows;
import com.streamvessel.be.mcp.token.dto.McpTokenScopeDto;
import com.streamvessel.be.repository.entity.User;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Grants nothing: the consent screen checks the place again when the user approves it. */
@Service
@RequiredArgsConstructor
public class SuggestedPlaceService {

    static final Duration LIFETIME = Duration.ofMinutes(15);

    private final SuggestedPlaceRepository repository;
    private final TokenScopeRows tokenScopeRows;
    private final Clock clock;

    @Transactional
    public void suggest(User user, McpTokenScopeDto requested) {
        McpTokenScope checked = tokenScopeRows.resolveOne(user, requested);
        SuggestedPlace place = repository.findById(user.getId()).orElseGet(SuggestedPlace::new);
        place.setUserId(user.getId());
        place.setConnectionId(checked.getConnectionId());
        place.setBucket(checked.getBucket());
        place.setKeyPrefix(checked.getKeyPrefix());
        place.setExpiresAt(clock.instant().plus(LIFETIME));
        repository.save(place);
    }

    /** An expired row stays until the next pick. */
    @Transactional(readOnly = true)
    public Optional<SuggestedPlaceDto> current(Long userId) {
        Instant now = clock.instant();
        return repository
                .findById(userId)
                .filter(place -> place.getExpiresAt().isAfter(now))
                .map(SuggestedPlaceDto::from);
    }

    @Transactional
    public void clear(Long userId) {
        repository.findById(userId).ifPresent(repository::delete);
    }
}
