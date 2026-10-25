import { requestUrl, type RequestUrlParam } from "obsidian";
import { S3Client } from "@aws-sdk/client-s3";
import { CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import {
  HttpResponse,
  type HttpHandler,
  type HttpRequest as IHttpRequest,
  type HttpResponse as IHttpResponse,
} from "@smithy/protocol-http";
import type { HttpHandlerOptions, AwsCredentialIdentityProvider } from "@smithy/types";
import type { S3SyncSettings } from "./settings";

function bodyToArrayBuffer(
  body: unknown,
): ArrayBuffer | string | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return body;
  if (body instanceof ArrayBuffer) return body;
  if (ArrayBuffer.isView(body)) {
    const view = body as ArrayBufferView;
    const copy = new Uint8Array(view.byteLength);
    copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    return copy.buffer;
  }
  if (body instanceof Blob) {
    throw new Error("Blob bodies are not supported in ObsidianHttpHandler");
  }
  throw new Error(
    `Unsupported body type for ObsidianHttpHandler: ${Object.prototype.toString.call(body)}`,
  );
}

function buildUrl(req: IHttpRequest): string {
  const protocol = req.protocol.endsWith(":") ? req.protocol : req.protocol + ":";
  const portPart = req.port ? `:${req.port}` : "";
  const path = req.path.startsWith("/") ? req.path : `/${req.path}`;
  const params = new URLSearchParams();
  if (req.query) {
    for (const [k, v] of Object.entries(req.query)) {
      if (v === null || v === undefined) {
        params.append(k, "");
      } else if (Array.isArray(v)) {
        for (const item of v) params.append(k, item);
      } else {
        params.append(k, v);
      }
    }
  }
  const queryString = params.toString();
  return `${protocol}//${req.hostname}${portPart}${path}${queryString ? `?${queryString}` : ""}`;
}

export class ObsidianHttpHandler implements HttpHandler {
  async handle(
    request: IHttpRequest,
    _options?: HttpHandlerOptions,
  ): Promise<{ response: IHttpResponse }> {
    const url = buildUrl(request);

    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(request.headers ?? {})) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (lower === "host" || lower === "content-length") continue;
      headers[k] = v;
    }
    // requestUrl goes through the platform HTTP stack, which has a cache. S3
    // responses carry Last-Modified but no Cache-Control, so they get cached
    // heuristically (10% of the object's age -- days, for a manifest that
    // hadn't changed in weeks) and writes go to a different URL (?x-id=PutObject)
    // that never invalidates them. A stale manifest makes the merge delete and
    // conflict files at random, so every request must bypass the cache.
    headers["Cache-Control"] = "no-cache";
    headers["Pragma"] = "no-cache";

    const body = bodyToArrayBuffer(request.body);

    const params: RequestUrlParam = {
      url,
      method: request.method,
      headers,
      body: body ?? undefined,
      throw: false,
      contentType: headers["content-type"] ?? headers["Content-Type"],
    };

    const result = await requestUrl(params);

    const responseHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(result.headers ?? {})) {
      responseHeaders[k.toLowerCase()] = String(v);
    }

    const responseBytes = new Uint8Array(result.arrayBuffer);
    const responseBody =
      typeof ReadableStream !== "undefined"
        ? new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(responseBytes);
              controller.close();
            },
          })
        : responseBytes;

    const response = new HttpResponse({
      statusCode: result.status,
      headers: responseHeaders,
      body: responseBody,
    });

    return { response };
  }

  updateHttpClientConfig(_key: string, _value: unknown): void {}

  httpHandlerConfigs(): Record<string, unknown> {
    return {};
  }

  destroy(): void {}
}

let cachedHandler: ObsidianHttpHandler | null = null;
function getSharedHandler(): ObsidianHttpHandler {
  if (!cachedHandler) cachedHandler = new ObsidianHttpHandler();
  return cachedHandler;
}

export function createS3Client(
  settings: S3SyncSettings,
  credentials: AwsCredentialIdentityProvider,
): S3Client {
  return new S3Client({
    region: settings.awsRegion,
    credentials,
    requestHandler: getSharedHandler(),
    forcePathStyle: false,
    useFipsEndpoint: false,
    useDualstackEndpoint: false,
  });
}

export function createCognitoIdpClient(
  region: string,
): CognitoIdentityProviderClient {
  return new CognitoIdentityProviderClient({
    region,
    requestHandler: getSharedHandler(),
  });
}
