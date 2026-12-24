import assert from "node:assert/strict";
import { test } from "node:test";
import { navigationPinsStorageKey } from "../packages/contracts/ui/src/index.ts";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

type Server = Awaited<ReturnType<typeof startMemoryWebServer>>;

const COPY = {
  ru: {
    headings: ["Страницы", "Представления коллекций", "Предпросмотр меню"],
    frames: ["1440 px — настольный экран", "390 px — телефон"],
    pin: "Закреплено лично",
    tasks: ["Задачи", "Доска задач", "Главная"],
    pageToToggle: "Каталог сущностей",
    homeDown: "Ниже: Главная",
    save: "Сохранить",
    saved: "Навигация пространства сохранена.",
    previewEmpty: "В меню пока ничего не выбрано.",
  },
  en: {
    headings: ["Pages", "Collection views", "Menu preview"],
    frames: ["1440 px — desktop", "390 px — phone"],
    pin: "Pinned personally",
    tasks: ["Tasks", "Task board", "Home"],
    pageToToggle: "Entity catalog",
    homeDown: "Move Home down",
    save: "Save",
    saved: "Workspace navigation saved.",
    previewEmpty: "No menu items are selected.",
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

interface SidebarMenu {
  readonly top: readonly string[];
  readonly bottom: readonly string[];
  readonly groups: readonly string[];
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
  const origin = JSON.stringify(server.url);
  if (!(await page.evalJs<boolean>(`location.origin === ${origin}`))) {
    await page.navigate(`${server.url}/`);
    await page.waitFor(`location.origin === ${origin} && Boolean(document.body)`);
  }
  await page.evalJs(`localStorage.setItem("madarch.language", ${JSON.stringify(language)})`);
  await page.navigate(`${server.url}/?ui=${language}#settings`);
  await page.waitFor(`location.origin === ${origin} && Boolean(document.body)`);
  await page.evalJs(`location.hash = "#settings?section=navigation"; void 0`);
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

function previewIncludes(page: CdpPage, text: string): Promise<boolean> {
  return page.evalJs<boolean>(`(() => {
    const preview = document.querySelector('[data-testid="workspace-navigation-preview"]');
    return Boolean(preview && (preview.textContent || "").includes(${JSON.stringify(text)}));
  })()`);
}

async function setPins(page: CdpPage, key: string, views: readonly object[]): Promise<void> {
  await page.evalJs(`(() => {
    localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(JSON.stringify(views))});
    window.dispatchEvent(new Event("storage"));
  })()`);
}

async function clickAria(page: CdpPage, label: string): Promise<void> {
  const clicked = await page.evalJs<boolean>(`(() => {
    const button = [...document.querySelectorAll("button")].find(
      (el) => el.getAttribute("aria-label") === ${JSON.stringify(label)},
    );
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  assert.equal(clicked, true, `enabled button: ${label}`);
}

async function clickSave(page: CdpPage, language: Language): Promise<void> {
  const copy = COPY[language];
  const clicked = await page.evalJs<boolean>(`(() => {
    const button = [...document.querySelectorAll("button")].find(
      (el) => el.textContent.trim() === ${JSON.stringify(copy.save)},
    );
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  assert.equal(clicked, true, "save enabled after editing");
  await page.waitFor(
    `[...document.querySelectorAll('[role="alert"]')].some((el) => el.textContent.includes(${JSON.stringify(copy.saved)}))`,
  );
}

async function readSidebar(
  page: CdpPage,
  server: Server,
  language: Language,
  isReady?: (menu: SidebarMenu) => boolean,
): Promise<SidebarMenu> {
  await page.navigate(`${server.url}/?ui=${language}`);
  await page.waitFor(
    `location.origin === ${JSON.stringify(server.url)} && Boolean(document.querySelector(".ui-sidebar"))`,
    15_000,
  );
  const read = () =>
    page.evalJs<SidebarMenu>(`(() => {
      const sidebar = document.querySelector(".ui-sidebar");
      if (!sidebar) throw new Error("sidebar missing");
      const labels = (section) => [...sidebar.querySelectorAll(section + " a")].map((link) => {
        const truncate = link.querySelector("span.truncate");
        return (truncate ? truncate.textContent : link.textContent || "").trim();
      });
      return {
        top: labels('[data-section="top"]'),
        bottom: labels('[data-section="bottom"]'),
        groups: labels('[data-section="groups"]'),
      };
    })()`);
  if (!isReady) {
    await page.evalJs(`new Promise((resolve) => setTimeout(resolve, 350))`);
    return read();
  }
  const deadline = Date.now() + 15_000;
  let menu = await read();
  while (!isReady(menu) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    menu = await read();
  }
  return menu;
}

async function moveHomeDownAndSave(page: CdpPage, server: Server, language: Language): Promise<void> {
  const copy = COPY[language];
  await page.setViewport(1440, 900);
  await clickAria(page, copy.homeDown);
  await page.waitFor(`(() => {
    const preview = document.querySelector('[data-testid="workspace-navigation-preview"]');
    const text = preview ? preview.textContent || "" : "";
    return text.indexOf(${JSON.stringify(copy.pageToToggle)}) >= 0 &&
      text.indexOf(${JSON.stringify(copy.tasks[2])}) >= 0 &&
      text.indexOf(${JSON.stringify(copy.pageToToggle)}) < text.indexOf(${JSON.stringify(copy.tasks[2])});
  })()`);
  await clickSave(page, language);
  const result = (await server.invoke("workspace.navigation", {})) as {
    navigation: { pages: string[]; views: { operation: string; view: string }[] };
  };
  assert.equal(result.navigation.pages[0], "catalog", "reordered page saved first");
  assert.ok(result.navigation.pages.includes("home"), "home page kept");
  assert.ok(
    result.navigation.views.some(({ operation, view }) => operation === "task.list" && view === "default"),
    "task default view kept",
  );
}

async function clearSelectedOptions(page: CdpPage): Promise<void> {
  for (let step = 0; step < 40; step += 1) {
    const clicked = await page.evalJs<boolean>(`(() => {
      const selected = [...document.querySelectorAll('button[aria-pressed="true"]')];
      if (!selected.length) return false;
      selected[0].click();
      return true;
    })()`);
    if (!clicked) return;
    await page.evalJs(`new Promise((resolve) => setTimeout(resolve, 30))`);
  }
  assert.fail("selected navigation options were not cleared");
}

const BOARD_PIN = [{ operation: "task.list", view: "board" }];

async function verifyPinStorageSync(page: CdpPage, pinKey: string): Promise<void> {
  await setPins(page, pinKey, []);
  await page.waitFor(`(() => {
    const preview = document.querySelector('[data-testid="workspace-navigation-preview"]');
    return Boolean(preview && !(preview.textContent || "").includes("Task board"));
  })()`);
  await setPins(page, pinKey, BOARD_PIN);
  await page.waitFor(`(() => {
    const preview = document.querySelector('[data-testid="workspace-navigation-preview"]');
    return Boolean(preview && (preview.textContent || "").includes("Task board"));
  })()`);
  assert.equal(await previewIncludes(page, COPY.en.tasks[1]), true, "pin follows shared storage events");
}

async function assertParticipantMenu(page: CdpPage, server: Server, pinKey: string): Promise<void> {
  await moveHomeDownAndSave(page, server, "en");
  const hasCatalogBeforeHome = (menu: SidebarMenu) => {
    const catalog = menu.top.indexOf(COPY.en.pageToToggle);
    const home = menu.top.indexOf(COPY.en.tasks[2]);
    return catalog >= 0 && home >= 0 && catalog < home;
  };
  const withPin = await readSidebar(
    page,
    server,
    "en",
    (menu) => hasCatalogBeforeHome(menu) && menu.groups.includes(COPY.en.tasks[1]),
  );
  assert.ok(withPin.top.includes(COPY.en.pageToToggle), "participant sees catalog page");
  assert.ok(withPin.top.includes(COPY.en.tasks[2]), "participant sees home page");
  assert.ok(
    withPin.top.indexOf(COPY.en.pageToToggle) < withPin.top.indexOf(COPY.en.tasks[2]),
    "saved page order reaches participant sidebar",
  );
  assert.ok(withPin.groups.includes(COPY.en.tasks[1]), "pinned board is visible without tasks");
  assert.ok(!withPin.groups.includes(COPY.en.tasks[0]), "unpinned empty default view stays hidden");

  await setPins(page, pinKey, []);
  const withoutPin = await readSidebar(
    page,
    server,
    "en",
    (menu) => hasCatalogBeforeHome(menu) && !menu.groups.includes(COPY.en.tasks[1]),
  );
  assert.ok(!withoutPin.groups.includes(COPY.en.tasks[1]), "participant without pin sees no board");
  assert.ok(!withoutPin.groups.includes(COPY.en.tasks[0]), "participant without pin sees no empty default view");
  assert.ok(
    withoutPin.top.indexOf(COPY.en.pageToToggle) < withoutPin.top.indexOf(COPY.en.tasks[2]),
    "page order remains shared without personal pin",
  );
}

async function verifyAdminSizesAndPins(page: CdpPage, server: Server): Promise<void> {
  await server.invoke("workspace.create", {
    name: "Navigation screen",
    template: "product-management",
    plugins: ["task", "person"],
  });
  const info = (await server.invoke("workspace.navigation", {})) as { workspaceId: string; principalId: string };
  await page.navigate(server.url);
  await page.waitFor(`location.origin === ${JSON.stringify(server.url)} && Boolean(document.body)`);
  const pinKey = navigationPinsStorageKey(info);
  await page.evalJs(`localStorage.setItem(${JSON.stringify(pinKey)}, ${JSON.stringify(JSON.stringify(BOARD_PIN))})`);
  await verifyLanguage(page, server, "ru");
  await verifyLanguage(page, server, "en");
  await verifyPinStorageSync(page, pinKey);
  await assertParticipantMenu(page, server, pinKey);
}

async function verifyDefaultAndEmptyMenu(page: CdpPage, server: Server): Promise<void> {
  await server.invoke("workspace.create", { name: "Fresh navigation", plugins: ["task"] });
  const initialNavigation = (await server.invoke("workspace.navigation", {})) as { navigation: unknown };
  assert.equal(initialNavigation.navigation, null, "fresh workspace has no saved navigation config");
  await openAdmin(page, server, "en");
  const initial = await page.evalJs<{ text: string; saveDisabled: boolean }>(`(() => {
    const preview = document.querySelector('[data-testid="workspace-navigation-preview"]');
    const button = [...document.querySelectorAll("button")].find((el) => el.textContent.trim() === "Save");
    return {
      text: preview ? preview.textContent || "" : "",
      saveDisabled: Boolean(button && button.disabled),
    };
  })()`);
  assert.ok(initial.text.includes(COPY.en.tasks[2]), "empty preview shows default home");
  assert.ok(initial.text.includes(COPY.en.pageToToggle), "empty preview shows default catalog");
  assert.equal(initial.saveDisabled, true, "unchanged default menu is not dirty");
  await moveHomeDownAndSave(page, server, "en");
  const saved = (await server.invoke("workspace.navigation", {})) as {
    navigation: { pages: string[]; views: { operation: string; view: string }[] };
  };
  assert.ok(saved.navigation.pages.includes("home"), "saving keeps default home page");
  assert.ok(saved.navigation.pages.includes("catalog"), "saving keeps catalog page");
  assert.ok(
    saved.navigation.views.some(({ operation, view }) => operation === "task.list" && view === "default"),
    "saving keeps existing default view",
  );
  await openAdmin(page, server, "en");
  await clearSelectedOptions(page);
  await clickSave(page, "en");
  const empty = (await server.invoke("workspace.navigation", {})) as {
    navigation: { pages: string[]; views: unknown[] };
  };
  assert.deepEqual(empty.navigation, { pages: [], views: [] }, "explicitly empty menu is stored");
  await openAdmin(page, server, "en");
  assert.equal(await previewIncludes(page, COPY.en.previewEmpty), true, "empty config is not refilled with defaults");
  const selected = await page.evalJs<number>(`document.querySelectorAll('button[aria-pressed="true"]').length`);
  assert.equal(selected, 0, "empty config keeps no selected pages or views");
  const menu = await readSidebar(page, server, "en");
  assert.deepEqual(menu, { top: [], bottom: [], groups: [] }, "intentionally empty menu hides pages and views");
}

void test(
  "workspace navigation admin screen works at desktop and phone sizes in Russian and English with participant menu rules",
  { timeout: 120_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      await verifyAdminSizesAndPins(page, server);
    } finally {
      await page.close();
      await server.stop();
    }
  },
);

void test(
  "workspace navigation starts from the real default menu and distinguishes an intentionally empty menu",
  { timeout: 120_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      await verifyDefaultAndEmptyMenu(page, server);
    } finally {
      await page.close();
      await server.stop();
    }
  },
);
