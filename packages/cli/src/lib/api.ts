import { loadConfig, resolveBaseUrl, saveConfig } from "./config";
import { httpRequest } from "./http";

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface ApiClientOptions {
  baseUrl?: string;
  auth?: boolean;
}

type RequestOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  json?: unknown;
  auth?: boolean;
};

export async function createApiClient(options: ApiClientOptions = {}) {
  const config = await loadConfig();
  const baseUrl = resolveBaseUrl(options.baseUrl, config);
  const token = config.token;

  return {
    baseUrl,
    token,
    async persistBaseUrl() {
      await saveConfig({
        ...config,
        baseUrl,
        token,
      });
    },
    async request<T>(pathname: string, init: RequestOptions = {}): Promise<T> {
      const authRequired = init.auth ?? options.auth ?? true;
      // A plain object: constructing the global Headers loads undici (~30ms).
      const headers: Record<string, string> = { ...init.headers };

      if (authRequired) {
        if (!token) {
          throw new ApiError(
            "Not authenticated. Run `centavo auth login` first.",
            401,
            "UNAUTHORIZED",
          );
        }
        headers.authorization = `Bearer ${token}`;
      }

      if (init.json !== undefined) {
        headers["content-type"] = "application/json";
      }

      const res = await httpRequest(new URL(pathname, baseUrl), {
        method: init.method,
        headers,
        body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
      });

      const text = res.text;
      let body: unknown = null;

      if (text) {
        try {
          body = JSON.parse(text) as unknown;
        } catch {
          throw new ApiError(
            `Expected JSON response from ${pathname}, received ${res.status} ${res.statusText}.`,
            res.status || 500,
          );
        }
      }

      if (!res.ok) {
        const errorBody = body as { error?: string; code?: string } | null;
        throw new ApiError(
          errorBody?.error ?? `Request failed with status ${res.status}`,
          res.status,
          errorBody?.code,
        );
      }

      return body as T;
    },
  };
}
