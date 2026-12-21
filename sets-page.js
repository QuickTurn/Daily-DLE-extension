// Eigene Seite für Import/Export: Datei-Auswahl funktioniert hier in Firefox und Chrome,
// weil sich kein Popup schließen kann.

let pendingSet = null;

function setStatus(id, text, kind = "") {
  const el = document.getElementById(id);
  el.textContent = text;
  el.className = `settings-status ${kind}`.trim();
}

async function populateFolders(preselectId) {
  const folderSelect = document.getElementById("folderSelect");
  const nodes = await browser.bookmarks.getTree();
  const folders = [];

  function traverse(node, depth) {
    if (node.url) return;
    // Wurzelknoten (ohne Titel) kann keine Lesezeichen aufnehmen
    if (depth > 0) folders.push({ node, depth });
    (node.children || []).forEach((child) => traverse(child, depth + 1));
  }
  nodes.forEach((n) => traverse(n, 0));

  folders.forEach(({ node, depth }) => {
    const option = document.createElement("option");
    option.value = node.id;
    option.textContent = `${"\u00a0\u00a0".repeat(depth - 1)}${node.title || "(No name)"}`;
    folderSelect.appendChild(option);
  });

  if (preselectId && folders.some((f) => f.node.id === preselectId)) {
    folderSelect.value = preselectId;
  }
  updateExportName();
}

function selectedFolderName() {
  const option = document.getElementById("folderSelect").selectedOptions[0];
  return option ? option.textContent.trim() : "";
}

function updateExportName() {
  document.getElementById("setNameInput").value = selectedFolderName();
}

async function handleFileChosen() {
  const input = document.getElementById("setFileInput");
  const importBtn = document.getElementById("importBtn");
  pendingSet = null;
  importBtn.disabled = true;
  setStatus("importStatus", "");

  const file = input.files[0];
  if (!file) {
    setStatus("setPreview", "");
    return;
  }

  try {
    pendingSet = DleSets.parseSet(await file.text());
  } catch (e) {
    setStatus("setPreview", `Import nicht möglich: ${e.message}`, "error");
    return;
  }

  const categoryCount = new Set([...pendingSet.categories, ...pendingSet.sites.map((s) => s.category)]).size;
  setStatus("setPreview", `„${pendingSet.name}“: ${pendingSet.sites.length} Seiten in ${categoryCount} Kategorien.`, "ok");
  importBtn.disabled = false;
}

async function handleImport() {
  const importBtn = document.getElementById("importBtn");
  const folderId = document.getElementById("folderSelect").value;
  if (!pendingSet || !folderId) return;

  importBtn.disabled = true;
  try {
    const overwriteCategories = document.getElementById("overwriteCategories").checked;
    const { added, existing, changed, differing, newCategories } = await DleSets.importSet(pendingSet, folderId, { overwriteCategories });
    let text = `${added} hinzugefügt, ${existing} bereits vorhanden`;
    if (changed) text += ` (${changed} ${changed === 1 ? "Kategorie" : "Kategorien"} geändert)`;
    if (differing) text += ` (${differing} mit anderer Kategorie im Set, nicht geändert)`;
    text += ".";
    if (newCategories.length) text += ` Neue Kategorien: ${newCategories.join(", ")}.`;
    setStatus("importStatus", text, "ok");
    // Popup soll beim nächsten Öffnen diesen Ordner zeigen
    await browser.storage.local.set({ lastFolderId: folderId });
    pendingSet = null;
    document.getElementById("setFileInput").value = "";
    setStatus("setPreview", "");
  } catch (e) {
    console.error("Import failed:", e);
    setStatus("importStatus", `Import fehlgeschlagen: ${e.message}`, "error");
    importBtn.disabled = false;
  }
}

async function handleExport() {
  const folderId = document.getElementById("folderSelect").value;
  if (!folderId) return;
  const name = document.getElementById("setNameInput").value.trim() || selectedFolderName();
  const set = await DleSets.buildSet(folderId, name);
  if (set.sites.length === 0) {
    setStatus("exportStatus", "Der Ordner enthält keine Seiten zum Exportieren.", "error");
    return;
  }
  DleSets.downloadSet(set);
  setStatus("exportStatus", `${set.sites.length} Seiten exportiert.`, "ok");
}

document.addEventListener("DOMContentLoaded", async () => {
  const params = new URLSearchParams(location.search);
  const stored = await browser.storage.local.get(["lastFolderId", "overwriteCategories"]);
  await populateFolders(params.get("folder") || stored.lastFolderId);

  // Letzte Wahl merken, Standard: überschreiben
  const overwriteBox = document.getElementById("overwriteCategories");
  overwriteBox.checked = stored.overwriteCategories !== false;
  overwriteBox.addEventListener("change", () => browser.storage.local.set({ overwriteCategories: overwriteBox.checked }));

  document.getElementById("folderSelect").addEventListener("change", updateExportName);
  document.getElementById("setFileInput").addEventListener("change", handleFileChosen);
  document.getElementById("importBtn").addEventListener("click", handleImport);
  document.getElementById("exportBtn").addEventListener("click", handleExport);
});
