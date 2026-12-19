import { alert, element, record, type OnboardingPage } from "@madarch/contract-ui";

interface WorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
}

interface TemplateSummary {
  readonly id: string;
  readonly title: string;
  readonly description: string;
}

function asArray(value: unknown, key: string): readonly Record<string, unknown>[] {
  const list = record(value)?.[key];
  return Array.isArray(list) ? list.map((item) => record(item)).filter((item) => item !== undefined) : [];
}

function toWorkspaces(value: unknown): readonly WorkspaceSummary[] {
  return asArray(value, "workspaces").flatMap((item) => {
    if (typeof item.id !== "string" || typeof item.name !== "string") return [];
    const template = typeof item.template === "string" ? item.template : undefined;
    return [{ id: item.id, name: item.name, ...(template ? { template } : {}) }];
  });
}

function toTemplates(value: unknown): readonly TemplateSummary[] {
  return asArray(value, "templates").flatMap((item) => {
    if (typeof item.id !== "string") return [];
    const title = typeof item.title === "string" ? item.title : item.id;
    const description = typeof item.description === "string" ? item.description : "";
    return [{ id: item.id, title, description }];
  });
}

async function runAction(button: HTMLButtonElement, feedback: HTMLElement, action: () => Promise<void>): Promise<void> {
  button.disabled = true;
  feedback.replaceChildren();
  try {
    await action();
  } catch (failure) {
    feedback.append(alert(failure instanceof Error ? failure.message : "Action failed."));
  } finally {
    button.disabled = false;
  }
}

function buildBlankForm(page: OnboardingPage, feedback: HTMLElement): HTMLElement {
  const card = element("section", undefined, "record-section");
  const form = element("form");
  const input = element("input");
  input.placeholder = "Название пространства";
  input.value = "Моё пространство";
  const button = element("button", "С нуля");
  form.append(input, button);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void runAction(button, feedback, async () => {
      await page.invoke("workspace.create", { name: input.value.trim() || "Моё пространство" }, page.signal);
      page.onReady();
    });
  });
  card.append(element("h3", "С нуля"), element("p", "Пустое пространство без преднастроенных сущностей."), form);
  return card;
}

function buildTemplateForm(
  page: OnboardingPage,
  templates: readonly TemplateSummary[],
  feedback: HTMLElement,
): HTMLElement {
  const card = element("section", undefined, "record-section");
  card.append(element("h3", "По шаблону"));
  if (!templates.length) {
    card.append(element("p", "Шаблоны пока не найдены."));
    return card;
  }
  const form = element("form");
  const select = element("select");
  for (const tpl of templates) {
    const option = element("option", `${tpl.title} — ${tpl.description}`);
    option.value = tpl.id;
    select.append(option);
  }
  const input = element("input");
  input.placeholder = "Название пространства";
  input.value = templates[0]?.title ?? "Рабочее пространство";
  const button = element("button", "Создать по шаблону");
  form.append(select, input, button);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void runAction(button, feedback, async () => {
      const name = input.value.trim() || "Рабочее пространство";
      await page.invoke("workspace.create", { name, template: select.value }, page.signal);
      page.onReady();
    });
  });
  card.append(form);
  return card;
}

function buildExistingList(
  page: OnboardingPage,
  workspaces: readonly WorkspaceSummary[],
  feedback: HTMLElement,
): HTMLElement {
  const section = element("section", undefined, "record-section");
  section.append(element("h2", "Открыть существующее"));
  if (!workspaces.length) {
    section.append(element("p", "Сохранённых пространств пока нет."));
    return section;
  }
  for (const ws of workspaces) {
    const row = element("div");
    const button = element("button", `Открыть: ${ws.name}`);
    button.addEventListener("click", () => {
      void runAction(button, feedback, async () => {
        await page.invoke("workspace.open", { workspaceId: ws.id }, page.signal);
        page.onReady();
      });
    });
    row.append(button);
    section.append(row);
  }
  return section;
}

export default async function onboarding(page: OnboardingPage): Promise<HTMLElement> {
  const [wsResult, catResult] = await Promise.all([
    page.invoke("workspace.list", {}, page.signal).catch(() => ({ workspaces: [] })),
    page.invoke("marketplace.list", { kind: "templates" }, page.signal).catch(() => ({ templates: [] })),
  ]);
  const root = element("div");
  const feedback = element("div");
  const createSection = element("section");
  createSection.append(
    element("h2", "Создать новое"),
    buildBlankForm(page, feedback),
    buildTemplateForm(page, toTemplates(catResult), feedback),
  );
  root.append(
    element("h1", "С чего начнём?"),
    feedback,
    createSection,
    buildExistingList(page, toWorkspaces(wsResult), feedback),
  );
  return root;
}
