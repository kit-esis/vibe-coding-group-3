const express = require("express");

const app = express();
app.set("view engine", "ejs");
app.set("views", "views");

app.get("/", (req, res) => {
  res.render("index", {
    title: "Köln entdecken"
  });
});

app.get("/health", (_req, res) => {
  res.status(200).send("OK");
});

app.use((err, _req, res, _next) => {
  console.error("Fehler beim Rendern der StadtApp:", err);
  res.status(500).send("Die StadtApp konnte nicht geladen werden. Bitte Server-Logs prüfen.");
});

const port = process.env.PORT || 3000;
app.listen(port, "0.0.0.0", () => {
  console.log(`Köln-StadtApp läuft auf Port ${port}`);
});
