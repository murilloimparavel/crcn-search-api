const { normalizeStaysProperty, validateSourceSnapshots, validateCatalog, internalKey } = require('./property-identity');
const { apartmentUrl } = require('./normalizer');

const { StaysClient } = require('./stays-client');

// Separate read-only budget. Never retry writes or authentication failures.
class CatalogClient extends StaysClient {
  constructor(options = {}) {
    super({ timeoutMs: 30000, ...options });
  }

  async request(path, options) {
    try {
      return await super.request(path, options);
    } catch (error) {
      if ((options?.method || 'GET') !== 'GET' ||
          !['STAYS_TIMEOUT', 'STAYS_NETWORK_ERROR'].includes(error.code)) throw error;
      return super.request(path, options);
    }
  }
}

async function pages(client, resource) {
  const rows = [];
  const ids = new Set();
  for (let page = 0; page < 100; page++) {
    const batch = await client.request('/content/' + resource + '?limit=50&skip=' + rows.length);
    if (!Array.isArray(batch)) throw new Error('invalid_page');
    if (!batch.length) return rows;
    for (const row of batch) {
      if (!row?._id || ids.has(row._id)) throw new Error('duplicate_or_missing_id');
      ids.add(row._id);
      rows.push(row);
    }
  }
  throw new Error('pagination_limit');
}

async function readProperties(client, existing) {
  const rows = await pages(client, 'properties');
  const properties = rows.map(row => {
    const item = normalizeStaysProperty(row);
    if (!item || !['active', 'inactive', 'draft'].includes(row.status)) throw new Error('invalid_property');
    return { ...item, status: row.status };
  });
  validateSourceSnapshots({ imob: [], stays: properties });
  const known = existing.properties.map(x => x.sources.stays?.id).filter(Boolean);
  const ids = new Set(properties.map(x => x.id));
  if (!ids.size || known.some(id => !ids.has(id))) throw new Error('incomplete_property_snapshot');
  return properties;
}

// Only verified identities can bridge providers. New IDs stay independent until review.
function mergeProperties(catalog, properties) {
  const next = structuredClone(catalog);
  const records = new Map(next.properties.filter(x => x.sources.stays).map(x => [x.sources.stays.id, x]));
  const keys = new Set(next.properties.map(x => x.property_key));
  const changed = [];
  for (const item of properties) {
    let record = records.get(item.id);
    if (!record) {
      const key = internalKey(item.name);
      record = {
        property_key: keys.has(key) ? key + '-stays-' + item.id : key,
        canonical_name: item.name, aliases: [], status: 'active',
        sources: { imob: null, stays: null }, match_status: 'pending_review'
      };
      keys.add(record.property_key);
      next.properties.push(record);
    }
    const previous = record.sources.stays;
    const source = { ...previous, ...item };
    if (JSON.stringify(previous) !== JSON.stringify(source)) {
      changed.push(record.property_key);
      record.sources.stays = source;
    }
  }
  return { catalog: validateCatalog(next), changed };
}

function compareListings(listings, site, filters) {
  if (!site?.success || site.source !== 'stays-live' || !Array.isArray(site.data) ||
      site.count !== site.data.length || !site.count || !listings.length) throw new Error('incomplete_listing_snapshot');
  const online = new Map();
  for (const row of site.data) {
    if (!row.staysListingId || online.has(row.staysListingId)) throw new Error('invalid_site_id');
    online.set(row.staysListingId, row.publicPagePath);
  }
  const active = new Set();
  const issues = [];
  const filterIds = new Set(filters.properties.map(x => x._id));
  for (const row of listings) {
    if (!['active', 'hidden', 'inactive', 'draft'].includes(row.status)) throw new Error('unknown_listing_status');
    if (row.status !== 'active') continue;
    const url = apartmentUrl(row);
    if (!url || active.has(row.id)) throw new Error('invalid_listing_id');
    active.add(row.id);
    if (row._idproperty && !filterIds.has(row._idproperty)) issues.push(['missing_search_filter', row.id]);
    const path = online.get(row.id);
    const base = new URL(url).pathname;
    if (!path) issues.push(['missing_site', row.id]);
    else if (path !== base && !path.startsWith(base + '/')) issues.push(['wrong_link', row.id]);
  }
  for (const id of online.keys()) if (!active.has(id)) issues.push(['not_active', id]);
  return { active: active.size, site: online.size, issues };
}

async function auditListings(client, fetchImpl = fetch) {
  const [listings, site, filters] = await Promise.all([
    pages(client, 'listings'),
    fetchImpl('https://centraldereservascaldas.com/api/accommodations', { signal: AbortSignal.timeout(60000) })
      .then(response => { if (!response.ok) throw new Error('site_unavailable'); return response.json(); }),
    client.getSearchFilters()
  ]);
  return compareListings(listings, site, filters);
}

function startCatalogSync(client, target, baseline) {
  let lastAlert = '';
  let current = baseline;
  async function refresh() {
    try {
      const result = mergeProperties(current, await readProperties(client, current));
      if (result.changed.length) {
        target.identityCatalog = current = result.catalog;
        client.searchFiltersExpiresAt = 0;
        if (target.staysClient) target.staysClient.searchFiltersExpiresAt = 0;
      }
      const audit = await auditListings(client);
      const signature = JSON.stringify(audit.issues);
      if (audit.issues.length && signature !== lastAlert) {
        console.warn(JSON.stringify({ event: 'catalog.divergence', ...audit }));
      }
      lastAlert = signature;
      console.log(JSON.stringify({ event: 'catalog.checked', updated: result.changed.length,
        active: audit.active, site: audit.site, divergences: audit.issues.length }));
    } catch (error) {
      console.error(JSON.stringify({ event: 'catalog.failed', reason: /^[a-z_]+$/.test(error.message) ? error.message : 'provider_error' }));
    } finally {
      setTimeout(refresh, 30 * 60 * 1000).unref();
    }
  }
  return refresh();
}

module.exports = { CatalogClient, pages, readProperties, mergeProperties, compareListings, auditListings, startCatalogSync };
