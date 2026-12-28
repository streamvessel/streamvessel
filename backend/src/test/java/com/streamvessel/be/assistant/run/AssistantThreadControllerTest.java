package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.aiservice.ChatTurn;
import com.streamvessel.be.assistant.run.dto.QueuedMessageRequest;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.AuthService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

/** A thread is found by the signed-in user and its id together: another user's is never reached. */
class AssistantThreadControllerTest {

    private final AuthService auth = mock(AuthService.class);
    private final RunGate gate = new RunGate();
    private final AssistantThreads threads = new AssistantThreads();
    private final AssistantThreadController controller = new AssistantThreadController(auth, gate, threads);

    @BeforeEach
    void signIn() {
        User user = new User();
        user.setId(1L);
        when(auth.getUser()).thenReturn(user);
    }

    @Test
    void aThreadTheUserHasNothingOnAnswersEmptyWhoeverOwnsIt() {
        threads.findOrStart(2L, "someone-elses").add(new ChatTurn.UserText("their words"));

        assertThat(controller.transcript("never-used").messages()).isEmpty();
        assertThat(controller.transcript("someone-elses").messages()).isEmpty();
        assertThat(controller.transcript("someone-elses").running()).isFalse();
    }

    @Test
    void aBlankOrOverlongThreadIdIsRefused() {
        assertThatThrownBy(() -> controller.transcript(" ")).isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> controller.transcript("x".repeat(RunInputLimits.MAX_THREAD_ID_CHARS + 1)))
                .isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void aMessageForAThreadWithNoRunOrSomeoneElsesRunIsRunNotActive() {
        gate.admit(2L, "shared-id", () -> {}, untaken -> {});

        assertThatThrownBy(() -> controller.queue("shared-id", new QueuedMessageRequest("m", "hi")))
                .isInstanceOf(RunNotActiveException.class);
        assertThatThrownBy(() -> controller.queue("idle", new QueuedMessageRequest("m", "hi")))
                .isInstanceOf(RunNotActiveException.class);
    }

    @Test
    void stopOnSomeoneElsesRunDoesNothing() {
        ActiveRun theirs = gate.admit(2L, "shared-id", () -> {}, untaken -> {});

        controller.stop("shared-id");

        assertThat(theirs.stopped()).isFalse();
    }

    @Test
    void aQueuedMessageNeedsItsIdAndText() {
        gate.admit(1L, "mine", () -> {}, untaken -> {});

        assertThatThrownBy(() -> controller.queue("mine", new QueuedMessageRequest(null, "hi")))
                .isInstanceOf(InvalidQueuedMessageException.class);
        assertThat(controller.queue("mine", new QueuedMessageRequest("m", "hi")).queued())
                .isTrue();
    }
}
