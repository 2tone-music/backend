export class PlaybackError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number
  ) {
    super(message);
  }
}

export class PlaybackLeaseNotFoundError extends PlaybackError {
  constructor() {
    super("Playback lease not found", "PLAYBACK_LEASE_NOT_FOUND", 404);
  }
}

export class PlaybackLeaseForbiddenError extends PlaybackError {
  constructor() {
    super("Playback lease does not belong to this user", "PLAYBACK_LEASE_FORBIDDEN", 403);
  }
}

export class PlaybackLeaseIpMismatchError extends PlaybackError {
  constructor() {
    super("Playback lease IP mismatch", "PLAYBACK_LEASE_IP_MISMATCH", 403);
  }
}

export class PlaybackContentNotFoundError extends PlaybackError {
  constructor() {
    super("Unknown playback content token", "PLAYBACK_CONTENT_NOT_FOUND", 404);
  }
}

export class PlaybackUnsupportedManifestError extends PlaybackError {
  constructor() {
    super("Manifest contained a relative URL without a base URL", "PLAYBACK_MANIFEST_INVALID", 502);
  }
}

export class PlaybackRangeNotSatisfiableError extends PlaybackError {
  constructor(public readonly totalBytes: number) {
    super("Requested range is not satisfiable", "PLAYBACK_RANGE_NOT_SATISFIABLE", 416);
  }
}
