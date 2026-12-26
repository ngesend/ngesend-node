export type NgesendEnvironment = "LIVE" | "TEST" | (string & {});

export type ApiKeyPermission = "SENDING_ACCESS" | "FULL_ACCESS";

export type WebhookStatus = "ACTIVE" | "DISABLED";

export type WebhookEventName =
  | "email.sent"
  | "email.delivered"
  | "email.bounced"
  | "email.complained"
  | "email.failed";

export type EmailStatus =
  | "QUEUED"
  | "SCHEDULED"
  | "SENDING"
  | "SENT"
  | "DELIVERED"
  | "BOUNCED"
  | "COMPLAINED"
  | "FAILED"
  | "CANCELLED"
  | (string & {});

export type NgesendErrorName =
  | "validation_error"
  | "authentication_error"
  | "quota_exhausted"
  | "forbidden_error"
  | "not_found"
  | "idempotency_conflict"
  | "unprocessable_entity"
  | "rate_limit_exceeded"
  | "network_error"
  | "timeout_error"
  | "internal_server_error"
  | "api_error";

export interface NgesendErrorPayload {
  name: NgesendErrorName;
  message: string;
  statusCode: number;
  retryAfter?: number;
}

export type NgesendResponse<T> =
  | { data: T; error: null }
  | { data: null; error: NgesendErrorPayload };

export interface NgesendClientOptions {
  /**
   * Override the API base URL. Defaults to `process.env.NGESEND_BASE_URL`
   * or `https://api.ngesend.dev`.
   */
  baseUrl?: string;
  /**
   * Custom `fetch` implementation (useful for unit tests or custom HTTP agents).
   */
  fetch?: typeof globalThis.fetch;
  /**
   * Default headers merged into every outgoing request.
   */
  headers?: Record<string, string>;
  /**
   * Optional request timeout in milliseconds.
   */
  timeoutMs?: number;
  /**
   * Throw `NgesendError` on non-2xx responses instead of returning `{ data: null, error }`.
   * Defaults to `false`.
   */
  throwOnError?: boolean;
}

export interface RequestOptions {
  /**
   * Optional idempotency key (`Idempotency-Key` header) retained for 24 hours on mutating endpoints.
   */
  idempotencyKey?: string;
  /**
   * Additional HTTP headers for this call.
   */
  headers?: Record<string, string>;
  /**
   * Optional `AbortSignal` to cancel an in-flight request.
   */
  signal?: AbortSignal;
}

export interface EmailAttachmentInput {
  filename: string;
  /**
   * Base64-encoded file bytes or raw binary `Uint8Array` / Node `Buffer`.
   */
  content: string | Uint8Array;
  /**
   * MIME type (e.g. `application/pdf`). Both `contentType` and `content_type` are accepted.
   */
  contentType?: string;
  content_type?: string;
}

export interface EmailTemplateRef {
  id: string;
  variables?: Record<string, string>;
}

export interface SendEmailPayload {
  from: string;
  to: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  /**
   * Reply-To recipient(s). Both `replyTo` and `reply_to` are accepted.
   */
  replyTo?: string | string[];
  reply_to?: string | string[];
  subject?: string;
  html?: string;
  text?: string;
  /**
   * Stored template UUID. Both `templateId` and `template_id` are accepted.
   */
  templateId?: string;
  template_id?: string;
  variables?: Record<string, string>;
  template?: EmailTemplateRef;
  attachments?: EmailAttachmentInput[];
  /**
   * Future delivery timestamp in RFC3339 format or `Date` (up to 30 days ahead).
   * Both `scheduledAt` and `scheduled_at` are accepted.
   */
  scheduledAt?: string | Date;
  scheduled_at?: string | Date;
}

export interface SendEmailResponse {
  id: string;
  status: EmailStatus;
  environment: NgesendEnvironment;
  scheduled_at?: string;
  created_at: string;
}

export interface SendBatchEmailsResponse {
  data: SendEmailResponse[];
}

export interface EmailRecord {
  id: string;
  from: string;
  to: string[];
  subject: string;
  status: EmailStatus;
  environment: NgesendEnvironment;
  ses_message_id?: string;
  html_body?: string;
  last_error?: string;
  scheduled_at?: string;
  sent_at?: string;
  delivered_at?: string;
  created_at: string;
}

export interface ListEmailsResponse {
  data: EmailRecord[];
}

export interface UpdateEmailPayload {
  /**
   * New future delivery timestamp in RFC3339 format or `Date`.
   */
  scheduledAt?: string | Date;
  scheduled_at?: string | Date;
}

export interface DomainRecord {
  id: string;
  domain_name: string;
  region: string;
  mail_from_subdomain: string;
  dkim_selector: string;
  dkim_public_key: string;
  dkim_tokens: string[];
  dkim_status: string;
  mail_from_status: string;
  verified_for_sending: boolean;
  created_at: string;
}

export interface ListDomainsResponse {
  data: DomainRecord[];
}

export interface CreateDomainPayload {
  /**
   * Sender domain (e.g. `acme.dev` or `mail.acme.dev`).
   * `domainName`, `domain_name`, and `name` are all accepted.
   */
  domainName?: string;
  domain_name?: string;
  name?: string;
  region?: string;
}

export interface DeleteResourceResponse {
  id: string;
  deleted: boolean;
}

export interface ApiKeySummary {
  id: string;
  name: string;
  key_prefix: string;
  environment: NgesendEnvironment;
  permission: ApiKeyPermission;
  domain_id?: string | null;
  domain_name?: string | null;
  quota_id?: string | null;
  quota_name?: string | null;
  created_at: string;
  last_used_at: string | null;
}

export interface ListApiKeysResponse {
  data: ApiKeySummary[];
}

export interface CreateApiKeyPayload {
  name: string;
  permission?: ApiKeyPermission;
  environment?: "LIVE" | "TEST";
  domainId?: string;
  domain_id?: string;
  quotaId?: string;
  quota_id?: string;
}

export interface CreateApiKeyResponse {
  id: string;
  token: string;
  secret: string;
  api_key: ApiKeySummary;
}

export interface WebhookRecord {
  id: string;
  url: string;
  events: WebhookEventName[];
  status: WebhookStatus;
  secret_prefix: string;
  consecutive_failures: number;
  created_at: string;
}

export interface ListWebhooksResponse {
  data: WebhookRecord[];
}

export interface CreateWebhookPayload {
  url: string;
  events: WebhookEventName[];
}

export interface CreateWebhookResponse {
  id: string;
  signing_secret: string;
  secret: string;
  webhook: WebhookRecord;
}

export interface UpdateWebhookPayload {
  status: WebhookStatus;
}

export interface TemplateRecord {
  id: string;
  workspace_id: string;
  name: string;
  subject: string;
  html_body: string;
  text_body: string;
  created_at: string;
  updated_at: string;
}

export interface ListTemplatesResponse {
  data: TemplateRecord[];
}

export interface UpsertTemplatePayload {
  name: string;
  subject: string;
  html?: string;
  text?: string;
  htmlBody?: string;
  textBody?: string;
  html_body?: string;
  text_body?: string;
}

export interface WebhookEventData {
  email_id: string;
  from: string;
  to: string[];
  subject: string;
  status: EmailStatus;
  health_score?: number;
  reason?: string;
  [key: string]: unknown;
}

export interface WebhookEventPayload {
  type: WebhookEventName | (string & {});
  created_at: string;
  data: WebhookEventData;
}

export type HeaderBag =
  | Headers
  | Record<string, string | string[] | undefined>;

export interface VerifyWebhookOptions {
  /**
   * Maximum allowed clock skew in seconds between `webhook-timestamp` and current time.
   * Defaults to `300` (5 minutes). Set to `0` to skip timestamp age checking.
   */
  toleranceSeconds?: number;
  /**
   * Override current Unix timestamp in seconds (primarily for deterministic unit tests).
   */
  nowSeconds?: number;
}
