import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            AGENT_WEBHOOK_SECRET: "test-webhook-secret",
            STUB_AGENT: "false",
            AGENT_WEBHOOK_URL: "https://agent.test/hook",
            WEBHOOK_DELAYS_MS: "0,0,0",
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"], include: ["test/**/*.test.ts"] },
  };
});
