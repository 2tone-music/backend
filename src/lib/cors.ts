import { Elysia } from "elysia";

export type CustomCorsOptions = {
  isAllowedOrigin(origin: string): boolean;
  allowMethods?: string[];
};

function joinHeader(values: string[]) {
  return values.join(", ");
}

export function customCors(options: CustomCorsOptions) {
  const allowMethods = options.allowMethods ?? ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

  return new Elysia({ name: "custom-cors" })
    .options("/*", ({ request, set }) => {
      const origin = request.headers.get("origin");
      if (!origin || !options.isAllowedOrigin(origin)) {
        set.status = 403;
        return new Response(null, { status: 403 });
      }

      const requestHeaders = request.headers.get("access-control-request-headers");
      set.headers["access-control-allow-origin"] = origin;
      set.headers["access-control-allow-credentials"] = "true";
      set.headers["access-control-allow-methods"] = joinHeader(allowMethods);
      set.headers["access-control-allow-headers"] = requestHeaders ?? "authorization, content-type";
      set.headers.vary = "Origin";

      return new Response(null, { status: 204 });
    })
    .onRequest(({ request, set }) => {
      const origin = request.headers.get("origin");
      if (!origin) {
        return;
      }

      if (!options.isAllowedOrigin(origin)) {
        return;
      }

      set.headers["access-control-allow-origin"] = origin;
      set.headers["access-control-allow-credentials"] = "true";
      set.headers.vary = "Origin";
    })

    .onAfterHandle({ as: "global" }, ({ request, response }) => {
      if (!(response instanceof Response)) {
        return;
      }

      const origin = request.headers.get("origin");
      if (!origin || !options.isAllowedOrigin(origin)) {
        return;
      }

      response.headers.set("access-control-allow-origin", origin);
      response.headers.set("access-control-allow-credentials", "true");
      response.headers.set("access-control-expose-headers", "content-length, content-range, accept-ranges");
      response.headers.append("vary", "Origin");
    });
}
