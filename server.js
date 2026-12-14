const express = require("express");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const app = express();
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.json({ limit: "100kb" }));

// Kategorien werden zentral definiert; POIs speichern ihre stabile categoryId.
const DEFAULT_CATEGORIES = [
  { id: "sehenswuerdigkeit", name: "Sehenswürdigkeit", color: "#d97706", icon: "🏛️" },
  { id: "park", name: "Park", color: "#16a34a", icon: "🌳" },
  { id: "restaurant", name: "Restaurant", color: "#ea580c", icon: "🍽️" },
  { id: "cafe", name: "Café", color: "#92400e", icon: "☕" },
  { id: "kultur", name: "Kultur", color: "#9333ea", icon: "🎭" },
  { id: "bildung", name: "Bildung", color: "#2563eb", icon: "🎓" },
  { id: "sonstiges", name: "Sonstiges", color: "#64748b", icon: "📍" }
];
const LEGACY_CATEGORY_MAP = {
  "Essen & Trinken": "restaurant", "Kultur": "kultur", "Natur": "park",
  "Freizeit": "sehenswuerdigkeit", "Sonstiges": "sonstiges"
};

// Eine erweiterbare JSON-Datei für sämtliche persistenten App-Daten.
const dataDir = path.join(__dirname, "data");
const dataFile = path.join(dataDir, "app-data.json");

async function ensureStore() {
  await fs.mkdir(dataDir, { recursive: true });
  try {
    await fs.access(dataFile);
  } catch {
    await fs.writeFile(dataFile, JSON.stringify({ pois: [] }, null, 2) + "\n", { flag: "wx" });
  }
}

async function readAppData() {
  await ensureStore();
  const data = JSON.parse(await fs.readFile(dataFile, "utf8"));
  if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.pois)) {
    throw new Error("App-Datendatei hat ein ungültiges Format.");
  }
  let changed = false;
  if (!Array.isArray(data.tours)) { data.tours = []; changed = true; }
  if (!Array.isArray(data.categories) || !data.categories.length) {
    data.categories = DEFAULT_CATEGORIES;
    changed = true;
  }
  const validIds = new Set(data.categories.map(category => category.id));
  const defaultId = data.categories.find(category => category.id === "sonstiges")?.id || data.categories[0].id;
  for (const poi of data.pois) {
    if (!poi.categoryId || !validIds.has(poi.categoryId)) {
      const mappedId = LEGACY_CATEGORY_MAP[poi.category] || defaultId;
      poi.categoryId = validIds.has(mappedId) ? mappedId : defaultId;
      changed = true;
    }
    const category = data.categories.find(item => item.id === poi.categoryId);
    if (category && (poi.category !== category.name || poi.categoryColor !== category.color || poi.categoryIcon !== category.icon)) {
      poi.category = category.name;
      poi.categoryColor = category.color;
      poi.categoryIcon = category.icon;
      changed = true;
    }
  }
  if (changed) {
    const tempFile = dataFile + ".tmp";
    await fs.writeFile(tempFile, JSON.stringify(data, null, 2) + "\n", "utf8");
    await fs.rename(tempFile, dataFile);
  }
  return data;
}

async function readPois() {
  return (await readAppData()).pois;
}

async function writePois(pois) {
  const data = await readAppData();
  data.pois = pois;
  const tempFile = dataFile + ".tmp";
  await fs.writeFile(tempFile, JSON.stringify(data, null, 2) + "\n", "utf8");
  await fs.rename(tempFile, dataFile);
}

function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function validatePoi(body, categories = DEFAULT_CATEGORIES) {
  const title = cleanText(body.title, 120);
  const description = cleanText(body.description, 2000);
  const address = cleanText(body.address, 300);
  const author = cleanText(body.author, 100);
  const categoryId = cleanText(body.categoryId, 80);
  const legacyCategory = cleanText(body.category, 80);
  const category = categories.find(item => item.id === categoryId)
    || categories.find(item => item.name === legacyCategory)
    || categories.find(item => item.id === LEGACY_CATEGORY_MAP[legacyCategory])
    || categories.find(item => item.id === "sonstiges")
    || categories[0];
  const lat = Number(body.lat);
  const lng = Number(body.lng);

  if (!title || !address || !author) return { error: "Bitte Titel, Adresse und Autor:in ausfüllen." };
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { error: "Die ausgewählte Kartenposition ist ungültig." };
  }
  return { poi: { title, description, address, author, categoryId: category.id, category: category.name, categoryColor: category.color, categoryIcon: category.icon, lat, lng } };
}

app.get("/", (_req, res) => {
  res.render("index", { title: "Köln entdecken" }, (error, html) => {
    if (error) {
      console.error("Startseite konnte nicht gerendert werden:", error);
      return res.status(500).type("html").send(
        "<!doctype html><html lang='de'><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>StadtApp – Startfehler</title><body style='font:16px system-ui;max-width:620px;margin:12vh auto;padding:24px;color:#24352b'><h1>Die StadtApp startet gerade nicht richtig.</h1><p>Der Server ist erreichbar, konnte aber die Startseite nicht laden. Bitte Server-Logs prüfen und anschließend neu laden.</p></body></html>"
      );
    }
    res.type("html").send(html);
  });
});
app.get("/health", async (_req, res) => {
  try {
    await ensureStore();
    await fs.access(dataDir);
    res.status(200).json({ status: "ok", service: "koeln-stadtapp" });
  } catch (error) {
    console.error("Healthcheck fehlgeschlagen:", error);
    res.status(503).json({ status: "error" });
  }
});

app.get("/api/categories", async (_req, res, next) => {
  try { res.json((await readAppData()).categories); } catch (error) { next(error); }
});

app.get("/api/tours", async (_req, res, next) => {
  try {
    const data = await readAppData();
    res.json(data.tours.map(tour => ({ ...tour, pois: tour.poiIds.map(id => data.pois.find(poi => poi.id === id)).filter(Boolean) })));
  } catch (error) { next(error); }
});

function validateTour(body, pois) {
  const name = cleanText(body.name, 120);
  const mode = cleanText(body.mode, 20);
  const poiIds = Array.isArray(body.poiIds) ? [...new Set(body.poiIds.filter(id => typeof id === "string"))] : [];
  if (!name) return { error: "Bitte einen Tour-Namen eingeben." };
  if (!["walking", "cycling", "driving"].includes(mode)) return { error: "Bitte eine gültige Fortbewegungsart wählen." };
  if (poiIds.length < 2) return { error: "Eine Tour benötigt mindestens zwei unterschiedliche POIs." };
  if (poiIds.some(id => !pois.some(poi => poi.id === id))) return { error: "Mindestens ein ausgewählter POI existiert nicht mehr." };
  return { tour: { name, mode, poiIds } };
}

app.post("/api/tours", async (req, res, next) => {
  try {
    const data = await readAppData();
    const checked = validateTour(req.body || {}, data.pois);
    if (checked.error) return res.status(400).json({ error: checked.error });
    const now = new Date().toISOString();
    const tour = { id: crypto.randomUUID(), ...checked.tour, createdAt: now, updatedAt: now };
    data.tours.push(tour);
    const tempFile = dataFile + ".tmp";
    await fs.writeFile(tempFile, JSON.stringify(data, null, 2) + "\n", "utf8");
    await fs.rename(tempFile, dataFile);
    res.status(201).json({ ...tour, pois: tour.poiIds.map(id => data.pois.find(poi => poi.id === id)) });
  } catch (error) { next(error); }
});

app.put("/api/tours/:id", async (req, res, next) => {
  try {
    const data = await readAppData();
    const index = data.tours.findIndex(tour => tour.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: "Tour nicht gefunden." });
    const checked = validateTour(req.body || {}, data.pois);
    if (checked.error) return res.status(400).json({ error: checked.error });
    data.tours[index] = { ...data.tours[index], ...checked.tour, updatedAt: new Date().toISOString() };
    const tempFile = dataFile + ".tmp";
    await fs.writeFile(tempFile, JSON.stringify(data, null, 2) + "\n", "utf8");
    await fs.rename(tempFile, dataFile);
    const tour = data.tours[index];
    res.json({ ...tour, pois: tour.poiIds.map(id => data.pois.find(poi => poi.id === id)) });
  } catch (error) { next(error); }
});

app.delete("/api/tours/:id", async (req, res, next) => {
  try {
    const data = await readAppData();
    const remaining = data.tours.filter(tour => tour.id !== req.params.id);
    if (remaining.length === data.tours.length) return res.status(404).json({ error: "Tour nicht gefunden." });
    data.tours = remaining;
    const tempFile = dataFile + ".tmp";
    await fs.writeFile(tempFile, JSON.stringify(data, null, 2) + "\n", "utf8");
    await fs.rename(tempFile, dataFile);
    res.status(204).end();
  } catch (error) { next(error); }
});

app.get("/api/pois", async (_req, res, next) => {
  try { res.json(await readPois()); } catch (error) { next(error); }
});

app.post("/api/pois", async (req, res, next) => {
  try {
    const appData = await readAppData();
    const checked = validatePoi(req.body || {}, appData.categories);
    if (checked.error) return res.status(400).json({ error: checked.error });
    const pois = appData.pois;
    const now = new Date().toISOString();
    const poi = { id: crypto.randomUUID(), ...checked.poi, createdAt: now, updatedAt: now };
    pois.push(poi);
    await writePois(pois);
    res.status(201).json(poi);
  } catch (error) { next(error); }
});

app.put("/api/pois/:id", async (req, res, next) => {
  try {
    const appData = await readAppData();
    const checked = validatePoi(req.body || {}, appData.categories);
    if (checked.error) return res.status(400).json({ error: checked.error });
    const pois = appData.pois;
    const index = pois.findIndex(poi => poi.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: "POI nicht gefunden." });
    pois[index] = { ...pois[index], ...checked.poi, updatedAt: new Date().toISOString() };
    await writePois(pois);
    res.json(pois[index]);
  } catch (error) { next(error); }
});

app.delete("/api/pois/:id", async (req, res, next) => {
  try {
    const pois = await readPois();
    const remaining = pois.filter(poi => poi.id !== req.params.id);
    if (remaining.length === pois.length) return res.status(404).json({ error: "POI nicht gefunden." });
    const data = await readAppData();
    data.pois = remaining;
    data.tours = data.tours.map(tour => ({ ...tour, poiIds: tour.poiIds.filter(id => id !== req.params.id) })).filter(tour => tour.poiIds.length >= 2);
    const tempFile = dataFile + ".tmp";
    await fs.writeFile(tempFile, JSON.stringify(data, null, 2) + "\n", "utf8");
    await fs.rename(tempFile, dataFile);
    res.status(204).end();
  } catch (error) { next(error); }
});


// KI-Reiseführer:in – API-Key ausschließlich serverseitig aus der Umgebung lesen.
app.post("/api/story/stream", async (req, res) => {
  const apiKey = process.env.KI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: "Der KI-Reiseführer ist noch nicht eingerichtet. Bitte hinterlege das GitHub Secret KI_API_KEY und starte den Dienst neu." });
  }
  const body = req.body || {};
  const title = cleanText(body.title, 120);
  const description = cleanText(body.description, 2000);
  const category = cleanText(body.category, 100);
  const address = cleanText(body.address, 300);
  const city = "Köln";
  if (!title || !address) return res.status(400).json({ error: "Für die Geschichte fehlen Titel oder Adresse des Ortes." });

  let upstream;
  try {
    upstream = await fetch("https://ki-toolbox.scc.kit.edu/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + apiKey,
        "Content-Type": "application/json",
        "Accept": "text/event-stream"
      },
      body: JSON.stringify({
        model: "kit.glm-5.3",
        stream: true,
        temperature: 0.8,
        max_tokens: 420,
        messages: [
          { role: "system", content: "Du bist eine charmante, unterhaltsame KI-Reiseführerin für Köln. Erzähle auf Deutsch eine kurze, lebendige Geschichte mit etwa 100 bis 150 Wörtern. Verknüpfe die bereitgestellten Ortsangaben kreativ, aber erfinde keine konkreten historischen Fakten, Jahreszahlen oder Ereignisse. Wenn Details unbekannt sind, erzähle atmosphärisch und kennzeichne Legenden als Legenden. Sprich das Publikum direkt an." },
          { role: "user", content: "Erzähle eine kurze Geschichte zu diesem Ort in " + city + ". Titel: " + title + ". Beschreibung: " + (description || "Keine Beschreibung angegeben") + ". Kategorie: " + (category || "Nicht angegeben") + ". Adresse: " + address + "." }
        ]
      }),
      signal: AbortSignal.timeout(60000)
    });
  } catch (error) {
    return res.status(502).json({ error: "Der KI-Dienst ist momentan nicht erreichbar. Bitte versuche es später erneut." });
  }
  if (!upstream.ok || !upstream.body) {
    let detail = "";
    try { detail = (await upstream.text()).slice(0, 500); } catch {}
    console.error("KI-Toolbox antwortete mit HTTP", upstream.status, detail);
    return res.status(502).json({ error: upstream.status === 401 || upstream.status === 403
      ? "Der KI-Dienst hat den API-Key abgelehnt. Bitte prüfe das GitHub Secret KI_API_KEY."
      : "Die Geschichte konnte gerade nicht erstellt werden. Bitte versuche es später erneut." });
  }

  res.status(200);
  res.set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no"
  });
  res.flushHeaders?.();
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const chunk = JSON.parse(payload);
          const text = chunk.choices?.[0]?.delta?.content;
          if (typeof text === "string" && text) res.write("data: " + JSON.stringify({ text }) + "\\n\\n");
        } catch { /* Nicht-JSON-SSE-Zeilen ignorieren. */ }
      }
    }
    res.write("data: [DONE]\\n\\n");
    res.end();
  } catch (error) {
    console.error("KI-Stream unterbrochen:", error);
    if (!res.writableEnded) {
      res.write("data: " + JSON.stringify({ error: "Die Verbindung zur KI wurde unterbrochen. Bitte versuche es erneut." }) + "\\n\\n");
      res.end();
    }
  } finally {
    reader.releaseLock();
  }
});

// Routenberechnung mit den öffentlichen OSRM-Profilen von routing.openstreetmap.de.
app.get("/api/route", async (req, res, next) => {
  try {
    const profiles = {
      walking: "routed-foot", cycling: "routed-bike", driving: "routed-car"
    };
    const mode = cleanText(req.query.mode, 20);
    const startLat = Number(req.query.startLat), startLon = Number(req.query.startLon);
    const endLat = Number(req.query.endLat), endLon = Number(req.query.endLon);
    if (!profiles[mode] || ![startLat,startLon,endLat,endLon].every(Number.isFinite) ||
        startLat < -90 || startLat > 90 || endLat < -90 || endLat > 90 ||
        startLon < -180 || startLon > 180 || endLon < -180 || endLon > 180) {
      return res.status(400).json({error:"Ungültige Routendaten oder Verkehrsmittel."});
    }
    const url = new URL("https://routing.openstreetmap.de/" + profiles[mode] + "/route/v1/driving/" + startLon + "," + startLat + ";" + endLon + "," + endLat);
    url.search = new URLSearchParams({overview:"full",geometries:"geojson",steps:"false"}).toString();
    const response = await fetch(url,{headers:{"User-Agent":"KoelnStadtApp/1.0 (OSRM route planner)"},signal:AbortSignal.timeout(15000)});
    if (!response.ok) return res.status(502).json({error:"Der Routing-Dienst ist gerade nicht erreichbar."});
    const data = await response.json();
    if (data.code !== "Ok" || !data.routes?.length) return res.status(404).json({error:"Für dieses Ziel wurde keine Route gefunden."});
    res.json({geometry:data.routes[0].geometry,distance:data.routes[0].distance,duration:data.routes[0].duration});
  } catch (error) { next(error); }
});

// Orts- und Adresssuche über Nominatim, auf das Kölner Stadtgebiet begrenzt.
app.get("/api/search", async (req, res, next) => {
  try {
    const query = cleanText(req.query.q, 120);
    if (query.length < 2) return res.json({ results: [] });
    const wait = Math.max(0, 1100 - (Date.now() - lastNominatimRequest));
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    lastNominatimRequest = Date.now();
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.search = new URLSearchParams({
      format: "jsonv2", q: query + ", Köln, Deutschland", limit: "7",
      addressdetails: "1", countrycodes: "de",
      viewbox: "6.75,51.08,7.16,50.82", bounded: "1"
    }).toString();
    const response = await fetch(url, {
      headers: { "User-Agent": "KoelnStadtApp/1.0 (community POI map)" },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return res.status(502).json({ error: "Die Suche ist gerade nicht verfügbar." });
    const results = await response.json();
    res.json({ results: results.map(item => ({
      name: item.name || item.display_name,
      display_name: item.display_name,
      lat: Number(item.lat), lon: Number(item.lon)
    })).filter(item => Number.isFinite(item.lat) && Number.isFinite(item.lon)) });
  } catch (error) { next(error); }
});

// Reverse-Geocoding über Nominatim; Anfrage serverseitig mit User-Agent.
let lastNominatimRequest = 0;
app.get("/api/reverse-geocode", async (req, res, next) => {
  try {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      return res.status(400).json({ error: "Ungültige Koordinaten." });
    }
    const wait = Math.max(0, 1100 - (Date.now() - lastNominatimRequest));
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    lastNominatimRequest = Date.now();
    const url = new URL("https://nominatim.openstreetmap.org/reverse");
    url.search = new URLSearchParams({ format: "jsonv2", lat: String(lat), lon: String(lon), zoom: "18", addressdetails: "1" }).toString();
    const response = await fetch(url, {
      headers: { "User-Agent": "KoelnStadtApp/1.0 (community POI map)" },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return res.status(502).json({ error: "Die Adresse konnte gerade nicht ermittelt werden." });
    const result = await response.json();
    res.json({ address: result.display_name || "" });
  } catch (error) { next(error); }
});

app.use((err, _req, res, _next) => {
  console.error("StadtApp-Fehler:", err);
  if (res.headersSent) return;
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
  res.status(status).json({
    error: status === 400 ? "Die Anfrage enthält ungültige Daten." : "Ein Serverfehler ist aufgetreten."
  });
});

const port = process.env.PORT || 3000;
ensureStore().then(() => {
  app.listen(port, "0.0.0.0", () => console.log(`Köln-StadtApp läuft auf Port ${port}`));
}).catch(error => {
  console.error("App-Datenspeicher konnte nicht initialisiert werden:", error);
  process.exit(1);
});
