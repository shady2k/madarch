export const UI_HOST_PROTOCOL = "3";
export const UI_HOST_RELOAD_MODULE = `/workspace.js?reload=${UI_HOST_PROTOCOL}`;

export const HOT_RELOAD_LINES = [
  `const itemId = (it) => it.extensionId ?? it.componentId ?? it.pageId ?? (it.formats || []).join(",");`,
  `const itemKey = (it) => it.slot + ":" + itemId(it);`,
  `const fingerprint = (it) => JSON.stringify(it);`,
  `const swapCss = (url) => { const cur = document.querySelector('link[rel="stylesheet"][href^="/web.css"]'); if (!cur || cur.getAttribute("href") === url) return; const next = document.createElement("link"); next.rel = "stylesheet"; next.href = url; next.onload = () => cur.remove(); next.onerror = () => { next.remove(); console.error("[madarch:hot-reload] Theme CSS failed:", url); }; cur.after(next); };`,
  `const attachLiveReload = (handle, loaded) => {
    if (!handle || typeof handle.applyUpdate !== "function" || typeof EventSource !== "function") return;
    const connect = () => {
      const applied = new Map(loaded.map((it) => [itemKey(it), it]));
      const pending = new Map();
      let connected = false;
      const onEvent = (ev) => {
        let data;
        try { data = JSON.parse(ev.data); } catch { return; }
        if (typeof data?.themeUrl === "string") swapCss(data.themeUrl);
        const changed = Array.isArray(data?.changed) ? data.changed : [];
        const removed = Array.isArray(data?.removed) ? [...data.removed] : [];
        if (ev.type === "ready") {
          const keys = new Set(changed.map(itemKey));
          for (const it of [...applied.values(), ...pending.values()]) {
            if (!keys.has(itemKey(it))) removed.push({ slot: it.slot, id: itemId(it) });
          }
        }
        for (const { slot, id } of removed) {
          const key = slot + ":" + id;
          applied.delete(key);
          pending.delete(key);
        }
        const immediate = [];
        const batch = [];
        for (const it of changed) {
          const key = itemKey(it);
          const current = pending.get(key) ?? applied.get(key);
          if (current && fingerprint(current) === fingerprint(it)) continue;
          pending.delete(key);
          if (it.slot === "object-extension") {
            applied.set(key, it);
            immediate.push(it);
          } else {
            pending.set(key, it);
            // Validate replacements before publishing them; new registrations can remain lazy.
            batch.push(loadItem(it, applied.has(key)));
          }
        }
        if (immediate.length || removed.length) handle.applyUpdate(immediate, removed);
        const ready = ev.type === "ready";
        if ((ready && connected) || data?.invalidateAccess) handle.invalidateAccess?.();
        if (ready) connected = true;
        void Promise.all(batch).then((results) => {
          const ok = [];
          for (const result of results) {
            const key = itemKey(result.source);
            if (pending.get(key) !== result.source) continue;
            pending.delete(key);
            if (result.ok) {
              applied.set(key, result.source);
              ok.push(result.item);
            } else console.error("[madarch:hot-reload] Module reload failed:", result.source.url, result.err);
          }
          if (ok.length) handle.applyUpdate(ok);
        });
      };
      const es = new EventSource(buildUrl("/api/ui/events?host=${UI_HOST_PROTOCOL}"));
      es.addEventListener("workspace-reload", () => { es.close(); location.reload(); });
      es.addEventListener("ready", onEvent);
      es.addEventListener("ui-update", onEvent);
      handle.bindEvents?.(es);
    };
    if (handle.whenReady && typeof handle.whenReady.then === "function") {
      void handle.whenReady.then((ok) => { if (ok) connect(); }, () => {});
      return;
    }
    connect();
  };`,
];
