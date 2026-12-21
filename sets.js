// Export/Import von "Sets": Lesezeichen + Kategorie-Zuordnung als JSON-Datei.
// Wird vom Popup (Export) und von sets.html (Import/Export) geladen.
// Alles liegt im Namespace DleSets, damit sich nichts mit popup.js überschneidet.
if (typeof globalThis.browser === "undefined") {
  globalThis.browser = globalThis.chrome;
}

const DleSets = (() => {
  const FORMAT_VERSION = 1;
  const FALLBACK = "Uncategorized";
  const MAX_SITES = 1000;
  const MAX_TEXT = 200;

  // Nur http/https zulassen; liefert die normalisierte URL oder null.
  function normalizeUrl(raw) {
    if (typeof raw !== "string") return null;
    try {
      const url = new URL(raw.trim());
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      return url.href;
    } catch (e) {
      return null;
    }
  }

  function cleanText(value) {
    return typeof value === "string" ? value.trim().slice(0, MAX_TEXT) : "";
  }

  async function collectFolderBookmarks(folderId) {
    const results = await browser.bookmarks.getSubTree(folderId);
    const all = [];
    (function walk(node) {
      if (node.url) all.push(node);
      if (node.children) node.children.forEach(walk);
    })(results[0]);
    return all;
  }

  // Ordnet Lesezeichen nach Kategorie-Reihenfolge und order-Wert, wie im Popup.
  function orderBookmarks(bookmarks, bookmarkData, categoryOrder) {
    const grouped = {};
    bookmarks.forEach((bm) => {
      const category = bookmarkData[bm.id]?.category || FALLBACK;
      (grouped[category] = grouped[category] || []).push(bm);
    });

    const present = Object.keys(grouped);
    const categories = [
      ...categoryOrder.filter((c) => present.includes(c)),
      ...present.filter((c) => !categoryOrder.includes(c))
    ];

    const byOrder = (a, b) =>
      (bookmarkData[a.id]?.order ?? Number.MAX_SAFE_INTEGER) - (bookmarkData[b.id]?.order ?? Number.MAX_SAFE_INTEGER);

    return categories.map((category) => ({ category, bookmarks: [...grouped[category]].sort(byOrder) }));
  }

  // Baut das Set-Objekt für einen Ordner. Kein Tagesstatus (doneToday/lastChecked).
  async function buildSet(folderId, name) {
    const stored = await browser.storage.local.get(["bookmarkData", "categoryOrder"]);
    const bookmarkData = stored.bookmarkData || {};
    const categoryOrder = stored.categoryOrder || [];
    const bookmarks = await collectFolderBookmarks(folderId);
    const groups = orderBookmarks(bookmarks, bookmarkData, categoryOrder);

    const sites = [];
    groups.forEach(({ category, bookmarks: list }) => {
      list.forEach((bm) => {
        if (!normalizeUrl(bm.url)) return; // z.B. place:/javascript:-Lesezeichen weglassen
        sites.push({ title: bm.title || bm.url, url: bm.url, category });
      });
    });

    const usedCategories = new Set(sites.map((s) => s.category));
    return {
      name: name || "Daily Set",
      version: FORMAT_VERSION,
      categories: groups.map((g) => g.category).filter((c) => usedCategories.has(c)),
      sites
    };
  }

  function fileNameFor(name) {
    const slug = String(name || "set")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return `${slug || "set"}.dle-set.json`;
  }

  // Download über einen Blob-Link, ohne "downloads"-Berechtigung.
  function downloadSet(set) {
    const blob = new Blob([JSON.stringify(set, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileNameFor(set.name);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  // Prüft eine Set-Datei. Wirft Error mit verständlicher (deutscher) Meldung.
  function parseSet(text) {
    let raw;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new Error("Die Datei ist kein gültiges JSON.");
    }

    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Die Datei enthält kein Set-Objekt.");
    }
    if (raw.version !== FORMAT_VERSION) {
      throw new Error(`Nicht unterstützte Set-Version: ${JSON.stringify(raw.version ?? null)} (erwartet: ${FORMAT_VERSION}).`);
    }
    if (!Array.isArray(raw.sites) || raw.sites.length === 0) {
      throw new Error("Das Set enthält keine Seiten („sites“ fehlt oder ist leer).");
    }
    if (raw.sites.length > MAX_SITES) {
      throw new Error(`Das Set enthält zu viele Seiten (max. ${MAX_SITES}).`);
    }
    if (raw.categories !== undefined && !Array.isArray(raw.categories)) {
      throw new Error("„categories“ muss eine Liste sein.");
    }

    const categories = [];
    (raw.categories || []).forEach((c, i) => {
      const name = cleanText(c);
      if (!name) throw new Error(`Kategorie Nr. ${i + 1} ist leer oder kein Text.`);
      categories.push(name);
    });

    const sites = raw.sites.map((site, i) => {
      const label = `Seite Nr. ${i + 1}`;
      if (!site || typeof site !== "object") throw new Error(`${label} ist kein Objekt.`);
      const url = normalizeUrl(site.url);
      if (!url) throw new Error(`${label}: ungültige oder nicht erlaubte URL (nur http/https).`);
      if (site.title !== undefined && typeof site.title !== "string") throw new Error(`${label}: „title“ muss Text sein.`);
      if (site.category !== undefined && typeof site.category !== "string") throw new Error(`${label}: „category“ muss Text sein.`);
      return {
        title: cleanText(site.title) || url,
        url,
        category: cleanText(site.category) || FALLBACK
      };
    });

    return { name: cleanText(raw.name) || "Set", categories, sites };
  }

  // Importiert ein geprüftes Set in den Ordner folderId.
  // options.overwriteCategories (Standard true): Lesezeichen, deren URL schon im
  // Ordner liegt, bekommen die Kategorie aus dem Set. Bei false bleiben sie
  // komplett unverändert, es werden nur neue Seiten angelegt.
  // Duplikate werden nur über die exakte (normalisierte) URL erkannt, nicht über die Domain.
  // Rückgabe: { added, existing, changed, differing, newCategories }
  //   changed:   vorhandene Lesezeichen, deren Kategorie geändert wurde
  //   differing: vorhandene Lesezeichen mit anderer Kategorie im Set, nicht geändert
  async function importSet(set, folderId, { overwriteCategories = true } = {}) {
    const stored = await browser.storage.local.get(["bookmarkData", "categoryStates", "categoryOrder"]);
    const bookmarkData = stored.bookmarkData || {};
    const categoryStates = stored.categoryStates || {};
    const categoryOrder = stored.categoryOrder && stored.categoryOrder.length ? stored.categoryOrder : [FALLBACK];
    if (!categoryOrder.includes(FALLBACK)) categoryOrder.push(FALLBACK);

    // Vorhandene URLs im Ordner (inkl. Unterordner) erkennen
    const folderBookmarks = await collectFolderBookmarks(folderId);
    const existingByUrl = new Map();
    folderBookmarks.forEach((bm) => {
      const url = normalizeUrl(bm.url);
      if (url && !existingByUrl.has(url)) existingByUrl.set(url, bm);
    });

    // Kategorien auflösen: Groß-/Kleinschreibung ignorieren wie in addCategory().
    // Neue Kategorien so einfügen, dass die Reihenfolge des Sets erhalten bleibt:
    // hinter die vorherige Set-Kategorie, sonst vor die nächste vorhandene,
    // sonst vor "Uncategorized".
    const lower = (name) => name.toLowerCase();
    const findExisting = (name) => categoryOrder.find((c) => lower(c) === lower(name));
    const setCategories = [];
    [...set.categories, ...set.sites.map((s) => s.category)].forEach((name) => {
      if (!setCategories.some((c) => lower(c) === lower(name))) setCategories.push(name);
    });

    // Ohne Überschreiben keine Kategorien anlegen, die nur vorhandene Lesezeichen bekämen.
    const neededByNewSites = new Set(set.sites.filter((s) => !existingByUrl.has(s.url)).map((s) => lower(s.category)));
    const onlyForExisting = (name) =>
      !overwriteCategories && set.sites.some((s) => lower(s.category) === lower(name)) && !neededByNewSites.has(lower(name));

    const newCategories = [];
    let previous = null;
    setCategories.forEach((name, i) => {
      const found = findExisting(name);
      if (found) {
        previous = found;
        return;
      }
      if (onlyForExisting(name)) return;
      let insertAt;
      if (previous && previous !== FALLBACK) {
        insertAt = categoryOrder.indexOf(previous) + 1;
      } else {
        const next = setCategories.slice(i + 1).map(findExisting).find(Boolean);
        insertAt = categoryOrder.indexOf(next || FALLBACK);
      }
      categoryOrder.splice(insertAt, 0, name);
      categoryStates[name] = { enabled: true, open: true };
      newCategories.push(name);
      previous = name;
    });
    const sites = set.sites.map((s) => ({ ...s, category: findExisting(s.category) || s.category }));

    // Neue Seiten hinter die vorhandenen Einträge der Kategorie hängen.
    // Vorhandene Lesezeichen ohne order-Wert (nie per Drag sortiert) stehen im
    // Popup hinten; damit neue Seiten nicht davor rutschen, bekommen die
    // vorhandenen Einträge einer Kategorie, in die etwas Neues kommt, zuerst
    // ihre angezeigte Position als order.
    const targetCategories = new Set(sites.filter((s) => !existingByUrl.has(s.url)).map((s) => s.category));
    const existingByCategory = {};
    folderBookmarks.forEach((bm) => {
      const cat = bookmarkData[bm.id]?.category || FALLBACK;
      if (targetCategories.has(cat)) (existingByCategory[cat] = existingByCategory[cat] || []).push(bm);
    });
    const nextOrder = {};
    Object.entries(existingByCategory).forEach(([cat, list]) => {
      if (list.some((bm) => typeof bookmarkData[bm.id]?.order !== "number")) {
        orderBookmarks(list, bookmarkData, [cat])[0].bookmarks.forEach((bm, idx) => {
          bookmarkData[bm.id] = { ...bookmarkData[bm.id], order: idx };
        });
      }
      nextOrder[cat] = Math.max(...list.map((bm) => bookmarkData[bm.id].order + 1));
    });

    let added = 0;
    let existing = 0;
    let changed = 0;
    let differing = 0;
    const createdNow = new Set(); // dieselbe URL mehrfach im Set: nur der erste Eintrag zählt
    for (const site of sites) {
      const found = existingByUrl.get(site.url);
      if (found) {
        existing++;
        if (createdNow.has(site.url)) continue;
        if ((bookmarkData[found.id]?.category || FALLBACK) !== site.category) {
          if (overwriteCategories) {
            bookmarkData[found.id] = { ...bookmarkData[found.id], category: site.category };
            changed++;
          } else {
            differing++;
          }
        }
        continue;
      }
      const created = await browser.bookmarks.create({ parentId: folderId, title: site.title, url: site.url });
      const order = nextOrder[site.category] ?? 0;
      nextOrder[site.category] = order + 1;
      bookmarkData[created.id] = { category: site.category, order };
      existingByUrl.set(site.url, created);
      createdNow.add(site.url);
      added++;
    }

    await browser.storage.local.set({ bookmarkData, categoryStates, categoryOrder });
    return { added, existing, changed, differing, newCategories };
  }

  return { FORMAT_VERSION, normalizeUrl, buildSet, downloadSet, parseSet, importSet };
})();
