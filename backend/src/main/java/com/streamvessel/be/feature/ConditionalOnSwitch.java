package com.streamvessel.be.feature;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;
import org.springframework.context.annotation.Conditional;

/**
 * Registers a bean only while a feature switch is on, read as {@link FeatureSwitch#isOn} reads it
 * for the install config. {@code @ConditionalOnBooleanProperty} reads only true and false, and
 * would leave a controller, tool or worker out while the install config reports the feature on.
 */
@Target(ElementType.TYPE)
@Retention(RetentionPolicy.RUNTIME)
@Conditional(SwitchCondition.class)
public @interface ConditionalOnSwitch {

    FeatureSwitch value();
}
