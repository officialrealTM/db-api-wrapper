import express from 'express';
import cors from 'cors';
import fs from 'fs';
import { createClient } from '@motis-project/motis-fptf-client';
import { profile as transitousProfile } from '@motis-project/motis-fptf-client/p/transitous/index.js';

// Default settings
let settings = {
  port: 3000,
  locations: { defaultResults: 8 },
  journeys: { defaultResults: 5, includeStopovers: true },
  departures: { defaultDuration: 60 }
};

const settingsPath = './settings.json';
if (fs.existsSync(settingsPath)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    settings = {
      port: parsed.port || settings.port,
      locations: { ...settings.locations, ...parsed.locations },
      journeys:  { ...settings.journeys,  ...parsed.journeys  },
      departures:{ ...settings.departures,...parsed.departures }
    };
  } catch (e) {
    console.error('Fehler beim Lesen von settings.json:', e.message);
  }
}

// Maps frontend/query product names to db-vendo-client product IDs
const PRODUCT_MAP = {
  'long-distance-train': ['nationalExpress', 'national'],
  'regional-train':      ['regionalExpress', 'regional', 'suburban'],
  'tram':                ['tram'],
  'bus':                 ['bus'],
  'subway':              ['subway'],
  'ferry':               ['ferry'],
};
const ALL_PRODUCTS = ['nationalExpress', 'national', 'regionalExpress', 'regional', 'suburban', 'bus', 'ferry', 'subway', 'tram', 'taxi'];

function parseProducts(productsParam) {
  if (!productsParam) return null;
  const requested = productsParam.split(',').flatMap(p => PRODUCT_MAP[p] ?? []);
  return Object.fromEntries(ALL_PRODUCTS.map(p => [p, requested.includes(p)]));
}

// transitous leitet das Produkt aus dem GTFS-route_type der Feeds ab. Die
// deutschen Feeds (DELFI) führen RE und RB beide als REGIONAL_RAIL, daher kommt
// jeder RE als "regional" an. Für Kompatibilität mit dem früheren
// db-vendo-Format RE/IRE/REX anhand von productName bzw. Liniennamen wieder als
// "regionalExpress" ausweisen.
const REGIONAL_EXPRESS = /^(IRE|RE|REX)(?=\d|\s|$)/;

function normalizeLine(line) {
  if (line?.product !== 'regional') return;
  if (REGIONAL_EXPRESS.test(line.productName ?? '') || REGIONAL_EXPRESS.test(line.name ?? '')) {
    line.product = 'regionalExpress';
  }
}

function normalizeJourneys(data) {
  for (const journey of data?.journeys ?? []) {
    for (const leg of journey.legs ?? []) normalizeLine(leg.line);
  }
  return data;
}

function normalizeDepartures(data) {
  const departures = Array.isArray(data) ? data : data?.departures ?? [];
  for (const dep of departures) normalizeLine(dep.line);
  return data;
}

// motis-fptf-client wirft bei MOTIS-Fehlern kein Error-Objekt, sondern das
// rohe Fehler-JSON ({ error: "..." }) — err.message wäre dann undefined.
function errorMessage(err) {
  if (err instanceof Error) return err.message;
  if (typeof err?.error === 'string') return err.error;
  return String(err);
}

async function resolveStation(client, value) {
  // Bereits aufgelöste Transitous/MOTIS-IDs enthalten immer einen Doppelpunkt
  // (z.B. "de-DELFI_de:16053:8010133") — kommt so eine ID rein (etwa weil das
  // Frontend einen /locations-Vorschlag ausgewählt hat), direkt verwenden statt
  // sie fälschlich als Freitext-Suchbegriff zu behandeln.
  if (value.includes(':')) return value;
  const hits = await client.locations(value, { results: 1, stops: true, addresses: false });
  if (!hits.length) throw new Error(`Haltestelle nicht gefunden: "${value}"`);
  return hits[0].id;
}

const app = express();
const port = process.env.PORT || settings.port;

const contact = process.env.CONTACT;
if (!contact) {
  console.error('Fehler: CONTACT ist nicht gesetzt. Bitte .env anlegen (siehe .env.example) und CONTACT (E-Mail oder Website) eintragen.');
  process.exit(1);
}

const client = createClient(transitousProfile, `db-api-wrapper (${contact})`, { enrichStations: false });

app.use(cors());
app.use(express.json());

// Health check
app.get('/', (req, res) => {
  res.json({ message: 'DB API Wrapper is running!', version: '1.0.0' });
});

// 1. Haltestellen / Orte suchen
app.get('/locations', async (req, res) => {
  try {
    const { query, results } = req.query;
    if (!query) return res.status(400).json({ error: 'Parameter "query" ist erforderlich' });
    const locations = await client.locations(query, {
      results: results ? parseInt(results) : settings.locations.defaultResults,
      stops: true,
      addresses: true,
      poi: false,
    });
    res.json(locations);
  } catch (err) {
    res.status(500).json({ error: errorMessage(err) });
  }
});

// 2. Routen berechnen
app.get('/journeys', async (req, res) => {
  try {
    const { from, to } = req.query;
    if (!from || !to) return res.status(400).json({ error: 'Parameter "from" und "to" sind erforderlich' });

    const fromId = await resolveStation(client, from);
    const toId   = await resolveStation(client, to);

    const options = {
      results:   req.query.results ? parseInt(req.query.results) : settings.journeys.defaultResults,
      stopovers: settings.journeys.includeStopovers,
    };

    if (req.query.departure) options.departure = new Date(req.query.departure);
    if (req.query.bike !== undefined) options.bike = req.query.bike === 'true';
    if (req.query.accessibility) options.accessibility = req.query.accessibility;
    if (req.query.transfers !== undefined && req.query.transfers !== '') options.transfers = parseInt(req.query.transfers);

    const products = parseProducts(req.query.products);
    if (products) options.products = products;

    const data = await client.journeys(fromId, toId, options);
    res.json(normalizeJourneys(data));
  } catch (err) {
    res.status(500).json({ error: errorMessage(err) });
  }
});

// 3. Abfahrtsmonitor
app.get('/departures', async (req, res) => {
  try {
    const { station, duration } = req.query;
    if (!station) return res.status(400).json({ error: 'Parameter "station" ist erforderlich' });

    const stationId = await resolveStation(client, station);
    const data = await client.departures(stationId, {
      duration: duration ? parseInt(duration) : settings.departures.defaultDuration,
    });
    res.json(normalizeDepartures(data));
  } catch (err) {
    res.status(500).json({ error: errorMessage(err) });
  }
});

// Serve index.html at /ui — keeps GET / free for the JSON health check
app.use(express.static('.'));

app.listen(port, () => {
  console.log(`DB API Wrapper läuft auf http://localhost:${port}`);
  console.log(`Beispiel: http://localhost:${port}/journeys?from=Frankfurt(Main)Hbf&to=Berlin+Hbf`);
});
