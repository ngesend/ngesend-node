# @ngesend/node

Official Node.js, Edge, and TypeScript SDK for the [ngesend](https://ngesend.dev) transactional email API.

- **Zero runtime dependencies:** built on standard `fetch`, runs on Node.js 18+, Next.js App Router, Vercel Edge, Cloudflare Workers, Bun, and Deno.
- **Dual ESM & CommonJS:** ships `.js`, `.cjs`, and full `.d.ts` TypeScript declarations.
- **Built-in idempotency & webhook verification:** pass `idempotencyKey` on sends and verify `HMAC-SHA256` webhook signatures without extra crypto packages.

## Installation

```bash
npm install @ngesend/node
# or
pnpm add @ngesend/node
```

## Quickstart

Set `NGESEND_API_KEY` in your environment (`.env` / `.env.local`), or pass the key directly to `new Ngesend(...)`:

```typescript
import { Ngesend } from "@ngesend/node";

const ngesend = new Ngesend(process.env.NGESEND_API_KEY);

const { data, error } = await ngesend.emails.send(
  {
    from: "Acme <no-reply@acme.dev>",
    to: ["customer@example.com"],
    subject: "482910 is your Acme sign-in code",
    html: "<p>Your verification code is <strong>482910</strong>.</p>",
    text: "Your verification code is 482910.",
  },
  {
    idempotencyKey: "login-otp/attempt-9f31c2",
  },
);

if (error) {
  console.error(error.statusCode, error.name, error.message);
} else {
  console.log("Queued email ID:", data.id);
}
```

## Batch Sending (Up to 100 Emails Atomically)

Queue up to 100 distinct emails in a single HTTP call:

```typescript
const { data, error } = await ngesend.batch.send(
  [
    {
      from: "Acme <billing@acme.dev>",
      to: ["client1@example.com"],
      subject: "Invoice #101",
      html: "<p>Invoice #101 is ready.</p>",
    },
    {
      from: "Acme <billing@acme.dev>",
      to: ["client2@example.com"],
      subject: "Invoice #102",
      html: "<p>Invoice #102 is ready.</p>",
      scheduledAt: new Date(Date.now() + 3600_000),
    },
  ],
  {
    idempotencyKey: "batch-invoices-2026-12",
  },
);
```

## Sending with Templates & Attachments

`attachments` accepts either a Base64 string or a binary `Uint8Array` / Node `Buffer` (up to 5 files, 5 MB total):

```typescript
import fs from "node:fs/promises";

const pdfBuffer = await fs.readFile("./invoice-412.pdf");

await ngesend.emails.send({
  from: "Acme <billing@acme.dev>",
  to: "customer@example.com",
  replyTo: "support@acme.dev",
  templateId: "3c7f8d2a-0000-4000-8000-123456789abc",
  variables: {
    name: "Alex",
    order_id: "412",
  },
  attachments: [
    {
      filename: "invoice-412.pdf",
      content: pdfBuffer,
      contentType: "application/pdf",
    },
  ],
});
```

## Verifying Webhooks (`HMAC-SHA256`)

Always pass the **raw request body** (`await req.text()` in Next.js App Router / Fetch handlers) to `ngesend.webhooks.constructEvent` or `verifyWebhookSignature`. Signatures older than 5 minutes (`300` seconds) are rejected by default to prevent replay attacks:

```typescript
import { constructWebhookEvent, NgesendWebhookSignatureError } from "@ngesend/node";

export async function POST(req: Request) {
  const rawBody = await req.text();

  try {
    const event = constructWebhookEvent(
      rawBody,
      req.headers,
      process.env.NGESEND_WEBHOOK_SECRET!,
    );

    if (event.type === "email.bounced" || event.type === "email.complained") {
      console.warn("Suppress recipient:", event.data.to);
    }

    return Response.json({ received: true });
  } catch (err) {
    if (err instanceof NgesendWebhookSignatureError) {
      return Response.json({ error: err.message }, { status: 401 });
    }
    throw err;
  }
}
```

## Resource Management (`FULL_ACCESS` API Key)

```typescript
// Scheduled emails
await ngesend.emails.get("email-uuid");
await ngesend.emails.list();
await ngesend.emails.update("email-uuid", { scheduledAt: "2026-12-28T09:00:00Z" });
await ngesend.emails.cancel("email-uuid");

// Domains
const { data: domain } = await ngesend.domains.create({ domainName: "mail.acme.dev" });
await ngesend.domains.verify(domain!.id);
await ngesend.domains.list();

// API keys, templates, and webhooks
await ngesend.apiKeys.list();
await ngesend.templates.list();
await ngesend.webhooks.list();
```

## Error Handling

By default, methods never throw on HTTP 4xx/5xx responses and return `{ data: null, error }` instead:

- `error.statusCode`: HTTP status (`401`, `402`, `409`, `422`, `429`, etc., or `0` on network failure)
- `error.name`: machine-readable code (`rate_limit_exceeded`, `quota_exhausted`, `idempotency_conflict`, `unprocessable_entity`, etc.)
- `error.retryAfter`: parsed `Retry-After` seconds when rate-limited (`429`)

If you prefer exceptions, initialize the client with `{ throwOnError: true }` to throw `NgesendError`.

## Documentation & Pricing

- API Reference: [https://ngesend.dev/docs](https://ngesend.dev/docs)
- Pay-as-You-Send Quota Packs: [https://ngesend.dev/price](https://ngesend.dev/price)
- Console: [https://ngesend.dev/console](https://ngesend.dev/console)

## License

MIT
