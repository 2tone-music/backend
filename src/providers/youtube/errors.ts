export class YouTubeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "YouTubeConfigError";
  }
}

export class YouTubeApiError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "YouTubeApiError";
  }
}

export class YouTubePlaybackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "YouTubePlaybackError";
  }
}

export class YouTubeExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "YouTubeExtractionError";
  }
}

export class YouTubeUnsupportedCatalogOperationError extends Error {
  constructor(operation: string) {
    super(`YouTube Music catalog operation is not implemented: ${operation}`);
    this.name = "YouTubeUnsupportedCatalogOperationError";
  }
}
