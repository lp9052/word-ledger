package io.github.lp9052.wordledger;

/** A failure the page knows how to explain, by its code. */
final class HostError extends Exception {
    final String code;
    HostError(String code, String message) { super(message == null ? "" : message); this.code = code; }
}
