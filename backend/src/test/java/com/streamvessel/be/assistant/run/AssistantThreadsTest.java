package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.assistant.aiservice.ChatTurn;
import org.junit.jupiter.api.Test;

class AssistantThreadsTest {

    private final AssistantThreads threads = new AssistantThreads();

    @Test
    void aUserKeepsAtMostTenThreadsAndTheOldestGoes() throws Exception {
        for (int i = 0; i < AssistantThreads.MAX_THREADS_PER_USER + 2; i++) {
            threads.findOrStart(42L, "t" + i);
            Thread.sleep(2);
        }

        assertThat(threads.find(42L, "t0")).isEmpty();
        assertThat(threads.find(42L, "t1")).isEmpty();
        assertThat(threads.find(42L, "t11")).isPresent();
    }

    @Test
    void pastTheTotalTheHeaviestUserLosesTheirThreadsFirst() {
        threads.findOrStart(7L, "small").add(new ChatTurn.UserText("hello"));
        String big = "x".repeat(190_000);
        for (int i = 0; i < AssistantThreads.MAX_THREADS_PER_USER; i++) {
            AssistantThread thread = threads.findOrStart(42L, "big" + i);
            for (int j = 0; j < 9; j++) {
                thread.add(new ChatTurn.UserText(big));
            }
        }
        for (int user = 100; user < 110; user++) {
            AssistantThread thread = threads.findOrStart((long) user, "big");
            for (int j = 0; j < 9; j++) {
                thread.add(new ChatTurn.UserText(big));
            }
        }

        assertThat(threads.find(7L, "small")).isPresent();
    }

    @Test
    void trimmingKeepsTheCurrentExchangeAndSaysWhenItAloneIsTooLong() {
        AssistantThread thread = new AssistantThread(42L, "t");
        thread.startExchange();
        thread.add(new ChatTurn.UserText("old " + "x".repeat(100)));
        thread.startExchange();
        thread.add(new ChatTurn.UserText("new"));

        assertThat(thread.trimTo(10)).isTrue();
        assertThat(thread.turns()).singleElement().isEqualTo(new ChatTurn.UserText("new"));
        thread.add(new ChatTurn.UserText("y".repeat(50)));
        assertThat(thread.trimTo(10)).isFalse();
        assertThat(thread.turns()).hasSize(2);
    }

    @Test
    void theSizeFollowsEveryAddAndTrim() {
        AssistantThread thread = new AssistantThread(42L, "t");
        thread.startExchange();
        thread.add(new ChatTurn.UserText("x".repeat(100)));
        thread.add(new ChatTurn.ToolOutcome("c1", "y".repeat(20), false));
        assertThat(thread.size()).isEqualTo(120);

        thread.startExchange();
        thread.add(new ChatTurn.UserText("new"));
        thread.trimTo(10);

        assertThat(thread.size()).isEqualTo(3);
    }
}
