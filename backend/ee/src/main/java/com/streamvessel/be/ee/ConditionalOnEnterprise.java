package com.streamvessel.be.ee;

import com.streamvessel.be.enterprise.EnterpriseSwitch;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;
import org.springframework.boot.autoconfigure.condition.ConditionalOnBooleanProperty;

/** Built only while the Enterprise features are on ({@link EnterpriseSwitch}), in every role. */
@Retention(RetentionPolicy.RUNTIME)
@Target({ElementType.TYPE, ElementType.METHOD})
@ConditionalOnBooleanProperty(EnterpriseSwitch.PROPERTY)
public @interface ConditionalOnEnterprise {}
