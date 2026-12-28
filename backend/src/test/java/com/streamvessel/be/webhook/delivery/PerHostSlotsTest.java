package com.streamvessel.be.webhook.delivery;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class PerHostSlotsTest {

    private final PerHostSlots slots = new PerHostSlots(2);

    @Test
    void aHostGetsAtMostItsLimitAndOtherHostsAreUnaffected() {
        assertThat(slots.tryAcquire("a.test")).isTrue();
        assertThat(slots.tryAcquire("a.test")).isTrue();
        assertThat(slots.tryAcquire("a.test")).isFalse();
        assertThat(slots.tryAcquire("b.test")).isTrue();

        assertThat(slots.full()).containsExactly("a.test");
    }

    @Test
    void releasingFreesOneSlotAndNeverGoesBelowNone() {
        slots.tryAcquire("a.test");
        slots.tryAcquire("a.test");

        slots.release("a.test");
        assertThat(slots.full()).isEmpty();
        assertThat(slots.tryAcquire("a.test")).isTrue();

        slots.release("a.test");
        slots.release("a.test");
        slots.release("a.test");
        slots.release("unknown.test");
        assertThat(slots.tryAcquire("a.test")).isTrue();
        assertThat(slots.tryAcquire("a.test")).isTrue();
        assertThat(slots.tryAcquire("a.test")).isFalse();
    }
}
