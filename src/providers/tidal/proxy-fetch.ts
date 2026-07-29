type ProxyAwareRequestInit = RequestInit & {
  proxy?: string;
};

export async function fetchWithProxy(
  input: string | URL | Request,
  init: RequestInit = {},
  proxyUrl?: string | null
) {
  if (!proxyUrl) {
    return fetch(input, init);
  }

  const proxyInit: ProxyAwareRequestInit = {
    ...init,
    proxy: proxyUrl
  };

  return fetch(input, proxyInit as RequestInit);
}
