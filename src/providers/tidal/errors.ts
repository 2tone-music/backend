export class TidalApiError extends Error {}
export class TidalAuthError extends TidalApiError {}
export class TidalAccountFlaggedError extends TidalAuthError {}
export class TidalRateLimitError extends TidalApiError {}