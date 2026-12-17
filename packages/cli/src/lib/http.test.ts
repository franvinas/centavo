// @vitest-environment node

import http from "node:http";
import type { AddressInfo } from "node:net";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { httpRequest } from "./http";

interface Seen {
  method?: string;
  url?: string;
  authorization?: string;
  contentType?: string;
  body: string;
}

function listen(handler: http.RequestListener) {
  return new Promise<{ server: http.Server; origin: string }>((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

let seen: Seen[] = [];
let main: { server: http.Server; origin: string };
let other: { server: http.Server; origin: string };

function record(req: http.IncomingMessage) {
  return new Promise<Seen>((resolve) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const entry = {
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization,
        contentType: req.headers["content-type"],
        body,
      };
      seen.push(entry);
      resolve(entry);
    });
  });
}

beforeAll(async () => {
  other = await listen(async (req, res) => {
    await record(req);
    res.end(JSON.stringify({ from: "other" }));
  });
  main = await listen(async (req, res) => {
    const entry = await record(req);
    const path = entry.url ?? "";
    if (path === "/gzip") {
      res.setHeader("content-encoding", "gzip");
      res.end(zlib.gzipSync(JSON.stringify({ compressed: true })));
    } else if (path === "/br") {
      res.setHeader("content-encoding", "br");
      res.end(zlib.brotliCompressSync(JSON.stringify({ compressed: "br" })));
    } else if (path.startsWith("/redirect/")) {
      const [, , code, ...rest] = path.split("/");
      res.statusCode = Number(code);
      res.setHeader("location", "/" + rest.join("/"));
      res.end();
    } else if (path === "/cross-origin") {
      res.statusCode = 307;
      res.setHeader("location", `${other.origin}/landing`);
      res.end();
    } else if (path === "/loop") {
      res.statusCode = 302;
      res.setHeader("location", "/loop");
      res.end();
    } else if (path === "/missing") {
      res.statusCode = 404;
      res.statusMessage = "Not Found";
      res.end(JSON.stringify({ error: "nope" }));
    } else {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ path, method: entry.method }));
    }
  });
});

afterAll(() => {
  main.server.close();
  other.server.close();
});

describe("httpRequest", () => {
  it("sends the method, headers and body", async () => {
    seen = [];
    const res = await httpRequest(`${main.origin}/echo`, {
      method: "post",
      headers: {
        authorization: "Bearer t",
        "content-type": "application/json",
      },
      body: JSON.stringify({ a: "ñ" }),
    });
    expect(res).toMatchObject({ status: 200, ok: true });
    expect(JSON.parse(res.text)).toEqual({ path: "/echo", method: "POST" });
    expect(seen[0]).toMatchObject({
      method: "POST",
      authorization: "Bearer t",
      body: '{"a":"ñ"}',
    });
  });

  it("decodes gzip and brotli responses", async () => {
    expect(JSON.parse((await httpRequest(`${main.origin}/gzip`)).text)).toEqual(
      { compressed: true },
    );
    expect(JSON.parse((await httpRequest(`${main.origin}/br`)).text)).toEqual({
      compressed: "br",
    });
  });

  it("reports error statuses without throwing", async () => {
    const res = await httpRequest(`${main.origin}/missing`);
    expect(res).toMatchObject({
      status: 404,
      ok: false,
      statusText: "Not Found",
    });
    expect(JSON.parse(res.text)).toEqual({ error: "nope" });
  });

  it("keeps the method and body on 307/308 redirects", async () => {
    seen = [];
    const res = await httpRequest(`${main.origin}/redirect/308/target`, {
      method: "POST",
      headers: { authorization: "Bearer t" },
      body: "{}",
    });
    expect(JSON.parse(res.text)).toEqual({ path: "/target", method: "POST" });
    expect(seen[1]).toMatchObject({
      method: "POST",
      body: "{}",
      authorization: "Bearer t",
    });
  });

  it("turns POST into GET on 302 and 303 redirects", async () => {
    for (const code of [302, 303]) {
      seen = [];
      const res = await httpRequest(`${main.origin}/redirect/${code}/after`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(JSON.parse(res.text)).toEqual({ path: "/after", method: "GET" });
      expect(seen[1]).toMatchObject({ body: "", contentType: undefined });
    }
  });

  it("drops credentials when a redirect changes origin", async () => {
    seen = [];
    const res = await httpRequest(`${main.origin}/cross-origin`, {
      headers: { authorization: "Bearer secret" },
    });
    expect(JSON.parse(res.text)).toEqual({ from: "other" });
    expect(seen[0].authorization).toBe("Bearer secret");
    expect(seen[1].authorization).toBeUndefined();
  });

  it("stops after too many redirects", async () => {
    await expect(httpRequest(`${main.origin}/loop`)).rejects.toThrow(
      "Too many redirects",
    );
  });

  it("rejects on connection errors", async () => {
    const closed = await listen(() => {});
    const origin = closed.origin;
    await new Promise((resolve) => closed.server.close(resolve));
    await expect(httpRequest(`${origin}/x`)).rejects.toThrow();
  });
});
