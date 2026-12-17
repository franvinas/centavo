import type http from "node:http";
import { loadBuiltin } from "./builtin";

/**
 * Minimal HTTP client on node:http/https. The global `fetch` loads undici on
 * first use, which costs ~30ms of startup in every CLI invocation; these core
 * modules are already part of Node's snapshot. It mirrors the fetch behaviour
 * the CLI relied on (plain header objects, too: even constructing the global
 * `Headers` loads undici): redirects are followed (307/308 keep the method and body,
 * 301/302 POST and 303 become GET), credentials are dropped on cross-origin
 * redirects, and compressed responses are decoded. Node's global agents keep
 * connections alive between requests without holding the process open.
 */

/** Header names are matched case-insensitively and sent lowercased. */
export type HttpHeaders = Record<string, string>;

export interface HttpRequestInit {
  method?: string;
  headers?: HttpHeaders;
  body?: string;
}

export interface HttpResponse {
  status: number;
  statusText: string;
  ok: boolean;
  text: string;
}

const MAX_REDIRECTS = 20;
// Headers a browser-compatible fetch removes when a redirect changes origin.
const CREDENTIAL_HEADERS = ["authorization", "proxy-authorization", "cookie"];

// Loaded on first request (see loadBuiltin): TLS and zlib are slow to
// initialise and commands like --help never need them.
type Zlib = typeof import("node:zlib");

function decode(stream: http.IncomingMessage, zlib: Zlib) {
  const encoding = String(stream.headers["content-encoding"] ?? "")
    .trim()
    .toLowerCase();
  if (encoding === "gzip" || encoding === "x-gzip") {
    return stream.pipe(zlib.createGunzip());
  }
  if (encoding === "br") return stream.pipe(zlib.createBrotliDecompress());
  if (encoding === "deflate") return stream.pipe(zlib.createInflate());
  return stream;
}

function send(
  url: URL,
  method: string,
  headers: HttpHeaders,
  body: string | undefined,
) {
  const transport = loadBuiltin<typeof import("node:https")>(
    url.protocol === "https:" ? "node:https" : "node:http",
  );
  const zlib = loadBuiltin<Zlib>("node:zlib");
  return new Promise<{
    status: number;
    statusText: string;
    location?: string;
    text: string;
  }>((resolve, reject) => {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      reject(new Error(`Unsupported URL protocol: ${url.protocol}`));
      return;
    }
    const outgoing: HttpHeaders = {
      "accept-encoding": "gzip, deflate, br",
      ...headers,
    };
    if (body !== undefined) {
      outgoing["content-length"] = String(Buffer.byteLength(body));
    }

    const req = transport.request(url, { method, headers: outgoing }, (res) => {
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      const chunks: Buffer[] = [];
      const stream = decode(res, zlib);
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("error", reject);
      stream.on("end", () =>
        resolve({
          status,
          statusText: res.statusMessage ?? "",
          location,
          text: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    req.on("error", reject);
    req.end(body);
  });
}

export async function httpRequest(
  input: URL | string,
  init: HttpRequestInit = {},
): Promise<HttpResponse> {
  let url = new URL(input);
  let method = (init.method ?? "GET").toUpperCase();
  let body = init.body;
  const headers: HttpHeaders = {};
  for (const [name, value] of Object.entries(init.headers ?? {})) {
    headers[name.toLowerCase()] = value;
  }

  for (let redirects = 0; ; redirects += 1) {
    const response = await send(url, method, headers, body);
    const redirected =
      [301, 302, 303, 307, 308].includes(response.status) &&
      response.location !== undefined;

    if (!redirected) {
      return {
        status: response.status,
        statusText: response.statusText,
        ok: response.status >= 200 && response.status < 300,
        text: response.text,
      };
    }

    if (redirects >= MAX_REDIRECTS) {
      throw new Error(`Too many redirects requesting ${String(input)}`);
    }

    const next = new URL(response.location!, url);
    if (
      response.status === 303
        ? method !== "HEAD"
        : (response.status === 301 || response.status === 302) &&
          method === "POST"
    ) {
      method = "GET";
      body = undefined;
      delete headers["content-type"];
    }
    if (next.origin !== url.origin) {
      for (const name of CREDENTIAL_HEADERS) delete headers[name];
    }
    url = next;
  }
}
