package com.streamvessel.be.config;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.task.TaskExecutor;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

/**
 * A dedicated, bounded executor for share notifications.
 *
 * <p>Named, so it displaces nothing: a bare {@code TaskExecutor} bean would make
 * {@code TaskExecutionAutoConfiguration} back off on {@code @ConditionalOnMissingBean(Executor)}
 * and take {@code applicationTaskExecutor}'s place — which Spring MVC uses for servlet async, and
 * which the MCP streamable-HTTP transport depends on.
 *
 * <p><b>A pool with a queue, not {@code SimpleAsyncTaskExecutor} with a concurrency limit.</b> That
 * limit is a throttle on the <em>caller</em>: past it {@code beforeAccess()} blocks in
 * {@code wait()} until a slot frees, so a degraded Resend endpoint would park request threads
 * inside a grant that has already committed — the coupling {@code EmailConfiguration} exists to
 * avoid, and the opposite of the property asynchrony is here to provide. A bounded queue absorbs
 * bursts instead, and a full queue rejects rather than blocks; the caller catches that.
 *
 * <p>Small on purpose: every task runs ceiling queries and a status write against the same small
 * Hikari pool that serves requests.
 *
 * <p>{@code @Profile("!e2e")} rather than {@code @ConditionalOnMissingBean(name = …)}: the latter
 * is registration-order dependent outside auto-configuration, and if the order ever flipped the
 * failure would be the whole e2e context failing to boot on a duplicate bean name.
 */
@Configuration
@Profile("!e2e")
public class ShareNotificationExecutorConfiguration {

    @Bean("shareNotificationExecutor")
    public TaskExecutor shareNotificationExecutor() {
        ThreadPoolTaskExecutor executor = new ThreadPoolTaskExecutor();
        executor.setThreadNamePrefix("share-notify-");
        executor.setCorePoolSize(2);
        executor.setMaxPoolSize(4);
        executor.setQueueCapacity(500);
        // Default AbortPolicy: a rejected notification leaves the row unsent, so a later grant to
        // this pair or an explicit resend retries it. Blocking the caller instead would hold a
        // pooled connection open.
        executor.initialize();
        return executor;
    }
}
