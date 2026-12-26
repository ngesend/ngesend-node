import { bytesToBase64 } from "./crypto";
import type {
  ApiKeySummary,
  CreateApiKeyPayload,
  CreateApiKeyResponse,
  CreateDomainPayload,
  CreateWebhookPayload,
  CreateWebhookResponse,
  DeleteResourceResponse,
  DomainRecord,
  EmailAttachmentInput,
  EmailRecord,
  HeaderBag,
  ListApiKeysResponse,
  ListDomainsResponse,
  ListEmailsResponse,
  ListTemplatesResponse,
  ListWebhooksResponse,
  NgesendClientOptions,
  NgesendErrorName,
  NgesendErrorPayload,
  NgesendResponse,
  RequestOptions,
  SendBatchEmailsResponse,
  SendEmailPayload,
  SendEmailResponse,
  TemplateRecord,
  UpdateEmailPayload,
  UpdateWebhookPayload,
  UpsertTemplatePayload,
  VerifyWebhookOptions,
  WebhookEventPayload,
  WebhookRecord,
} from "./types";
import { constructWebhookEvent, verifyWebhookSignature } from "./webhooks";

export const DEFAULT_BASE_URL = "https://api.ngesend.dev";
export const SDK_VERSION = "0.1.0";

export class NgesendError extends Error {
  readonly statusCode: number;
  readonly code: NgesendErrorName;
  readonly retryAfter?: number;

  constructor(payload: NgesendErrorPayload) {
    super(payload.message);
    this.name = payload.name;
    this.code = payload.name;
    this.statusCode = payload.statusCode;
    this.retryAfter = payload.retryAfter;
  }
}

function readEnv(name: string): string | undefined {
  if (typeof process !== "undefined" && process?.env) {
    const value = process.env[name];
    return typeof value === "string" && value.trim() !== ""
      ? value.trim()
      : undefined;
  }
  return undefined;
}

function statusToErrorName(status: number): NgesendErrorName {
  switch (status) {
    case 400:
      return "validation_error";
    case 401:
      return "authentication_error";
    case 402:
      return "quota_exhausted";
    case 403:
      return "forbidden_error";
    case 404:
      return "not_found";
    case 409:
      return "idempotency_conflict";
    case 422:
      return "unprocessable_entity";
    case 429:
      return "rate_limit_exceeded";
    default:
      return status >= 500 ? "internal_server_error" : "api_error";
  }
}

function normalizeDate(value?: string | Date): string | undefined {
  if (value === undefined) return undefined;
  if (value instanceof Date) return value.toISOString();
  return value;
}

function normalizeAttachments(
  items?: EmailAttachmentInput[],
): Array<{ filename: string; content: string; content_type?: string }> | undefined {
  if (!items) return undefined;
  return items.map((att) => {
    const content =
      typeof att.content === "string" ? att.content : bytesToBase64(att.content);
    const contentType = att.content_type ?? att.contentType;
    return {
      filename: att.filename,
      content,
      ...(contentType ? { content_type: contentType } : {}),
    };
  });
}

function serializeSendEmailPayload(
  input: SendEmailPayload,
): Record<string, unknown> {
  const replyTo = input.reply_to ?? input.replyTo;
  const templateId = input.template_id ?? input.templateId;
  const scheduledAt = normalizeDate(input.scheduled_at ?? input.scheduledAt);
  const attachments = normalizeAttachments(input.attachments);

  const out: Record<string, unknown> = {
    from: input.from,
    to: input.to,
  };

  if (input.cc !== undefined) out.cc = input.cc;
  if (input.bcc !== undefined) out.bcc = input.bcc;
  if (replyTo !== undefined) out.reply_to = replyTo;
  if (input.subject !== undefined) out.subject = input.subject;
  if (input.html !== undefined) out.html = input.html;
  if (input.text !== undefined) out.text = input.text;
  if (templateId !== undefined) out.template_id = templateId;
  if (input.variables !== undefined) out.variables = input.variables;
  if (input.template !== undefined) out.template = input.template;
  if (attachments !== undefined) out.attachments = attachments;
  if (scheduledAt !== undefined) out.scheduled_at = scheduledAt;

  return out;
}

function encodePathSegment(id: string, label: string): string {
  const trimmed = id?.trim();
  if (!trimmed) {
    throw new Error(`${label} is required`);
  }
  return encodeURIComponent(trimmed);
}

export class Ngesend {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly defaultHeaders: Record<string, string>;
  private readonly timeoutMs?: number;
  private readonly throwOnError: boolean;

  readonly emails: EmailsResource;
  readonly batch: BatchResource;
  readonly domains: DomainsResource;
  readonly apiKeys: ApiKeysResource;
  readonly webhooks: WebhooksResource;
  readonly templates: TemplatesResource;

  constructor(apiKey?: string, options?: NgesendClientOptions) {
    const resolvedKey =
      apiKey?.trim() || readEnv("NGESEND_API_KEY") || readEnv("RESEND_API_KEY");
    if (!resolvedKey) {
      throw new Error(
        "Missing ngesend API key. Pass it to `new Ngesend(\"ns_live_...\")` or set the `NGESEND_API_KEY` environment variable.",
      );
    }

    const rawBase =
      options?.baseUrl?.trim() ||
      readEnv("NGESEND_BASE_URL") ||
      DEFAULT_BASE_URL;
    this.baseUrl = rawBase.replace(/\/+$/, "");

    const fetchCandidate = options?.fetch ?? globalThis.fetch;
    if (typeof fetchCandidate !== "function") {
      throw new Error(
        "Global `fetch` is not available in this runtime. Use Node.js 18+ or pass a custom `fetch` in `NgesendClientOptions`.",
      );
    }

    this.apiKey = resolvedKey;
    this.fetchImpl = options?.fetch
      ? fetchCandidate
      : fetchCandidate.bind(globalThis);
    this.defaultHeaders = { ...(options?.headers ?? {}) };
    this.timeoutMs = options?.timeoutMs;
    this.throwOnError = options?.throwOnError ?? false;

    this.emails = new EmailsResource(this);
    this.batch = new BatchResource(this);
    this.domains = new DomainsResource(this);
    this.apiKeys = new ApiKeysResource(this);
    this.webhooks = new WebhooksResource(this);
    this.templates = new TemplatesResource(this);
  }

  /** @internal */
  async request<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    options?: RequestOptions,
  ): Promise<NgesendResponse<T>> {
    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": `ngesend-node/${SDK_VERSION}`,
      ...this.defaultHeaders,
      ...(options?.headers ?? {}),
      Authorization: `Bearer ${this.apiKey}`,
    };

    if (options?.idempotencyKey?.trim()) {
      headers["Idempotency-Key"] = options.idempotencyKey.trim();
    }

    let serializedBody: string | undefined;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      serializedBody = JSON.stringify(body);
    }

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let signal = options?.signal;
    let cleanupAbortListener: (() => void) | undefined;

    if (this.timeoutMs && this.timeoutMs > 0) {
      controller = new AbortController();
      const externalSignal = signal;
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort(externalSignal.reason);
        } else {
          const onAbort = () => controller?.abort(externalSignal.reason);
          externalSignal.addEventListener("abort", onAbort, { once: true });
          cleanupAbortListener = () =>
            externalSignal.removeEventListener("abort", onAbort);
        }
      }
      signal = controller.signal;
      timeoutId = setTimeout(
        () =>
          controller?.abort(
            Object.assign(new Error(`Request timed out after ${this.timeoutMs}ms`), {
              name: "TimeoutError",
            }),
          ),
        this.timeoutMs,
      );
    }

    try {
      const response = await this.fetchImpl(url, {
        method,
        headers,
        body: serializedBody,
        signal,
      });

      const rawText = await response.text();
      let parsed: unknown = null;
      if (rawText) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          parsed = null;
        }
      }

      if (!response.ok) {
        const retryHeader = response.headers.get("retry-after");
        const retryAfter =
          retryHeader && Number.isFinite(Number(retryHeader))
            ? Number(retryHeader)
            : undefined;

        let message = `Request failed with status ${response.status}`;
        if (
          parsed &&
          typeof parsed === "object" &&
          "message" in parsed &&
          typeof (parsed as { message: unknown }).message === "string"
        ) {
          message = (parsed as { message: string }).message;
        } else if (rawText.trim()) {
          message = rawText.trim();
        }

        const errPayload: NgesendErrorPayload = {
          name: statusToErrorName(response.status),
          message,
          statusCode: response.status,
          ...(retryAfter !== undefined ? { retryAfter } : {}),
        };

        if (this.throwOnError) {
          throw new NgesendError(errPayload);
        }
        return { data: null, error: errPayload };
      }

      return { data: (parsed ?? ({} as T)) as T, error: null };
    } catch (err) {
      if (err instanceof NgesendError) {
        throw err;
      }

      const isAbort =
        err instanceof Error &&
        (err.name === "AbortError" || err.name === "TimeoutError");
      const errPayload: NgesendErrorPayload = {
        name: isAbort ? "timeout_error" : "network_error",
        message:
          err instanceof Error
            ? err.message
            : "Network request to ngesend failed",
        statusCode: 0,
      };

      if (this.throwOnError) {
        throw new NgesendError(errPayload);
      }
      return { data: null, error: errPayload };
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
      if (cleanupAbortListener) {
        cleanupAbortListener();
      }
    }
  }
}

class EmailsResource {
  constructor(private readonly client: Ngesend) {}

  /**
   * Queue a transactional email (`POST /v1/emails`).
   */
  send(
    payload: SendEmailPayload,
    options?: RequestOptions,
  ): Promise<NgesendResponse<SendEmailResponse>> {
    return this.client.request<SendEmailResponse>(
      "POST",
      "/v1/emails",
      serializeSendEmailPayload(payload),
      options,
    );
  }

  /**
   * Retrieve a single email by ID (`GET /v1/emails/{id}`). Requires `FULL_ACCESS`.
   */
  get(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<EmailRecord>> {
    const safeId = encodePathSegment(id, "Email ID");
    return this.client.request<EmailRecord>(
      "GET",
      `/v1/emails/${safeId}`,
      undefined,
      options,
    );
  }

  /**
   * List recent emails in the workspace (`GET /v1/emails`). Requires `FULL_ACCESS`.
   */
  list(options?: RequestOptions): Promise<NgesendResponse<ListEmailsResponse>> {
    return this.client.request<ListEmailsResponse>(
      "GET",
      "/v1/emails",
      undefined,
      options,
    );
  }

  /**
   * Reschedule a scheduled email (`PATCH /v1/emails/{id}`). Requires `FULL_ACCESS`.
   */
  update(
    id: string,
    payload: UpdateEmailPayload,
    options?: RequestOptions,
  ): Promise<NgesendResponse<EmailRecord>> {
    const safeId = encodePathSegment(id, "Email ID");
    const scheduledAt = normalizeDate(
      payload.scheduled_at ?? payload.scheduledAt,
    );
    return this.client.request<EmailRecord>(
      "PATCH",
      `/v1/emails/${safeId}`,
      { scheduled_at: scheduledAt },
      options,
    );
  }

  /**
   * Cancel a scheduled email before sending (`POST /v1/emails/{id}/cancel`). Requires `FULL_ACCESS`.
   */
  cancel(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<EmailRecord>> {
    const safeId = encodePathSegment(id, "Email ID");
    return this.client.request<EmailRecord>(
      "POST",
      `/v1/emails/${safeId}/cancel`,
      undefined,
      options,
    );
  }
}

class BatchResource {
  constructor(private readonly client: Ngesend) {}

  /**
   * Queue up to 100 distinct emails atomically in one HTTP request (`POST /v1/emails/batch`).
   */
  send(
    emails: SendEmailPayload[],
    options?: RequestOptions,
  ): Promise<NgesendResponse<SendBatchEmailsResponse>> {
    return this.client.request<SendBatchEmailsResponse>(
      "POST",
      "/v1/emails/batch",
      { emails: emails.map(serializeSendEmailPayload) },
      options,
    );
  }
}

class DomainsResource {
  constructor(private readonly client: Ngesend) {}

  /**
   * Register a sender domain (`POST /v1/domains`). Requires `FULL_ACCESS`.
   */
  create(
    payload: CreateDomainPayload,
    options?: RequestOptions,
  ): Promise<NgesendResponse<DomainRecord>> {
    const domainName =
      payload.domain_name ?? payload.domainName ?? payload.name ?? "";
    return this.client.request<DomainRecord>(
      "POST",
      "/v1/domains",
      {
        domain_name: domainName,
        ...(payload.region ? { region: payload.region } : {}),
      },
      options,
    );
  }

  /**
   * List workspace domains (`GET /v1/domains`). Requires `FULL_ACCESS`.
   */
  list(
    options?: RequestOptions,
  ): Promise<NgesendResponse<ListDomainsResponse>> {
    return this.client.request<ListDomainsResponse>(
      "GET",
      "/v1/domains",
      undefined,
      options,
    );
  }

  /**
   * Retrieve domain details & DNS verification status (`GET /v1/domains/{id}`). Requires `FULL_ACCESS`.
   */
  get(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<DomainRecord>> {
    const safeId = encodePathSegment(id, "Domain ID");
    return this.client.request<DomainRecord>(
      "GET",
      `/v1/domains/${safeId}`,
      undefined,
      options,
    );
  }

  /**
   * Trigger live DNS verification for a domain (`POST /v1/domains/{id}/verify`). Requires `FULL_ACCESS`.
   */
  verify(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<DomainRecord>> {
    const safeId = encodePathSegment(id, "Domain ID");
    return this.client.request<DomainRecord>(
      "POST",
      `/v1/domains/${safeId}/verify`,
      undefined,
      options,
    );
  }

  /**
   * Delete a domain from the workspace (`DELETE /v1/domains/{id}`). Requires `FULL_ACCESS`.
   */
  remove(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<DeleteResourceResponse>> {
    const safeId = encodePathSegment(id, "Domain ID");
    return this.client.request<DeleteResourceResponse>(
      "DELETE",
      `/v1/domains/${safeId}`,
      undefined,
      options,
    );
  }

  /** Alias for `domains.remove(id)`. */
  delete(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<DeleteResourceResponse>> {
    return this.remove(id, options);
  }
}

class ApiKeysResource {
  constructor(private readonly client: Ngesend) {}

  /**
   * Create a new API key (`POST /v1/api-keys`). Requires `FULL_ACCESS`.
   */
  create(
    payload: CreateApiKeyPayload,
    options?: RequestOptions,
  ): Promise<NgesendResponse<CreateApiKeyResponse>> {
    const domainId = payload.domain_id ?? payload.domainId;
    const quotaId = payload.quota_id ?? payload.quotaId;
    return this.client.request<CreateApiKeyResponse>(
      "POST",
      "/v1/api-keys",
      {
        name: payload.name,
        ...(payload.permission ? { permission: payload.permission } : {}),
        ...(payload.environment ? { environment: payload.environment } : {}),
        ...(domainId ? { domain_id: domainId } : {}),
        ...(quotaId ? { quota_id: quotaId } : {}),
      },
      options,
    );
  }

  /**
   * List active API keys (`GET /v1/api-keys`). Requires `FULL_ACCESS`.
   */
  list(
    options?: RequestOptions,
  ): Promise<NgesendResponse<ListApiKeysResponse>> {
    return this.client.request<ListApiKeysResponse>(
      "GET",
      "/v1/api-keys",
      undefined,
      options,
    );
  }

  /**
   * Revoke an API key (`DELETE /v1/api-keys/{id}`). Requires `FULL_ACCESS`.
   */
  remove(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<DeleteResourceResponse>> {
    const safeId = encodePathSegment(id, "API key ID");
    return this.client.request<DeleteResourceResponse>(
      "DELETE",
      `/v1/api-keys/${safeId}`,
      undefined,
      options,
    );
  }

  /** Alias for `apiKeys.remove(id)`. */
  delete(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<DeleteResourceResponse>> {
    return this.remove(id, options);
  }
}

class WebhooksResource {
  constructor(private readonly client: Ngesend) {}

  /**
   * Register a webhook endpoint (`POST /v1/webhooks`). Requires `FULL_ACCESS`.
   */
  create(
    payload: CreateWebhookPayload,
    options?: RequestOptions,
  ): Promise<NgesendResponse<CreateWebhookResponse>> {
    return this.client.request<CreateWebhookResponse>(
      "POST",
      "/v1/webhooks",
      { url: payload.url, events: payload.events },
      options,
    );
  }

  /**
   * List registered webhooks (`GET /v1/webhooks`). Requires `FULL_ACCESS`.
   */
  list(
    options?: RequestOptions,
  ): Promise<NgesendResponse<ListWebhooksResponse>> {
    return this.client.request<ListWebhooksResponse>(
      "GET",
      "/v1/webhooks",
      undefined,
      options,
    );
  }

  /**
   * Get a webhook by ID (`GET /v1/webhooks/{id}`). Requires `FULL_ACCESS`.
   */
  get(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<WebhookRecord>> {
    const safeId = encodePathSegment(id, "Webhook ID");
    return this.client.request<WebhookRecord>(
      "GET",
      `/v1/webhooks/${safeId}`,
      undefined,
      options,
    );
  }

  /**
   * Enable or disable a webhook (`PATCH /v1/webhooks/{id}`). Requires `FULL_ACCESS`.
   */
  update(
    id: string,
    payload: UpdateWebhookPayload,
    options?: RequestOptions,
  ): Promise<NgesendResponse<WebhookRecord>> {
    const safeId = encodePathSegment(id, "Webhook ID");
    return this.client.request<WebhookRecord>(
      "PATCH",
      `/v1/webhooks/${safeId}`,
      { status: payload.status },
      options,
    );
  }

  /**
   * Delete a webhook (`DELETE /v1/webhooks/{id}`). Requires `FULL_ACCESS`.
   */
  remove(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<DeleteResourceResponse>> {
    const safeId = encodePathSegment(id, "Webhook ID");
    return this.client.request<DeleteResourceResponse>(
      "DELETE",
      `/v1/webhooks/${safeId}`,
      undefined,
      options,
    );
  }

  /** Alias for `webhooks.remove(id)`. */
  delete(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<DeleteResourceResponse>> {
    return this.remove(id, options);
  }

  /**
   * Verify an incoming ngesend webhook `HMAC-SHA256` signature in constant time.
   */
  verify(
    rawBody: string | Uint8Array,
    headers: HeaderBag,
    secret: string,
    options?: VerifyWebhookOptions,
  ): boolean {
    return verifyWebhookSignature(rawBody, headers, secret, options);
  }

  /**
   * Verify signature and parse the raw JSON body into a typed `WebhookEventPayload`.
   */
  constructEvent(
    rawBody: string | Uint8Array,
    headers: HeaderBag,
    secret: string,
    options?: VerifyWebhookOptions,
  ): WebhookEventPayload {
    return constructWebhookEvent(rawBody, headers, secret, options);
  }
}

class TemplatesResource {
  constructor(private readonly client: Ngesend) {}

  /**
   * Create a reusable email template with `{{variable}}` placeholders (`POST /v1/templates`).
   * Requires `FULL_ACCESS`.
   */
  create(
    payload: UpsertTemplatePayload,
    options?: RequestOptions,
  ): Promise<NgesendResponse<TemplateRecord>> {
    const htmlBody = payload.html_body ?? payload.htmlBody ?? payload.html ?? "";
    const textBody = payload.text_body ?? payload.textBody ?? payload.text ?? "";
    return this.client.request<TemplateRecord>(
      "POST",
      "/v1/templates",
      {
        name: payload.name,
        subject: payload.subject,
        html_body: htmlBody,
        text_body: textBody,
      },
      options,
    );
  }

  /**
   * List templates in the workspace (`GET /v1/templates`). Requires `FULL_ACCESS`.
   */
  list(
    options?: RequestOptions,
  ): Promise<NgesendResponse<ListTemplatesResponse>> {
    return this.client.request<ListTemplatesResponse>(
      "GET",
      "/v1/templates",
      undefined,
      options,
    );
  }

  /**
   * Retrieve a template by ID (`GET /v1/templates/{id}`). Requires `FULL_ACCESS`.
   */
  get(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<TemplateRecord>> {
    const safeId = encodePathSegment(id, "Template ID");
    return this.client.request<TemplateRecord>(
      "GET",
      `/v1/templates/${safeId}`,
      undefined,
      options,
    );
  }

  /**
   * Update an existing template (`PATCH /v1/templates/{id}`). Requires `FULL_ACCESS`.
   */
  update(
    id: string,
    payload: UpsertTemplatePayload,
    options?: RequestOptions,
  ): Promise<NgesendResponse<TemplateRecord>> {
    const safeId = encodePathSegment(id, "Template ID");
    const htmlBody = payload.html_body ?? payload.htmlBody ?? payload.html ?? "";
    const textBody = payload.text_body ?? payload.textBody ?? payload.text ?? "";
    return this.client.request<TemplateRecord>(
      "PATCH",
      `/v1/templates/${safeId}`,
      {
        name: payload.name,
        subject: payload.subject,
        html_body: htmlBody,
        text_body: textBody,
      },
      options,
    );
  }

  /**
   * Delete a template (`DELETE /v1/templates/{id}`). Requires `FULL_ACCESS`.
   */
  remove(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<DeleteResourceResponse>> {
    const safeId = encodePathSegment(id, "Template ID");
    return this.client.request<DeleteResourceResponse>(
      "DELETE",
      `/v1/templates/${safeId}`,
      undefined,
      options,
    );
  }

  /** Alias for `templates.remove(id)`. */
  delete(
    id: string,
    options?: RequestOptions,
  ): Promise<NgesendResponse<DeleteResourceResponse>> {
    return this.remove(id, options);
  }
}
