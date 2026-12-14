const express = require("express");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const app = express();
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.json({ limit: "100kb" }));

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

function validatePoi(body) {
  const title = cleanText(body.title, 120);
  const description = cleanText(body.description, 2000);
  const address = cleanText(body.address, 300);
  const author = cleanText(body.author, 100);
  const allowedCategories = ["Essen & Trinken", "Kultur", "Natur", "Freizeit", "Sonstiges"];
  const category = allowedCategories.includes(body.category) ? body.category : "Sonstiges";
  const lat = Number(body.lat);
  const lng = Number(body.lng);

  if (!title || !address || !author) return { error: "Bitte Titel, Adresse und Autor:in ausfüllen." };
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { error: "Die ausgewählte Kartenposition ist ungültig." };
  }
  return { poi: { title, description, address, author, category, lat, lng } };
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

app.get("/api/pois", async (_req, res, next) => {
  try { res.json(await readPois()); } catch (error) { next(error); }
});

app.post("/api/pois", async (req, res, next) => {
  try {
    const checked = validatePoi(req.body || {});
    if (checked.error) return res.status(400).json({ error: checked.error });
    const pois = await readPois();
    const now = new Date().toISOString();
    const poi = { id: crypto.randomUUID(), ...checked.poi, createdAt: now, updatedAt: now };
    pois.push(poi);
    await writePois(pois);
    res.status(201).json(poi);
  } catch (error) { next(error); }
});

app.put("/api/pois/:id", async (req, res, next) => {
  try {
    const checked = validatePoi(req.body || {});
    if (checked.error) return res.status(400).json({ error: checked.error });
    const pois = await readPois();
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
    await writePois(remaining);
    res.status(204).end();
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
