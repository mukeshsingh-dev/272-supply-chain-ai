package com.supplychain.platform.api;

import org.springframework.http.HttpStatus;

/**
 * An expected client-facing error with a specific HTTP status. Services throw it, and
 * {@link ApiExceptionHandler} turns it into a problem+json response using {@link #title()} as the title
 * and the exception message as the detail. The factories cover the statuses the API uses most.
 */
public class ApiException extends RuntimeException {
    private final HttpStatus status;
    private final String title;

    public ApiException(HttpStatus status, String title, String detail) {
        super(detail);
        this.status = status;
        this.title = title;
    }

    public HttpStatus status() {
        return status;
    }

    public String title() {
        return title;
    }

    public static ApiException badRequest(String detail) {
        return new ApiException(HttpStatus.BAD_REQUEST, "Bad Request", detail);
    }

    public static ApiException notFound(String detail) {
        return new ApiException(HttpStatus.NOT_FOUND, "Not Found", detail);
    }

    /** 409: the request clashes with the current state, for example an optimization run already in progress. */
    public static ApiException conflict(String detail) {
        return new ApiException(HttpStatus.CONFLICT, "Conflict", detail);
    }

    /** 412: the {@code If-Match} version is stale because the resource changed since it was read. */
    public static ApiException preconditionFailed(String detail) {
        return new ApiException(HttpStatus.PRECONDITION_FAILED, "Precondition Failed", detail);
    }

    /** 422: the request is well formed but its content cannot be accepted. */
    public static ApiException unprocessable(String detail) {
        return new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, "Unprocessable Content", detail);
    }
}
