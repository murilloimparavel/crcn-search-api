const test = require('node:test');
const assert = require('node:assert/strict');
const { readProperties, mergeProperties, compareListings, pages } = require('../src/catalog-sync');

const empty = { properties: [] };
const row = { _id: 'one', id: 'ABC', status: 'active', internalName: 'Flat' };
const mock = rows => ({ request: async path => path.endsWith('skip=0') ? rows : [] });

test('paginated snapshots reject invalid and repeated pages', async () => {
  const calls = [];
  const rows = await pages({ request: async path => {
    calls.push(path);
    return calls.length > 2 ? [] : [{ _id: String(calls.length) }];
  } }, 'properties');
  assert.equal(rows.length, 2);
  assert.match(calls[2], /skip=2$/);
  await assert.rejects(pages({ request: async () => [row] }, 'properties'), /duplicate/);
  await assert.rejects(readProperties(mock([{ ...row, status: 'unknown' }]), empty));
});

test('incremental import retains identities, handles deactivation and never deletes missing records', async () => {
  const props = await readProperties(mock([row]), empty);
  const first = mergeProperties(empty, props);
  assert.deepEqual(empty.properties, []);
  assert.deepEqual(mergeProperties(first.catalog, props).changed, []);
  const entry = first.catalog.properties[0];
  entry.sources.imob = { id: 123, status: 'active' };
  entry.match_status = 'verified_manual';
  const edited = await readProperties(mock([{ ...row, internalName: 'Novo', status: 'inactive' },
    { ...row, _id: 'two', id: 'DEF', status: 'draft' }]), first.catalog);
  const result = mergeProperties(first.catalog, edited);
  assert.equal(result.changed.length, 2);
  assert.equal(result.catalog.properties[0].property_key, entry.property_key);
  assert.equal(result.catalog.properties[0].sources.stays.status, 'inactive');
  assert.equal(result.catalog.properties[0].sources.imob.id, 123);
  assert.equal(result.catalog.properties[0].match_status, 'verified_manual');
  assert.equal(result.catalog.properties[1].sources.imob, null);
  await assert.rejects(readProperties(mock([row]), result.catalog), /incomplete/);
  assert.equal(entry.sources.stays.status, 'active');
});

test('flags wrong page, missing search filter, hidden and absent listings, rejects fallback', () => {
  const live = { success: true, source: 'stays-live', count: 1,
    data: [{ staysListingId: 'ABC', publicPagePath: '/apartamento/ABC/flat' }] };
  const filters = { properties: [] };
  assert.deepEqual(compareListings([row], live, filters).issues, []);
  assert.throws(() => compareListings([row], { ...live, source: 'local-catalog' }, filters));
  assert.deepEqual(compareListings([{ ...row, status: 'hidden' }], live, filters).issues, [['not_active', 'ABC']]);
  assert.deepEqual(compareListings([{ ...row, id: 'DEF' }], live, filters).issues,
    [['missing_site', 'DEF'], ['not_active', 'ABC']]);
  live.data[0].publicPagePath = '/apartamento/ABC2/flat';
  assert.deepEqual(compareListings([{ ...row, _idproperty: 'X' }], live, filters).issues,
    [['missing_search_filter', 'ABC'], ['wrong_link', 'ABC']]);
});

test('only the background client retries a transient read once', async () => {
  const { CatalogClient } = require('../src/catalog-sync');
  let attempts = 0;
  const client = new CatalogClient({ clientId: 'qa', clientSecret: 'qa', fetchImpl: async () => {
    attempts++;
    throw Object.assign(new Error('timeout'), { name: 'AbortError' });
  } });
  assert.equal(client.timeoutMs, 30000);
  await assert.rejects(client.request('/content/listings'), { code: 'STAYS_TIMEOUT' });
  assert.equal(attempts, 2);
  await assert.rejects(client.request('/other', { method: 'POST' }));
  assert.equal(attempts, 3);
  client.fetchImpl = async () => { attempts++; return { ok: false, status: 401 }; };
  await assert.rejects(client.request('/content/listings'));
  assert.equal(attempts, 4);
});
