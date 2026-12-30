#!/usr/bin/env node
const fs = require('node:fs/promises');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env'), override: false });
const { StaysClient } = require('../src/stays-client');
const { PROPERTY_CATALOG_PATH } = require('../src/property-catalog');
const { createImobCatalogFetcher, reconcileCatalog } = require('../src/property-identity');

const { readProperties, mergeProperties, auditListings } = require('../src/catalog-sync');
const ROOT = path.join(__dirname, '..');
const REPORT_PATH = path.join(ROOT, 'data', 'property-catalog-sync-report.json');
const apply = process.argv.includes('--apply');

async function writeJsonAtomically(filePath, value) {
  const temporaryPath = `${filePath}.tmp`;
  await fs.writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`);
  await fs.rename(temporaryPath, filePath);
}

async function main() {
  const fetchImob = createImobCatalogFetcher({ baseUrl: process.env.IMOB_PUBLIC_BASE_URL || 'https://reservascrcn.com.br' });
  const staysClient = new StaysClient();
  const catalogText = await fs.readFile(PROPERTY_CATALOG_PATH, 'utf8')
    .catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
  const existing = catalogText ? JSON.parse(catalogText) : {
    schema_version: 1,
    description: 'Identidades internas CRCN com IDs e proveniência por provedor.',
    properties: [],
    last_sync: null
  };
  const [imob, stays, audit] = await Promise.all([
    fetchImob(), readProperties(staysClient, existing), auditListings(staysClient)
  ]);
  console.log(JSON.stringify({ event: 'catalog.checked', ...audit }));
  if (audit.issues.length) throw new Error('Divergências entre Stays, site e busca. Consulte catalog.checked.');
  const previousImobCount = existing.properties.filter((item) => item.sources?.imob?.status === 'active').length;
  const previousStaysCount = existing.properties.filter((item) => item.sources?.stays?.status === 'active').length;
  const minimumImobCount = Math.max(20, Math.ceil(previousImobCount * 0.95));
  const minimumStaysCount = Math.max(10, Math.ceil(previousStaysCount * 0.95));
  if (imob.length < minimumImobCount) throw new Error(`Catálogo Imob incompleto (${imob.length}; mínimo seguro ${minimumImobCount}); catálogo não alterado.`);
  if (stays.length < minimumStaysCount) throw new Error(`Catálogo Stays incompleto (${stays.length}; mínimo seguro ${minimumStaysCount}); catálogo não alterado.`);
  const result = reconcileCatalog(existing, { imob, stays: stays.filter(item => item.status === 'active') });
  const { catalog } = mergeProperties(result.catalog, stays);
  const { report } = result;
  report.stays_seen = stays.length;
  report.missing_from_stays = [];
  report.inactive = stays.filter(item => item.status !== 'active').map(item => item.id);
  // Preserve unresolved historical links while their Stays source is dormant.
  const dormant = new Set(report.inactive);
  report.pending.push(...(existing.pending_matches || []).filter(item =>
    item.source === 'stays' && dormant.has(item.id)));
  catalog.pending_matches = report.pending;
  const before = new Map(existing.properties.map(row => [row.property_key, JSON.stringify(row)]));
  report.added = catalog.properties.filter(row => !before.has(row.property_key)).map(row => row.property_key);
  report.updated = catalog.properties.filter(row => before.has(row.property_key) &&
    before.get(row.property_key) !== JSON.stringify(row)).map(row => row.property_key);
  if (!report.added.length && !report.updated.length &&
      JSON.stringify(existing.pending_matches) === JSON.stringify(catalog.pending_matches)) catalog.last_sync = existing.last_sync;

  await fs.mkdir(path.dirname(PROPERTY_CATALOG_PATH), { recursive: true });
  await writeJsonAtomically(REPORT_PATH, report);
  if (apply) await writeJsonAtomically(PROPERTY_CATALOG_PATH, catalog);
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', catalog_path: PROPERTY_CATALOG_PATH, report_path: REPORT_PATH, report }, null, 2));
  if (!apply) console.log('Simulação: use --apply para gravar o catálogo reconciliado.');
}

main().catch((error) => {
  console.error(`Falha ao sincronizar catálogo de propriedades: ${error.message}`);
  process.exitCode = 1;
});
