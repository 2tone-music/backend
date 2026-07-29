import { afterAll, describe, expect, it } from "bun:test";
import { Elysia } from "elysia";
import type { AppServices, AppSingleton } from "../../core/app-types";
import { gatewayRoutes } from "./routes";
import { GatewayService } from "./service";

const session = {
  id: 1,
  userId: 7,
  username: "val",
  displayName: "Val",
  avatarUrl: null,
  role: "user",
  status: "active",
  playbackHistoryEnabled: true,
  scrobbleEachRepeat: false,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  revokedAt: null
} as any;

type TestApp = {
  gatewayService: GatewayService;
  url: string;
  meCalls: () => number;
  revokeToken: (token: string) => void;
  stop: () => void;
};

const apps: TestApp[] = [];

function createTestApp(sessionTtlMs?: number): TestApp {
  let meCalls = 0;
  const revoked = new Set<string>();
  const auth = {
    me: async (token: string) => {
      meCalls += 1;
      return token === "valid-token" && !revoked.has(token) ? session : null;
    }
  };

  const gatewayService = new GatewayService(auth, sessionTtlMs);
  const services = { gatewayService } as unknown as AppServices;

  const app = new Elysia<"", AppSingleton>()
    .decorate("services", services)
    .use(gatewayRoutes);
  app.listen(0);
  gatewayService.bind(app.server!);

  const testApp: TestApp = {
    gatewayService,
    url: `ws://localhost:${app.server!.port}/gateway`,
    meCalls: () => meCalls,
    revokeToken: (token) => revoked.add(token),
    stop: () => app.stop(true)
  };
  apps.push(testApp);
  return testApp;
}

afterAll(() => {
  for (const app of apps) app.stop();
});

type TestSocket = {
  ws: WebSocket;
  next: (timeoutMs?: number) => Promise<any>;
  closed: Promise<{ code: number }>;
};

function connect(url: string, token?: string): TestSocket {
  const ws = new WebSocket(url, {
    headers: token ? { authorization: `Bearer ${token}` } : {}
  } as any);

  const queue: any[] = [];
  const waiters: Array<(value: any) => void> = [];
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });

  const closed = new Promise<{ code: number }>((resolve) => {
    ws.addEventListener("close", (event) => resolve({ code: event.code }));
  });

  function next(timeoutMs = 2_000) {
    if (queue.length > 0) return Promise.resolve(queue.shift());
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for message")), timeoutMs);
      waiters.push((value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
  }

  return { ws, next, closed };
}

describe("gateway websocket", () => {
  it("rejects connections without a valid session", async () => {
    const { url } = createTestApp();
    const socket = connect(url);
    const { code } = await socket.closed;
    expect(code).not.toBe(1000);
    expect(socket.ws.readyState).toBe(WebSocket.CLOSED);
  });

  it("rejects connections with an invalid token", async () => {
    const { url } = createTestApp();
    const socket = connect(url, "wrong-token");
    await socket.closed;
    expect(socket.ws.readyState).toBe(WebSocket.CLOSED);
  });

  it("sends hello on connect and answers pings", async () => {
    const { url } = createTestApp();
    const socket = connect(url, "valid-token");

    const hello = await socket.next();
    expect(hello.op).toBe("hello");
    expect(hello.userId).toBe(7);
    expect(hello.protocolVersion).toBe(1);
    expect(hello.heartbeatIntervalMs).toBeGreaterThan(0);

    socket.ws.send(JSON.stringify({ op: "ping" }));
    const pong = await socket.next();
    expect(pong.op).toBe("pong");

    socket.ws.close();
    await socket.closed;
  });

  it("serves per-message session checks from the cache", async () => {
    const { url, meCalls } = createTestApp();
    const socket = connect(url, "valid-token");
    await socket.next();

    for (let i = 0; i < 5; i++) {
      socket.ws.send(JSON.stringify({ op: "ping" }));
      await socket.next();
    }

    expect(meCalls()).toBe(1);

    socket.ws.close();
    await socket.closed;
  });

  it("closes the socket when the session no longer resolves", async () => {
    const { url, revokeToken } = createTestApp(0);
    const socket = connect(url, "valid-token");
    await socket.next();

    socket.ws.send(JSON.stringify({ op: "ping" }));
    await socket.next();

    revokeToken("valid-token");
    socket.ws.send(JSON.stringify({ op: "ping" }));

    const { code } = await socket.closed;
    expect(code).toBe(1008);
  });

  it("kickUser closes live sockets and evicts the cached session", async () => {
    const { url, gatewayService, meCalls } = createTestApp();
    const socket = connect(url, "valid-token");
    await socket.next();
    expect(meCalls()).toBe(1);

    gatewayService.kickUser(7, "User banned");
    const { code } = await socket.closed;
    expect(code).toBe(1008);

    const socket2 = connect(url, "valid-token");
    await socket2.next();
    expect(meCalls()).toBe(2);
    socket2.ws.close();
    await socket2.closed;
  });

  it("delivers messages published to the user topic", async () => {
    const { url, gatewayService } = createTestApp();
    const socket = connect(url, "valid-token");
    await socket.next();

    gatewayService.publishToUser(999, {
      op: "playback.audioMetadata.updated",
      provider: "tidal",
      leaseToken: "ignored-lease",
      trackId: "ignored-track",
      metadata: { state: "ready", codec: "flac" }
    });
    gatewayService.publishToUser(7, {
      op: "playback.audioMetadata.updated",
      provider: "tidal",
      leaseToken: "lease-token",
      trackId: "track-id",
      metadata: {
        state: "ready",
        codec: "flac",
        sampleRateHz: 44100,
        bitsPerSample: 16,
        channels: 2,
        source: "flac-streaminfo",
        probedAt: "2026-07-07T00:00:00.000Z"
      }
    });

    const message = await socket.next();
    expect(message).toEqual({
      op: "playback.audioMetadata.updated",
      provider: "tidal",
      leaseToken: "lease-token",
      trackId: "track-id",
      metadata: {
        state: "ready",
        codec: "flac",
        sampleRateHz: 44100,
        bitsPerSample: 16,
        channels: 2,
        source: "flac-streaminfo",
        probedAt: "2026-07-07T00:00:00.000Z"
      }
    });

    socket.ws.close();
    await socket.closed;
  });

  it("delivers broadcast messages", async () => {
    const { url, gatewayService } = createTestApp();
    const socket = connect(url, "valid-token");
    await socket.next();

    gatewayService.broadcast({ op: "pong" });
    const message = await socket.next();
    expect(message.op).toBe("pong");

    socket.ws.close();
    await socket.closed;
  });
});
