package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.aiservice.AiServiceEndpoint;
import com.streamvessel.be.assistant.aiservice.AiServiceHttp;
import com.streamvessel.be.assistant.aiservice.AiServiceService;
import com.streamvessel.be.assistant.tool.AssistantCaller;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import java.time.Duration;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.json.JsonMapper;

/**
 * {@code POST /api/assistant/agent}: one run, as AG-UI events over server-sent events. Everything
 * that can be refused is checked before the stream starts, so it answers as an ordinary HTTP
 * error. The run goes on a virtual thread of its own, holding no transaction; a comment every 2
 * seconds keeps proxies from closing the stream and finds a client that left, which cancels the
 * run and aborts its call to the AI service.
 */
@Slf4j
@RestController
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
public class AssistantAgentController implements DisposableBean {

    /**
     * Short, since a client that left is noticed only when a write fails, and the first write after
     * it left still succeeds: a run waiting on its AI service would otherwise keep its place.
     */
    static final Duration HEARTBEAT = Duration.ofSeconds(2);

    static final Duration RUN_TIMEOUT = Duration.ofMinutes(30);

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final AuthService authService;
    private final AiServiceService aiServiceService;
    private final ConnectionShareService connectionShareService;
    private final RunGate gate;
    private final AssistantRunner runner;
    private final AiServiceHttp aiServiceHttp;
    private final ExecutorService runs = Executors.newVirtualThreadPerTaskExecutor();
    private final ScheduledExecutorService heartbeats = Executors.newSingleThreadScheduledExecutor(task -> {
        Thread thread = new Thread(task, "assistant-heartbeat");
        thread.setDaemon(true);
        return thread;
    });

    public AssistantAgentController(
            AuthService authService,
            AiServiceService aiServiceService,
            ConnectionShareService connectionShareService,
            RunGate gate,
            AssistantRunner runner,
            AiServiceHttp aiServiceHttp) {
        this.authService = authService;
        this.aiServiceService = aiServiceService;
        this.connectionShareService = connectionShareService;
        this.gate = gate;
        this.runner = runner;
        this.aiServiceHttp = aiServiceHttp;
    }

    @PostMapping(path = "/api/assistant/agent", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public ResponseEntity<SseEmitter> run(@RequestBody RunAgentInput input) {
        User user = authService.getUser();
        RunInputLimits.require(input);
        RunAgentInput.ExplorerView view = input.forwardedProps().explorer();
        ConnectionAccess access = requireReachable(user, view);
        AiServiceEndpoint endpoint =
                aiServiceService.endpoint(user.getId(), input.forwardedProps().aiServiceId());
        RunRequest request = new RunRequest(
                user,
                new AssistantCaller(user.getId(), !Boolean.FALSE.equals(user.getAuditLogEnabled())),
                endpoint,
                input,
                ConnectorGuard.isAzure(access.connection()));
        SseEmitter emitter = new SseEmitter(RUN_TIMEOUT.toMillis());
        AtomicReference<Thread> runThread = new AtomicReference<>();
        Runnable abortAiServiceCall = () -> {
            Thread thread = runThread.get();
            if (thread != null) {
                aiServiceHttp.abortCallOf(thread);
            }
        };
        // A client that left must not keep a place while the AI service thinks.
        SseRunEvents events = new SseRunEvents(emitter, abortAiServiceCall);
        ActiveRun run = gate.admit(user.getId(), input.threadId(), abortAiServiceCall, events::supersede);
        emitter.onCompletion(events::cancel);
        emitter.onTimeout(events::cancel);
        emitter.onError(failure -> events.cancel());
        ScheduledFuture<?> heartbeat = heartbeats.scheduleAtFixedRate(
                events::heartbeat, HEARTBEAT.toMillis(), HEARTBEAT.toMillis(), TimeUnit.MILLISECONDS);
        runs.execute(() -> {
            runThread.set(Thread.currentThread());
            try {
                runner.run(request, run, events);
            } catch (RuntimeException e) {
                log.warn("Assistant run failed (userId={}, threadId={})", user.getId(), input.threadId(), e);
                events.send(new AgUiEvent.RunError(
                        "AssistantFailed", "The assistant stopped unexpectedly.", null, run.close()));
            } finally {
                runThread.set(null);
                heartbeat.cancel(false);
                gate.finish(run);
                events.complete();
            }
        });
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noCache())
                .header("X-Accel-Buffering", "no")
                .body(emitter);
    }

    /** The connection on screen must be one the user reaches, and S3 or Azure: 404 otherwise, as everywhere. */
    private ConnectionAccess requireReachable(User user, RunAgentInput.ExplorerView view) {
        ConnectionAccess access = connectionShareService.resolveAccess(user, view.connectionId());
        if (!ConnectorGuard.isObjectStorage(access.connection().getConnector())) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Connection not found");
        }
        return access;
    }

    @Override
    public void destroy() {
        runs.shutdownNow();
        heartbeats.shutdownNow();
    }
}
