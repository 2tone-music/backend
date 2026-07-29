export class SoundCloudConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SoundCloudConfigError";
  }
}

export class SoundCloudApiError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "SoundCloudApiError";
  }
}

export class SoundCloudPlaybackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SoundCloudPlaybackError";
  }
}

export class SoundCloudUnsupportedCatalogOperationError extends Error {
  constructor(operation: string) {
    super(`SoundCloud catalog operation is not implemented yet: ${operation}`);
    this.name = "SoundCloudUnsupportedCatalogOperationError";
  }
}
