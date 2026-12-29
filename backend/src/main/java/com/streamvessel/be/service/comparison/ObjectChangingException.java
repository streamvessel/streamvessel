package com.streamvessel.be.service.comparison;

/** The file was replaced between its HEAD and its GET twice running, so no read of it holds still. */
public class ObjectChangingException extends RuntimeException {

    public ObjectChangingException() {
        super("The file changed while it was read, twice", null, false, false);
    }
}
