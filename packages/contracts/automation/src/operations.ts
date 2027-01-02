import { defineOperation } from "@madarch/contract-operations";
import { z } from "zod";

const nonBlank = z.string().refine((text) => text.trim().length > 0);
const ruleTitle = z.object({
  ruleId: nonBlank,
  name: nonBlank.optional().catch(undefined),
  titles: z.record(z.string(), nonBlank.optional().catch(undefined)).optional().catch(undefined),
});
const page = z.object({ items: ruleTitle.optional().catch(undefined).array() });

type RuleListTitlePage = z.infer<typeof page>;

/** Decodes the title fields used by consumers of the automation rule list. */
export const automationRuleListOperation = defineOperation<Record<string, never>, RuleListTitlePage>(
  "automation.rule.list",
  (raw) => page.parse(raw),
);
