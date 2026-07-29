export type TidalConfig = {
  browseClientId: string;
  browseClientSecret: string;
  browseScope: string;
  refreshScope: string;
  authBaseUrl: string;
  apiBaseUrl: string;
};

export const tidalConfig: TidalConfig = {
  browseClientId: process.env.TIDAL_CLIENT_ID ?? "lw3vR6GE1vtNBsjv",
  browseClientSecret: process.env.TIDAL_CLIENT_SECRET ?? "Y8tIpqKJxs9BEIwYr0I9bSbMWDsogXJx9LaN3mCHwD4=",
  browseScope: process.env.TIDAL_CLIENT_SCOPE ?? "r_usr w_usr w_sub",
  refreshScope: process.env.TIDAL_REFRESH_SCOPE ?? "r_usr w_usr w_sub",
  authBaseUrl: process.env.TIDAL_AUTH_BASE_URL ?? "https://auth.tidal.com",
  apiBaseUrl: process.env.TIDAL_API_BASE_URL ?? "https://openapi.tidal.com/v2/"
};
