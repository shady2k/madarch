import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

type Server = Awaited<ReturnType<typeof startMemoryWebServer>>;

const COPY = {
  ru: {
    headings: ["Страницы", "Представления коллекций", "Предпросмотр меню"],
    frames: ["1440 px — настольный экран", "390 px — телефон"],
    pin: "Закреплено лично",
    tasks: ["Задачи", "Доска задач", "Главная"],
    pageToToggle: "Каталог сущностей",
    save: "Сохранить",
    saved: "Навигация пространства сохранена.",
  },
  en: {
    headings: ["Pages", "Collection views", "Menu preview"],
    frames: ["1440 px — desktop", "390 px — phone"],
    pin: "Pinned personally",
    tasks: ["Tasks", "Task board", "Home"],
    pageToToggle: "Entity catalog",
    save: "Save",
    saved: "Workspace navigation saved.",
  },
} as const;

type Language = keyof typeof COPY;

interface Layout {
  readonly navigationCount: number;
  readonly editorOverflow: number;
  readonly pageOverflow: number;
  readonly sideBySide: boolean;
  readonly stacked: boolean;
  readonly phoneWidth: number;
  readonly desktopVisible: boolean;
  readonly phoneVisible: boolean;
  readonly pinCount: number;
  readonly pinLabels: number;
  readonly text: string;
}

async function readLayout(page: CdpPage, width: number, pinLabel: string): Promise<Layout> {
  await page.setViewport(width, 900);
  return page.evalJs<Layout>(`(() => {
    const editor = document.querySelector('[data-testid="workspace-navigation"]');
    const preview = document.querySelector('[data-testid="workspace-navigation-preview"]');
    const desktop = document.querySelector('[data-testid="workspace-navigation-desktop"]');
    const phone = document.querySelector('[data-testid="workspace-navigation-phone"]');
    if (!editor || !preview || !desktop || !phone) throw new Error("navigation preview missing");
    const column = editor.firstElementChild;
    if (!column) throw new Error("navigation editor column missing");
    const cr = column.getBoundingClientRect();
    const pr = preview.getBoundingClientRect();
    const dr = desktop.getBoundingClientRect();
    const phr = phone.getBoundingClientRect();
    return {
      navigationCount: document.querySelectorAll('[data-testid="workspace-navigation"]').length,
      editorOverflow: editor.scrollWidth - editor.clientWidth,
      pageOverflow: document.documentElement.scrollWidth - innerWidth,
      sideBySide: pr.left >= cr.right - 1,
      stacked: pr.top >= cr.bottom - 1,
      phoneWidth: phr.width,
      desktopVisible: dr.width > 0 && dr.height > 0,
      phoneVisible: phr.width > 0 && phr.height > 0,
      pinCount: preview.querySelectorAll('[data-icon="pin"]').length,
      pinLabels: preview.querySelectorAll('[aria-label=' + JSON.stringify(${JSON.stringify(pinLabel)}) + ']').length,
      text: editor.textContent || "",
    };
  })()`);
}

function assertLayout(layout: Layout, width: number): void {
  assert.equal(layout.navigationCount, 1, "single shared navigation editor");
  assert.equal(layout.editorOverflow, 0, `${String(width)}px editor overflow`);
  assert.equal(layout.pageOverflow, 0, `${String(width)}px page overflow`);
  assert.equal(layout.desktopVisible, true, `${String(width)}px desktop preview`);
  assert.equal(layout.phoneVisible, true, `${String(width)}px phone preview`);
  assert.ok(layout.phoneWidth <= 196.5, `phone preview ${String(layout.phoneWidth)}px`);
  assert.equal(layout.pinCount, 2, "personal pin marker in both preview frames");
  assert.equal(layout.pinLabels, 2, "personal pin is labelled in both preview frames");
  if (width === 1440) {
    assert.equal(layout.sideBySide, true, "desktop preview sits beside the editor");
  } else {
    assert.equal(layout.stacked, true, "phone-width preview stacks below the editor");
  }
}

function assertCopy(layout: Layout, language: Language): void {
  const copy = COPY[language];
  for (const text of [...copy.headings, ...copy.frames, ...copy.tasks]) {
    assert.ok(layout.text.includes(text), `${language}: missing "${text}"`);
  }
}

async function openAdmin(page: CdpPage, server: Server, language: Language): Promise<void> {
  await page.evalJs(`localStorage.setItem("madarch.language", ${JSON.stringify(language)})`);
  await page.navigate(`${server.url}/?ui=${language}#settings`);
  await page.waitFor(`location.origin === ${JSON.stringify(server.url)} && Boolean(document.body)`);
  await page.evalJs(`location.hash = "#settings?tab=admin"; void 0`);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="workspace-navigation"]'))`, 15_000);
}

async function verifyLanguage(page: CdpPage, server: Server, language: Language): Promise<void> {
  const copy = COPY[language];
  await openAdmin(page, server, language);
  for (const width of [1440, 390]) {
    const layout = await readLayout(page, width, copy.pin);
    assertCopy(layout, language);
    assertLayout(layout, width);
  }
}

async function removeCatalogAndSave(page: CdpPage, server: Server, language: Language): Promise<void> {
  const copy = COPY[language];
  await page.setViewport(1440, 900);
  const clicked = await page.evalJs<boolean>(`(() => {
    const button = [...document.querySelectorAll('button[aria-pressed]')].find(
      (el) => el.textContent.trim() === ${JSON.stringify(copy.pageToToggle)} && el.getAttribute("aria-pressed") === "true",
    );
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert.equal(clicked, true, "selected catalog page option");
  await page.waitFor(
    `!document.querySelector('[data-testid="workspace-navigation-preview"]').textContent.includes(${JSON.stringify(copy.pageToToggle)})`,
  );
  const saveEnabled = await page.evalJs<boolean>(`(() => {
    const button = [...document.querySelectorAll("button")].find(
      (el) => el.textContent.trim() === ${JSON.stringify(copy.save)},
    );
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  assert.equal(saveEnabled, true, "save enabled after editing");
  await page.waitFor(
    `[...document.querySelectorAll('[role="alert"]')].some((el) => el.textContent.includes(${JSON.stringify(copy.saved)}))`,
  );
  const result = (await server.invoke("workspace.navigation", {})) as {
    navigation: { pages: string[]; views: { operation: string; view: string }[] };
  };
  assert.ok(!result.navigation.pages.includes("catalog"), "catalog page saved as removed");
  assert.ok(result.navigation.pages.includes("home"), "other template pages kept");
  assert.ok(
    result.navigation.views.some(({ operation, view }) => operation === "task.list" && view === "board"),
    "task board view kept",
  );
}

void test(
  "workspace navigation admin screen works at desktop and phone sizes in Russian and English",
  { timeout: 90_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      await server.invoke("workspace.create", {
        name: "Navigation screen",
        template: "product-management",
        plugins: ["task", "person"],
      });
      const info = (await server.invoke("workspace.navigation", {})) as {
        workspaceId: string;
        principalId: string;
      };
      await page.navigate(server.url);
      await page.waitFor(`location.origin === ${JSON.stringify(server.url)} && Boolean(document.body)`);
      const pins = JSON.stringify([{ operation: "task.list", view: "board" }]);
      const pinKey = `madarch.sidebar.pins:${JSON.stringify([info.workspaceId, info.principalId])}`;
      await page.evalJs(`localStorage.setItem(${JSON.stringify(pinKey)}, ${JSON.stringify(pins)})`);
      await verifyLanguage(page, server, "ru");
      await verifyLanguage(page, server, "en");
      await removeCatalogAndSave(page, server, "en");
    } finally {
      await page.close();
      await server.stop();
    }
  },
);
