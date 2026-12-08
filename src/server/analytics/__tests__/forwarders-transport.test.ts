import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer, type AddressInfo, type Server as NetServer, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The forwarders' real HTTP transport (undici agent, connect timeout, the
 * connect-phase retry), against servers on loopback that this suite starts
 * and stops. Proves the retry rule on real sockets, not on stubbed errors:
 *
 *  - a TLS handshake that never completes fails at the connect timeout, is
 *    retried, at most `FORWARD_CONNECT_ATTEMPTS` attempts, and no byte of
 *    the HTTP request ever reaches the server;
 *  - a refused connection is retried the same way;
 *  - a reset after the request was written, or a server that never answers,
 *    ends the send after one request: the outcome is unknown and nothing is
 *    sent twice;
 *  - a 2xx answer is delivered after exactly one request.
 *
 * Loopback only (the unit setup blocks every other connection); synthetic
 * bodies only.
 */

vi.mock("@/server/lib/logger", () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/server/lib/db", () => ({
  prisma: new Proxy({}, { get: () => { throw new Error("no database in this suite"); } }),
  TX_OPTIONS: {},
}));

const { __forwardersForTest, FORWARD_CONNECT_ATTEMPTS } = await import("../forwarders");
const { log } = await import("@/server/lib/logger");

const BODY = { events: [{ name: "zz_transport_test", n: 1 }] };
const informed = (key: string) => vi.mocked(log.info).mock.calls.filter((c) => c[0] === key);
const warned = (key: string) => vi.mocked(log.warn).mock.calls.filter((c) => c[0] === key);

const servers: NetServer[] = [];
const sockets: Socket[] = [];

async function listen(server: NetServer): Promise<number> {
  servers.push(server);
  server.on("connection", (s: Socket) => sockets.push(s));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

/**
 * The protocol names a TLS ClientHello offers in its ALPN extension (type 16),
 * read from the first handshake record. Null when there is no ALPN extension.
 */
function clientHelloAlpn(bytes: Buffer): string[] | null {
  if (bytes[0] !== 0x16 || bytes[5] !== 0x01) throw new Error("not a TLS ClientHello");
  let i = 5 + 4 + 2 + 32; // record header, handshake header, client version, random
  i += 1 + bytes[i]; // session id
  i += 2 + bytes.readUInt16BE(i); // cipher suites
  i += 1 + bytes[i]; // compression methods
  const end = i + 2 + bytes.readUInt16BE(i);
  i += 2;
  while (i + 4 <= end) {
    const type = bytes.readUInt16BE(i);
    const len = bytes.readUInt16BE(i + 2);
    if (type === 16) {
      const names: string[] = [];
      let j = i + 4 + 2; // skip the protocol list length
      while (j < i + 4 + len) {
        const n = bytes[j];
        names.push(bytes.subarray(j + 1, j + 1 + n).toString("latin1"));
        j += 1 + n;
      }
      return names;
    }
    i += 4 + len;
  }
  return null;
}

beforeEach(() => {
  vi.mocked(log.info).mockClear();
  vi.mocked(log.warn).mockClear();
});

afterEach(async () => {
  __forwardersForTest.setTimeoutMs();
  __forwardersForTest.setConnectTiming();
  for (const s of sockets.splice(0)) s.destroy();
  await Promise.all(servers.splice(0).map((srv) => new Promise<void>((resolve) => srv.close(() => resolve()))));
});

describe("forwarder transport (real undici, loopback servers)", () => {
  it("a TLS handshake that stalls is cut at the connect timeout and retried; the HTTP request never reaches the server", async () => {
    __forwardersForTest.setConnectTiming(150, 10);
    const received: Buffer[] = [];
    const perConnection: Buffer[][] = [];
    let connections = 0;
    // Accepts TCP, reads whatever arrives, never answers: the TLS handshake cannot complete.
    const port = await listen(
      createNetServer((socket) => {
        connections++;
        const mine: Buffer[] = [];
        perConnection.push(mine);
        socket.on("data", (d) => {
          received.push(d);
          mine.push(d);
        });
        socket.on("error", () => {});
      }),
    );
    const result = await __forwardersForTest.postJson("posthog", `https://127.0.0.1:${port}/i/v0/e/`, BODY);
    expect(result).toBe("not_sent");
    expect(connections).toBe(FORWARD_CONNECT_ATTEMPTS);
    // Only the TLS ClientHello arrived (a handshake record, content type 22); no plaintext request line, no body.
    const bytes = Buffer.concat(received);
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes[0]).toBe(0x16);
    expect(bytes.includes("POST")).toBe(false);
    expect(bytes.includes("zz_transport_test")).toBe(false);
    // HTTP/1.1 only (`allowH2: false`): every ClientHello offers http/1.1 and never h2.
    expect(perConnection.map((chunks) => clientHelloAlpn(Buffer.concat(chunks)))).toEqual(Array(FORWARD_CONNECT_ATTEMPTS).fill(["http/1.1"]));
    expect(informed("analytics.forward_connect_retry").map((c) => (c[1] as { code: string }).code)).toEqual(["UND_ERR_CONNECT_TIMEOUT", "UND_ERR_CONNECT_TIMEOUT"]);
    expect(warned("analytics.forward_not_sent")).toHaveLength(1);
  });

  it("a refused connection is retried, then reported as not sent", async () => {
    __forwardersForTest.setConnectTiming(1_000, 10);
    // A port that was just free and is closed again: nothing listens there.
    const probe = createNetServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const result = await __forwardersForTest.postJson("ga4", `http://127.0.0.1:${port}/mp/collect`, BODY);
    expect(result).toBe("not_sent");
    expect(informed("analytics.forward_connect_retry")).toHaveLength(FORWARD_CONNECT_ATTEMPTS - 1);
    expect(warned("analytics.forward_not_sent").map((c) => c[1])).toEqual([{ forwarder: "ga4", code: "ECONNREFUSED", attempts: FORWARD_CONNECT_ATTEMPTS }]);
  });

  it("a reset after the request was written is unknown and is not sent again", async () => {
    __forwardersForTest.setConnectTiming(1_000, 10);
    let connections = 0;
    let requests = 0;
    const port = await listen(
      createNetServer((socket) => {
        connections++;
        let seen = "";
        socket.on("error", () => {});
        socket.on("data", (d) => {
          seen += d.toString("latin1");
          if (seen.includes("zz_transport_test")) {
            requests++;
            socket.resetAndDestroy();
          }
        });
      }),
    );
    const result = await __forwardersForTest.postJson("posthog", `http://127.0.0.1:${port}/i/v0/e/`, BODY);
    expect(result).toBe("unknown");
    expect(connections).toBe(1);
    expect(requests).toBe(1);
    expect(informed("analytics.forward_connect_retry")).toHaveLength(0);
    expect(warned("analytics.forward_unknown")).toHaveLength(1);
  });

  it("a server that takes the request and never answers: unknown after the request timeout, one request only", async () => {
    __forwardersForTest.setConnectTiming(1_000, 10);
    __forwardersForTest.setTimeoutMs(300);
    let connections = 0;
    const port = await listen(
      createNetServer((socket) => {
        connections++;
        socket.on("data", () => {});
        socket.on("error", () => {});
      }),
    );
    const result = await __forwardersForTest.postJson("ga4", `http://127.0.0.1:${port}/mp/collect`, BODY);
    expect(result).toBe("unknown");
    expect(connections).toBe(1);
    expect(informed("analytics.forward_connect_retry")).toHaveLength(0);
  });

  it("a 2xx answer is delivered after exactly one request, with the JSON body", async () => {
    const bodies: unknown[] = [];
    const port = await listen(
      createHttpServer((req, res) => {
        let raw = "";
        req.on("data", (d) => (raw += d));
        req.on("end", () => {
          bodies.push({ method: req.method, type: req.headers["content-type"], body: JSON.parse(raw) });
          res.writeHead(204).end();
        });
      }),
    );
    const result = await __forwardersForTest.postJson("posthog", `http://127.0.0.1:${port}/i/v0/e/`, BODY);
    expect(result).toBe("delivered");
    expect(bodies).toEqual([{ method: "POST", type: "application/json", body: BODY }]);
  });

  it("a non-2xx answer is rejected after one request (the sweep, not the transport, retries it)", async () => {
    let requests = 0;
    const port = await listen(
      createHttpServer((req, res) => {
        requests++;
        req.resume();
        req.on("end", () => res.writeHead(503, { "content-type": "text/plain" }).end("busy"));
      }),
    );
    const result = await __forwardersForTest.postJson("ga4", `http://127.0.0.1:${port}/mp/collect`, BODY);
    expect(result).toBe("rejected");
    expect(requests).toBe(1);
  });
});
