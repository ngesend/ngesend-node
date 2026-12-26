import { hmacSha256Base64, timingSafeEqualStrings } from "./crypto";
import type {
  HeaderBag,
  VerifyWebhookOptions,
  WebhookEventPayload,
} from "./types";

const DEFAULT_TOLERANCE_SECONDS = 300;
const utf8Decoder = new TextDecoder();

export class NgesendWebhookSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NgesendWebhookSignatureError";
  }
}

function readHeader(headers: HeaderBag, targetName: string): string | undefined {
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    const val = headers.get(targetName);
    return val ?? undefined;
  }

  const record = headers as Record<string, string | string[] | undefined>;
  const lower = targetName.toLowerCase();
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === lower) {
      const val = record[key];
      if (Array.isArray(val)) {
        return val[0];
      }
      return val;
    }
  }
  return undefined;
}

function normalizeRawBody(rawBody: string | Uint8Array): string {
  if (typeof rawBody === "string") {
    return rawBody;
  }
  return utf8Decoder.decode(rawBody);
}

/**
 * Verifies an incoming ngesend webhook request using constant-time HMAC-SHA256
 * across `{webhook-id}.{webhook-timestamp}.{rawBody}` and enforces a 5-minute
 * replay tolerance by default.
 */
export function verifyWebhookSignature(
  rawBody: string | Uint8Array,
  headers: HeaderBag,
  secret: string,
  options?: VerifyWebhookOptions,
): boolean {
  const trimmedSecret = secret?.trim();
  if (!trimmedSecret) {
    return false;
  }

  const msgId = readHeader(headers, "webhook-id")?.trim();
  const tsRaw = readHeader(headers, "webhook-timestamp")?.trim();
  const sigHeader = readHeader(headers, "webhook-signature")?.trim();

  if (!msgId || !tsRaw || !sigHeader) {
    return false;
  }

  const ts = Number(tsRaw);
  if (!Number.isFinite(ts) || !Number.isInteger(ts) || ts <= 0) {
    return false;
  }

  const tolerance = options?.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (tolerance > 0) {
    const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (Math.abs(nowSeconds - ts) > tolerance) {
      return false;
    }
  }

  const bodyStr = normalizeRawBody(rawBody);
  const computed = hmacSha256Base64(trimmedSecret, `${msgId}.${tsRaw}.${bodyStr}`);

  // Support single "v1,<base64>" or space-separated rotated signatures ("v1,sig1 v1,sig2")
  const tokens = sigHeader.split(/\s+/);
  let matched = false;
  for (const token of tokens) {
    if (!token.startsWith("v1,")) {
      continue;
    }
    const candidate = token.slice(3);
    if (candidate && timingSafeEqualStrings(computed, candidate)) {
      matched = true;
    }
  }

  return matched;
}

/**
 * Verifies the webhook signature and parses the raw JSON payload into a typed
 * `WebhookEventPayload`. Throws `NgesendWebhookSignatureError` if verification fails.
 */
export function constructWebhookEvent(
  rawBody: string | Uint8Array,
  headers: HeaderBag,
  secret: string,
  options?: VerifyWebhookOptions,
): WebhookEventPayload {
  if (!verifyWebhookSignature(rawBody, headers, secret, options)) {
    throw new NgesendWebhookSignatureError(
      "Invalid or expired ngesend webhook signature",
    );
  }

  const bodyStr = normalizeRawBody(rawBody);
  try {
    return JSON.parse(bodyStr) as WebhookEventPayload;
  } catch {
    throw new NgesendWebhookSignatureError(
      "Invalid JSON body in verified ngesend webhook payload",
    );
  }
}
