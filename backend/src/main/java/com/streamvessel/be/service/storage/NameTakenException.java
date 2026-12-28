package com.streamvessel.be.service.storage;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * A write refused because a file already has that name and the caller may only create new files.
 * Says nothing else about the file: a caller without Open must learn only that the name is taken.
 */
public class NameTakenException extends ResponseStatusException {

    public NameTakenException() {
        super(HttpStatus.CONFLICT, "Name taken");
    }
}
