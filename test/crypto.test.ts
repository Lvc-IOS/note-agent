import { describe, it, expect } from "vitest";
import { signWebhook, verifyWebhookSignature } from "../src/worker/crypto";

describe("webhook signature", () => {
  const secret = "test-secret";
  const body = '{"hello":"world"}';
  const nowSec = Math.floor(Date.now() / 1000);

  it("accepts a valid signature", async () => {
    const header = await signWebhook(secret, body, nowSec);
    const valid = await verifyWebhookSignature(secret, header, body, nowSec);
    expect(valid).toBe(true);
  });

  it("rejects altered body", async () => {
    const header = await signWebhook(secret, body, nowSec);
    const valid = await verifyWebhookSignature(secret, header, body + "x", nowSec);
    expect(valid).toBe(false);
  });

  it("rejects wrong secret", async () => {
    const header = await signWebhook(secret, body, nowSec);
    const valid = await verifyWebhookSignature("other-secret", header, body, nowSec);
    expect(valid).toBe(false);
  });

  it("rejects timestamp outside tolerance", async () => {
    const header = await signWebhook(secret, body, nowSec - 600);
    const valid = await verifyWebhookSignature(secret, header, body, nowSec);
    expect(valid).toBe(false);
  });
});
