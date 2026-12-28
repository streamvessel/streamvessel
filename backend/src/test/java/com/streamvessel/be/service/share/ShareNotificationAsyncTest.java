package com.streamvessel.be.service.share;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.controller.ConnectionShareController;
import com.streamvessel.be.email.EmailSender;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.Arrays;
import org.junit.jupiter.api.Test;
import org.springframework.scheduling.annotation.Async;

/**
 * Asynchrony is stated as a security property: a synchronous send leaks through timing whether a
 * notification was sent, suppressed or declined. The test tiers run the executor synchronously, so
 * without this nothing would catch the annotation being removed.
 */
class ShareNotificationAsyncTest {

    @Test
    void bothEntryPointsAreAsyncOnTheDedicatedExecutor() throws Exception {
        for (String name : new String[] {"notifyOnGrant", "resend"}) {
            Method method = ShareNotificationService.class.getMethod(name, ShareNotification.class);
            Async async = method.getAnnotation(Async.class);
            assertThat(async).as("%s must be @Async", name).isNotNull();
            assertThat(async.value())
                    .as(
                            "%s must not run on applicationTaskExecutor, which MVC servlet async and "
                                    + "the MCP transport depend on",
                            name)
                    .isEqualTo("shareNotificationExecutor");
        }
    }

    /** The access-changed entry point is a separate method, on a separate notification type, so it
     *  needs its own assertion rather than folding into the loop above. */
    @Test
    void theAccessChangedEntryPointIsAlsoAsyncOnTheDedicatedExecutor() throws Exception {
        Method method = ShareNotificationService.class.getMethod("notifyOnChange", ShareChangeNotification.class);
        Async async = method.getAnnotation(Async.class);
        assertThat(async).as("notifyOnChange must be @Async").isNotNull();
        assertThat(async.value()).isEqualTo("shareNotificationExecutor");
        assertThat(method.getAnnotation(org.springframework.transaction.annotation.Transactional.class))
                .as("notifyOnChange must not be @Transactional")
                .isNull();
    }

    /**
     * Narrow by construction — it checks the controller's own dependencies, not the whole request
     * path. The real guarantee is the annotation asserted above; this catches the obvious
     * regression of wiring the mailer straight into the controller.
     */
    @Test
    void theControllerHasNoDirectMailDependency() {
        assertThat(Arrays.stream(ConnectionShareController.class.getDeclaredFields())
                        .map(Field::getType))
                .as("the controller must dispatch through ShareNotificationService, not send")
                .doesNotContain(ShareNotificationMailer.class, EmailSender.class);
    }

    /** Not @Transactional: a transaction spanning the provider call would hold a pooled
     *  connection across it, which is the thing async exists to avoid here. */
    @Test
    void theDispatchIsNotTransactional() throws Exception {
        for (String name : new String[] {"notifyOnGrant", "resend"}) {
            Method method = ShareNotificationService.class.getMethod(name, ShareNotification.class);
            assertThat(method.getAnnotation(org.springframework.transaction.annotation.Transactional.class))
                    .as("%s must not be @Transactional", name)
                    .isNull();
        }
        assertThat(ShareNotificationService.class.getAnnotation(
                        org.springframework.transaction.annotation.Transactional.class))
                .isNull();
    }
}
