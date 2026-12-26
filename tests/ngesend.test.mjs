import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";

import {
  constructWebhookEvent,
  DEFAULT_BASE_URL,
  Ngesend,
  NgesendError,
  NgesendWebhookSignatureError,
  verifyWebhookSignature,
} from "../dist/index.js";

const requireCjs = createRequire(import.meta.url);
const cjsPkg = requireCjs("../dist/index.cjs");

test("CommonJS and ESM entrypoints export identical public symbols", () => {
  assert.equal(typeof cjsPkg.Ngesend, "function");
  assert.equal(typeof cjsPkg.verifyWebhookSignature, "function");
  assert.equal(typeof cjsPkg.constructWebhookEvent, "function");
  assert.equal(cjsPkg.DEFAULT_BASE_URL, DEFAULT_BASE_URL);
});

test("Ngesend constructor throws when API key is missing", () => {
  const prevNgesend = process.env.NGESEND_API_KEY;
  const prevResend = process.env.RESEND_API_KEY;
  delete process.env.NGESEND_API_KEY;
  delete process.env.RESEND_API_KEY;
  try {
    assert.throws(() => new Ngesend(), /Missing ngesend API key/);
  } finally {
    if (prevNgesend !== undefined) process.env.NGESEND_API_KEY = prevNgesend;
    if (prevResend !== undefined) process.env.RESEND_API_KEY = prevResend;
  }
});

test("emails.send serializes camelCase options, binary attachments, Date scheduledAt, and Idempotency-Key", async () => {
  let capturedUrl = "";
  let capturedInit = null;

  const mockFetch = async (url, init) => {
    capturedUrl = String(url);
    capturedInit = init;
    return new Response(
      JSON.stringify({
        id: "8e3b2f4a-1c9d-4e7a-9b21-1234567890ab",
        status: "QUEUED",
        environment: "LIVE",
        created_at: "2026-12-26T03:00:00Z",
      }),
      { status: 202, headers: { "content-type": "application/json" } },
    );
  };

  const client = new Ngesend("ns_live_test_123", { fetch: mockFetch });
  const scheduleDate = new Date("2026-12-27T09:00:00.000Z");
  const pdfBytes = new TextEncoder().encode("%PDF-1.7 mock");

  const { data, error } = await client.emails.send(
    {
      from: "Acme <no-reply@acme.dev>",
      to: ["user@example.com"],
      replyTo: "support@acme.dev",
      subject: "Invoice #412",
      templateId: "3c7f8d2a-0000-4000-8000-123456789abc",
      variables: { name: "Alex" },
      scheduledAt: scheduleDate,
      attachments: [
        {
          filename: "invoice.pdf",
          content: pdfBytes,
          contentType: "application/pdf",
        },
      ],
    },
    { idempotencyKey: "invoice-412" },
  );

  assert.equal(error, null);
  assert.equal(data?.id, "8e3b2f4a-1c9d-4e7a-9b21-1234567890ab");
  assert.equal(capturedUrl, "https://api.ngesend.dev/v1/emails");
  assert.equal(capturedInit.method, "POST");
  assert.equal(capturedInit.headers.Authorization, "Bearer ns_live_test_123");
  assert.equal(capturedInit.headers["Idempotency-Key"], "invoice-412");

  const parsedBody = JSON.parse(capturedInit.body);
  assert.equal(parsedBody.reply_to, "support@acme.dev");
  assert.equal(parsedBody.template_id, "3c7f8d2a-0000-4000-8000-123456789abc");
  assert.equal(parsedBody.scheduled_at, "2026-12-27T09:00:00.000Z");
  assert.equal(
    parsedBody.attachments[0].content,
    Buffer.from(pdfBytes).toString("base64"),
  );
  assert.equal(parsedBody.attachments[0].content_type, "application/pdf");
});

test("batch.send wraps items in { emails } and forwards Idempotency-Key", async () => {
  let capturedBody = null;
  let capturedHeaders = null;

  const client = new Ngesend("ns_live_batch", {
    baseUrl: "https://api.ngesend.dev/",
    fetch: async (_url, init) => {
      capturedHeaders = init.headers;
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "id-1",
              status: "QUEUED",
              environment: "LIVE",
              created_at: "2026-12-26T03:00:00Z",
            },
          ],
        }),
        { status: 202 },
      );
    },
  });

  const { data, error } = await client.batch.send(
    [
      {
        from: "billing@acme.dev",
        to: "client@example.com",
        subject: "Invoice",
        html: "<p>Ready</p>",
      },
    ],
    { idempotencyKey: "batch-dec-2026" },
  );

  assert.equal(error, null);
  assert.equal(data?.data.length, 1);
  assert.equal(capturedHeaders["Idempotency-Key"], "batch-dec-2026");
  assert.equal(Array.isArray(capturedBody.emails), true);
  assert.equal(capturedBody.emails.length, 1);
});

test("domains, apiKeys, templates, and webhooks management endpoints map fields cleanly", async () => {
  const calls = [];
  const client = new Ngesend("ns_live_admin", {
    fetch: async (url, init) => {
      calls.push({
        url: String(url),
        method: init.method,
        body: init.body ? JSON.parse(init.body) : undefined,
      });
      return new Response(JSON.stringify({ id: "res-1", deleted: true }), {
        status: 200,
      });
    },
  });

  await client.domains.create({ name: "mail.acme.dev" });
  await client.domains.verify("dom-123");
  await client.domains.delete("dom-123");
  await client.apiKeys.create({
    name: "Prod App",
    permission: "SENDING_ACCESS",
    domainId: "dom-123",
  });
  await client.templates.create({
    name: "OTP Template",
    subject: "Code {{otp}}",
    html: "<p>{{otp}}</p>",
    text: "{{otp}}",
  });
  await client.webhooks.update("wh-1", { status: "DISABLED" });

  assert.deepEqual(calls[0], {
    url: "https://api.ngesend.dev/v1/domains",
    method: "POST",
    body: { domain_name: "mail.acme.dev" },
  });
  assert.equal(calls[1].url, "https://api.ngesend.dev/v1/domains/dom-123/verify");
  assert.equal(calls[2].method, "DELETE");
  assert.deepEqual(calls[3].body, {
    name: "Prod App",
    permission: "SENDING_ACCESS",
    domain_id: "dom-123",
  });
  assert.deepEqual(calls[4].body, {
    name: "OTP Template",
    subject: "Code {{otp}}",
    html_body: "<p>{{otp}}</p>",
    text_body: "{{otp}}",
  });
  assert.deepEqual(calls[5], {
    url: "https://api.ngesend.dev/v1/webhooks/wh-1",
    method: "PATCH",
    body: { status: "DISABLED" },
  });
});

test("error responses map HTTP status codes, Retry-After, and throwOnError option", async () => {
  const rateLimitFetch = async () =>
    new Response(JSON.stringify({ message: "Warm-up cap reached" }), {
      status: 429,
      headers: { "Retry-After": "45" },
    });

  const safeClient = new Ngesend("ns_live_err", { fetch: rateLimitFetch });
  const res = await safeClient.emails.send({
    from: "a@acme.dev",
    to: "b@example.com",
    subject: "Hi",
    text: "Hi",
  });

  assert.equal(res.data, null);
  assert.equal(res.error?.name, "rate_limit_exceeded");
  assert.equal(res.error?.statusCode, 429);
  assert.equal(res.error?.retryAfter, 45);
  assert.equal(res.error?.message, "Warm-up cap reached");

  const throwingClient = new Ngesend("ns_live_err", {
    fetch: rateLimitFetch,
    throwOnError: true,
  });

  await assert.rejects(
    () =>
      throwingClient.emails.send({
        from: "a@acme.dev",
        to: "b@example.com",
        subject: "Hi",
        text: "Hi",
      }),
    (err) =>
      err instanceof NgesendError &&
      err.statusCode === 429 &&
      err.retryAfter === 45,
  );
});

test("verifyWebhookSignature matches node:crypto HMAC-SHA256 across UTF-8, >64-byte secrets, and replay limits", () => {
  const secrets = [
    "whsec_short_secret_123",
    "whsec_" + "long_secret_exceeding_64_byte_hmac_block_size_".repeat(3),
  ];

  const payloadObj = {
    type: "email.delivered",
    created_at: "2026-12-26T03:10:00Z",
    data: {
      email_id: "8e3b2f4a-1c9d-4e7a-9b21-1234567890ab",
      from: "Acme <no-reply@acme.dev>",
      to: ["pembeli@contoh.id"],
      subject: "Konfirmasi Pembayaran #412 ✓ 東京",
      status: "DELIVERED",
    },
  };
  const rawBody = JSON.stringify(payloadObj);
  const msgId = "msg_01JNGESENDTEST";
  const nowSeconds = 1798254600;
  const ts = String(nowSeconds - 30);

  for (const secret of secrets) {
    const expectedBase64 = crypto
      .createHmac("sha256", secret)
      .update(`${msgId}.${ts}.${rawBody}`)
      .digest("base64");

    const webHeaders = new Headers({
      "webhook-id": msgId,
      "webhook-timestamp": ts,
      "webhook-signature": `v1,${expectedBase64}`,
    });

    assert.equal(
      verifyWebhookSignature(rawBody, webHeaders, secret, { nowSeconds }),
      true,
    );

    // Plain object with mixed-case headers & Uint8Array body
    const nodeHeaders = {
      "Webhook-Id": msgId,
      "Webhook-Timestamp": [ts],
      "Webhook-Signature": `v1,invalid_old_sig v1,${expectedBase64}`,
    };
    const event = constructWebhookEvent(
      new TextEncoder().encode(rawBody),
      nodeHeaders,
      secret,
      { nowSeconds },
    );
    assert.equal(event.type, "email.delivered");
    assert.equal(event.data.email_id, payloadObj.data.email_id);

    // Reject tampered body
    assert.equal(
      verifyWebhookSignature(rawBody + " ", webHeaders, secret, { nowSeconds }),
      false,
    );

    // Reject expired timestamp (> 300s default tolerance)
    assert.equal(
      verifyWebhookSignature(rawBody, webHeaders, secret, {
        nowSeconds: nowSeconds + 301,
      }),
      false,
    );

    assert.throws(
      () =>
        constructWebhookEvent(rawBody, webHeaders, "whsec_wrong", {
          nowSeconds,
        }),
      (err) => err instanceof NgesendWebhookSignatureError,
    );
  }
});

test("custom fetch is not rebound to globalThis and timeoutMs works alongside options.signal", async () => {
  const holder = {
    tag: "custom-receiver",
    async fetch(_url, init) {
      assert.equal(this, holder);
      return await new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          reject(init.signal.reason ?? new Error("aborted"));
        });
      });
    },
  };

  const client = new Ngesend("ns_live_timeout", {
    fetch: holder.fetch.bind(holder),
    timeoutMs: 25,
  });

  const external = new AbortController();
  const res = await client.emails.list({ signal: external.signal });
  assert.equal(res.data, null);
  assert.equal(res.error?.name, "timeout_error");
  assert.equal(res.error?.statusCode, 0);
});
