package com.streamvessel.be.mcp.audit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

class AuditLogFilterTest {

    private static final Instant NOW = Instant.parse("2026-12-15T12:00:00Z");

    @Test
    void withNoRangeItReadsTheLastThirtyDays() {
        AuditLogFilter filter = AuditLogFilter.of(null, null, null, null, null, null, null, null, NOW);

        assertThat(filter.from()).isEqualTo(Instant.parse("2026-11-15T12:00:00Z"));
        assertThat(filter.to()).isNull();
        assertThat(filter.actions()).isEmpty();
        assertThat(filter.withoutToken()).isFalse();
    }

    @Test
    void withOnlyAnEndItReadsTheThirtyDaysBeforeIt() {
        Instant end = Instant.parse("2026-06-01T00:00:00Z");
        AuditLogFilter filter = AuditLogFilter.of(null, end, null, null, null, null, null, null, NOW);

        assertThat(filter.from()).isEqualTo(Instant.parse("2026-05-02T00:00:00Z"));
        assertThat(filter.to()).isEqualTo(end);
    }

    @Test
    void aTimeTheDatabaseCannotStoreIsRefused() {
        Instant ancient = Instant.parse("-200000-01-01T00:00:00Z");
        Instant far = Instant.parse("+20000-01-01T00:00:00Z");

        assertThatThrownBy(() -> AuditLogFilter.of(ancient, null, null, null, null, null, null, null, NOW))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("400");
        assertThatThrownBy(() -> AuditLogFilter.of(null, far, null, null, null, null, null, null, NOW))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("400");
        assertThatThrownBy(() -> AuditLogFilter.of(null, Instant.MIN, null, null, null, null, null, null, NOW))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("400");
    }

    @Test
    void aRangeThatEndsBeforeItStartsIsRefused() {
        assertThatThrownBy(() -> AuditLogFilter.of(NOW, NOW.minusSeconds(1), null, null, null, null, null, null, NOW))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("400");
    }

    @Test
    void readsOutcomesInAnyCaseAndRefusesUnknownOnes() {
        AuditLogFilter filter =
                AuditLogFilter.of(null, null, null, List.of("ok", "REFUSED"), null, null, null, null, NOW);
        assertThat(filter.outcomes()).containsExactlyInAnyOrder(AuditOutcome.OK, AuditOutcome.REFUSED);

        assertThatThrownBy(() -> AuditLogFilter.of(null, null, null, List.of("MAYBE"), null, null, null, null, NOW))
                .isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void noneNamesTheRowsNoTokenWrote() {
        UUID token = UUID.randomUUID();

        AuditLogFilter filter =
                AuditLogFilter.of(null, null, null, null, List.of("none", token.toString()), null, null, null, NOW);

        assertThat(filter.withoutToken()).isTrue();
        assertThat(filter.tokenIds()).containsExactly(token);
    }

    @Test
    void anIdThatIsNotOneIsRefused() {
        assertThatThrownBy(() -> AuditLogFilter.of(null, null, null, null, null, List.of("nope"), null, null, NOW))
                .isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void blankTextIsNoFilterAndLongTextIsRefused() {
        AuditLogFilter filter = AuditLogFilter.of(null, null, null, null, null, null, " ", "  ", NOW);
        assertThat(filter.bucket()).isNull();
        assertThat(filter.search()).isNull();

        String tooLong = "x".repeat(AuditLogFilter.MAX_SEARCH + 1);
        assertThatThrownBy(() -> AuditLogFilter.of(null, null, null, null, null, null, null, tooLong, NOW))
                .isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void tooManyValuesForOneParameterAreRefused() {
        List<String> many = Collections.nCopies(AuditLogFilter.MAX_VALUES + 1, "read_object");

        assertThatThrownBy(() -> AuditLogFilter.of(null, null, many, null, null, null, null, null, NOW))
                .isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void likeWildcardsInTheSearchAreLiteral() {
        assertThat(AuditLogFilter.escapeLike("50%_off\\")).isEqualTo("50\\%\\_off\\\\");
    }
}
