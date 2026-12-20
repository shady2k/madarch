import type { Automation, AutomationRule, AutomationRun } from "./types.ts";
import { platformEvents, queue } from "@madarch/contract-queue";
import { scopedOperations } from "@madarch/contract-operations";
import type { Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import { bindRules, deliveryFor, nextOccurrence, ruleBinding, runKey } from "./schedule.ts";
import { executeRule } from "./execute.ts";

/** @public */
export const automation: ServiceToken<Automation> = { name: "automation", version: "1.0.0" };

function matches(rule: AutomationRule, topic: string, scheduled: string | undefined): boolean {
  if (scheduled) return "cron" in rule.trigger && topic === "automation.schedule";
  return "topic" in rule.trigger && rule.trigger.topic === topic;
}

async function activate(ctx: PluginContext, rules: ReadonlyMap<string, AutomationRule>): Promise<void> {
  const broker = ctx.get(queue);
  const events = ctx.get(platformEvents);
  const operations = ctx.get(scopedOperations);
  if (!broker || !events || !operations) throw new Error("Missing automation service");
  const history: AutomationRun[] = [];
  const remember = (run: AutomationRun) => {
    history.push(Object.freeze(run));
    if (history.length > 1000) history.shift();
  };
  const bindings = new Map(
    [...rules.values()].map((rule) => [runKey(rule.authority.workspaceId, ruleBinding(rule)), rule]),
  );
  ctx.effect(() =>
    broker.consume("automation", async (delivery, signal, attempt) => {
      const rule = bindings.get(runKey(delivery.event.workspaceId, delivery.subscriptionId));
      if (!rule || !matches(rule, delivery.event.topic, delivery.notBefore)) return;
      const next = delivery.notBefore && nextOccurrence(rule, new Date(delivery.notBefore));
      if (next) await broker.enqueue([next], signal);
      await executeRule(operations, rule, delivery.event, signal, attempt, remember);
    }),
  );
  for (const rule of rules.values()) {
    if ("topic" in rule.trigger) {
      const { workspaceId } = rule.authority;
      const subscription = { id: `automation:${ruleBinding(rule)}`, workspaceId, topic: rule.trigger.topic };
      ctx.effect(() =>
        events.subscribe(subscription, (event, signal) => broker.enqueue([deliveryFor(rule, event)], signal)),
      );
    }
    const next = nextOccurrence(rule, new Date());
    if (next) await broker.enqueue([next], ctx.signal);
  }
  ctx.provide(automation, { history: (workspaceId) => history.filter((run) => run.workspaceId === workspaceId) });
}

/** @public */
export function createAutomation(definitions: readonly AutomationRule[]): Plugin {
  const rules = bindRules(definitions);
  return {
    manifest: {
      id: "automation",
      requires: [queue.name, platformEvents.name, scopedOperations.name],
      provides: [automation.name],
    },
    setup: (ctx) => activate(ctx, rules),
  };
}
