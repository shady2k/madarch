import { browserWorkspaceCalls, browserWorkspaceOps } from "../test-support/browser-workspace-operations.ts";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer } from "./ui-browser-cdp.test.ts";
import { assertFocusAndValidation, assertFormLayout } from "./alx-5440-form-actions-assertions.ts";
import { openConnectForm } from "./alx-5440-form-actions-metrics.ts";

void test(
  "FormActions keeps >=8px spacing, primary placement, single-line selects and one focus order at desktop/mobile",
  { timeout: 90_000 },
  async () => {
    const server = await startMemoryWebServer();
    try {
      await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
        name: "Form actions test",
        template: "product-management",
        contentLanguage: "ru",
      });
      const page = await launchCdpPage();
      try {
        await openConnectForm(page, server.url);
        await assertFormLayout(page, 1440, 900);
        await assertFormLayout(page, 390, 844);
        await assertFocusAndValidation(page);
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);
