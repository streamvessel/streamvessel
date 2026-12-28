package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;

class RunGateTest {

    private final RunGate gate = new RunGate();

    @Test
    void aNewRunOnTheSameThreadTakesOverOnceTheOldOneHasFinished() throws Exception {
        AtomicBoolean superseded = new AtomicBoolean();
        ActiveRun old = gate.admit(1L, "a", () -> {}, untaken -> superseded.set(true));
        Thread finishing = Thread.ofVirtual().start(() -> {
            while (!superseded.get()) {
                Thread.onSpinWait();
            }
            gate.finish(old);
        });

        ActiveRun taking = gate.admit(1L, "a", () -> {}, untaken -> {});
        finishing.join();

        assertThat(superseded).isTrue();
        assertThat(gate.find(1L, "a")).contains(taking);
    }

    /** Two tabs on two conversations both keep their runs. */
    @Test
    void aRunOnAnotherThreadLeavesTheFirstAlone() {
        AtomicBoolean superseded = new AtomicBoolean();
        ActiveRun first = gate.admit(1L, "a", () -> {}, untaken -> superseded.set(true));

        ActiveRun second = gate.admit(1L, "b", () -> {}, untaken -> {});

        assertThat(superseded).isFalse();
        assertThat(gate.find(1L, "a")).contains(first);
        assertThat(gate.find(1L, "b")).contains(second);
    }

    @Test
    void aThirdThreadOfOneUserIsBusyAndSaysWhenToRetry() {
        gate.admit(1L, "a", () -> {}, untaken -> {});
        gate.admit(1L, "b", () -> {}, untaken -> {});

        assertThatThrownBy(() -> gate.admit(1L, "c", () -> {}, untaken -> {}))
                .isInstanceOfSatisfying(
                        AssistantBusyException.class,
                        busy -> assertThat(busy.retryAfter()).isEqualTo(AssistantBusyException.RETRY_AFTER));
    }

    @Test
    void anOldRunThatDoesNotFinishInTimeLeavesTheNewOneBusy() {
        gate.admit(1L, "a", () -> {}, untaken -> {});

        assertThatThrownBy(() -> gate.admit(1L, "a", () -> {}, untaken -> {}))
                .isInstanceOfSatisfying(
                        AssistantBusyException.class,
                        busy -> assertThat(busy.retryAfter()).isEqualTo(RunGate.TAKEOVER_WAIT));
    }

    @Test
    void aTakenOverRunGivesBackTheMessagesItNeverTook() {
        java.util.List<String> given = new java.util.ArrayList<>();
        ActiveRun old = gate.admit(1L, "a", () -> {}, given::addAll);
        old.queue(new ActiveRun.QueuedMessage("q1", "one"));
        old.queue(new ActiveRun.QueuedMessage("q2", "two"));

        old.supersede();

        assertThat(given).containsExactly("q1", "q2");
    }

    @Test
    void aStaleRunFinishingNeverFreesThePlaceOfTheRunThatTookOver() {
        ActiveRun old = gate.admit(1L, "a", () -> {}, untaken -> {});
        gate.finish(old);
        ActiveRun current = gate.admit(1L, "a", () -> {}, untaken -> {});

        gate.finish(old);

        assertThat(gate.find(1L, "a")).contains(current);
    }

    @Test
    void eightInAllCountingTestsAndTheNinthIsBusy() {
        for (long user = 1; user <= 7; user++) {
            gate.admit(user, "t", () -> {}, untaken -> {});
        }
        try (RunGate.Slot test = gate.admitTest(8L)) {
            assertThatThrownBy(() -> gate.admit(9L, "t", () -> {}, untaken -> {}))
                    .isInstanceOf(AssistantBusyException.class);
            assertThatThrownBy(() -> gate.admitTest(9L)).isInstanceOf(AssistantBusyException.class);
        }
        gate.admit(9L, "t", () -> {}, untaken -> {});
    }

    @Test
    void aTestDoesNotCollideWithTheUsersOwnRun() {
        gate.admit(1L, "t", () -> {}, untaken -> {});

        try (RunGate.Slot test = gate.admitTest(1L)) {
            assertThatThrownBy(() -> gate.admitTest(1L)).isInstanceOf(AssistantBusyException.class);
        }
    }

    @Test
    void aModelListNeverWaitsOnTheUsersTestAndANewerOneAbortsTheOlder() {
        java.util.concurrent.atomic.AtomicInteger aborted = new java.util.concurrent.atomic.AtomicInteger();
        try (RunGate.Slot test = gate.admitTest(1L);
                RunGate.Slot first = gate.admitList(1L, aborted::incrementAndGet)) {
            try (RunGate.Slot second = gate.admitList(1L, () -> {})) {
                assertThat(aborted).hasValue(1);
            }
            // The older list's slot closing late frees nothing the newer one holds.
        }
        try (RunGate.Slot again = gate.admitList(1L, aborted::incrementAndGet)) {
            assertThat(aborted).hasValue(1);
        }
    }

    @Test
    void modelListsCountInTheEight() {
        for (long user = 1; user <= 7; user++) {
            gate.admit(user, "t", () -> {}, untaken -> {});
        }
        try (RunGate.Slot list = gate.admitList(8L, () -> {})) {
            assertThatThrownBy(() -> gate.admitTest(9L)).isInstanceOf(AssistantBusyException.class);
            assertThatThrownBy(() -> gate.admitList(9L, () -> {})).isInstanceOf(AssistantBusyException.class);
        }
        gate.admitList(9L, () -> {}).close();
    }

    @Test
    void anotherUsersThreadIsNeverFound() {
        gate.admit(1L, "shared-id", () -> {}, untaken -> {});

        assertThat(gate.find(2L, "shared-id")).isEmpty();
    }

    @Test
    void aMessageIsEitherTakenOrRefusedNeverDropped() {
        ActiveRun run = gate.admit(1L, "t", () -> {}, untaken -> {});
        assertThat(run.queue(new ActiveRun.QueuedMessage("m1", "also this"))).isEqualTo(ActiveRun.Queueing.QUEUED);

        assertThat(run.finishIfIdle()).isFalse();
        assertThat(run.takeQueued())
                .extracting(ActiveRun.QueuedMessage::messageId)
                .containsExactly("m1");
        assertThat(run.finishIfIdle()).isTrue();
        assertThat(run.queue(new ActiveRun.QueuedMessage("m2", "too late")))
                .isEqualTo(ActiveRun.Queueing.RUN_NOT_ACTIVE);
    }

    @Test
    void stopRefusesLaterMessagesAndAbortsTheCall() {
        AtomicBoolean aborted = new AtomicBoolean();
        ActiveRun run = gate.admit(1L, "t", () -> aborted.set(true), untaken -> {});

        run.stop();

        assertThat(aborted).isTrue();
        assertThat(run.stopped()).isTrue();
        assertThat(run.queue(new ActiveRun.QueuedMessage("m", "x"))).isEqualTo(ActiveRun.Queueing.RUN_NOT_ACTIVE);
    }
}
