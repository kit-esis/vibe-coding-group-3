const express = require("express");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const app = express();
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.json({ limit: "100kb" }));

// Sämtliche persistenten App-Daten liegen im Docker-Volume /app/data.
const dataDir = path.join(__dirname, "data");
const dataFile = path.join(dataDir, "app-data.json");

async function ensureStore() {
  await fs.mkdir(dataDir, { recursive: true });
  try {
    await fs.access(dataFile);
  } catch {
    await fs.writeFile(poisFile, "[]\n", { flag: "wx" });
  }
}

async function readPois() {
  await ensureStore();
  const raw = await fs.readFile(poisFile, "utf8");
  const pois = JSON.parse(raw);
  if (!Array.isArray(pois)) throw new Error("POI-Datendatei hat ein ungültiges Format.");
  return pois;
}

async function writePois(pois) {
  await ensureStore();
  const tempFile = poisFile + ".tmp";
  await fs.writeFile(tempFile, JSON.stringify(pois, null, 2) + "\n", "utf8");
  await fs.rename(tempFile, poisFile);
}

function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function validatePoi(body) {
  const title = cleanText(body.title, 120);
  const description = cleanText(body.description, 2000);
  const address = cleanText(body.address, 300);
  const author = cleanText(body.author, 100);
  const lat = Number(body.lat);
  const lng = Number(body.lng);

  if (!title || !address || !author) {
    return { error: "Bitte Titel, Adresse und Autor:in ausfüllen." };
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { error: "Die ausgewählte Kartenposition ist ungültig." };
  }
  return { poi: { title, description, address, author, lat, lng } };
}

app.get("/", (_req, res) => res.render("index", { title: "Köln entdecken" }));

app.get("/health", (_req, res) => res.status(200).send("OK"));

app.get("/api/pois", async (_req, res, next) => {
  try {
    res.json(await readPois());
  } catch (error) { next(error); }
});

app.post("/api/pois", async (req, res, next) => {
  try {
    const checked = validatePoi(req.body || {});
    if (checked.error) return res.status(400).json({ error: checked.error });
    const pois = await readPois();
    const poi = { id: crypto.randomUUID(), ...checked.poi, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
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

// Reverse-Geocoding über Nominatim. Die Anfrage läuft serverseitig mit User-Agent.
app.get("/api/reverse-geocode", async (req, res, next) => {
  try {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      return res.status(400).json({ error: "Ungültige Koordinaten." });
    }
    const url = new URL("https://nominatim.openstreetmap.org/reverse");
    url.search = new URLSearchParams({ format: "jsonv2", lat: String(lat), lon: String(lon), zoom: "18", addressdetails: "1" }).toString();
    const response = await fetch(url, {
      headers: { "User-Agent": "KoelnStadtApp/1.0 (community POI map)" }
    });
    if (!response.ok) return res.status(502).json({ error: "Die Adresse konnte gerade nicht ermittelt werden." });
    const result = await response.json();
    res.json({ address: result.display_name || "" });
  } catch (error) { next(error); }
});

app.use((err, _req, res, _next) => {
  console.error("StadtApp-Fehler:", err);
  res.status(500).json({ error: "Ein Serverfehler ist aufgetreten." });
});

const port = process.env.PORT || 3000;
ensureStore().then(() => {
  app.listen(port, "0.0.0.0", () => console.log(`Köln-StadtApp läuft auf Port ${port}`));
}).catch(error => {
  console.error("POI-Datenspeicher konnte nicht initialisiert werden:", error);
  process.exit(1);
});
