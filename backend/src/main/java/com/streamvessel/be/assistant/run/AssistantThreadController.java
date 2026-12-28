package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.run.dto.QueuedMessageAccepted;
import com.streamvessel.be.assistant.run.dto.QueuedMessageRequest;
import com.streamvessel.be.assistant.run.dto.ThreadTranscript;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.service.AuthService;
import java.time.Duration;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * One of the signed-in user's threads: its transcript, and the run in progress on it (a message sent
 * while it answers, and Stop). A thread is found by the user and its id together, so another user's thread id is never
 * found: a message is 409 {@code RunNotActive}, Stop does nothing. A message answered 202 is always
 * taken before the run's {@code RUN_FINISHED}, after Stop too.
 */
@RestController
@RequestMapping("/api/assistant/threads/{threadId}")
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class AssistantThreadController {

    private final AuthService authService;
    private final RunGate gate;
    private final AssistantThreads threads;

    /**
     * The transcript, for a tab that reloads. A thread lives in memory for an hour idle and not past
     * a deploy. One the user has nothing on (new, expired, or another user's) answers empty, all
     * three alike.
     */
    @GetMapping
    public ThreadTranscript transcript(@PathVariable String threadId) {
        if (threadId.isBlank() || threadId.length() > RunInputLimits.MAX_THREAD_ID_CHARS) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Not a conversation id");
        }
        Long userId = authService.getUser().getId();
        return threads.find(userId, threadId)
                .map(thread -> AssistantTranscript.of(
                        thread, gate.find(userId, threadId).isPresent()))
                .orElseGet(() -> ThreadTranscript.empty(threadId));
    }

    @PostMapping("/messages")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public QueuedMessageAccepted queue(@PathVariable String threadId, @RequestBody QueuedMessageRequest request) {
        if (request.messageId() == null
                || request.messageId().isBlank()
                || request.messageId().length() > 200
                || request.content() == null
                || request.content().isBlank()
                || request.content().length() > RunInputLimits.MAX_MESSAGE_CHARS) {
            throw new InvalidQueuedMessageException();
        }
        ActiveRun run = gate.find(authService.getUser().getId(), threadId).orElseThrow(RunNotActiveException::new);
        return switch (run.queue(new ActiveRun.QueuedMessage(request.messageId(), request.content()))) {
            case QUEUED -> new QueuedMessageAccepted(true);
            case RUN_NOT_ACTIVE -> throw new RunNotActiveException();
            case TOO_MANY_WAITING -> throw new AssistantBusyException(Duration.ofSeconds(5));
        };
    }

    @PostMapping("/stop")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public void stop(@PathVariable String threadId) {
        gate.find(authService.getUser().getId(), threadId).ifPresent(ActiveRun::stop);
    }
}
