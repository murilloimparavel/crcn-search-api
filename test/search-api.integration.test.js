const assert = require('node:assert/strict');
const net = require('node:net');

// The quoted stay fixtures are relative to October 2026. Pin only the
// application's date-service clock, not timers/network timeouts, so this suite
// exercises availability instead of expiring when the real calendar advances.
const dateCalculator = require('../src/date-calculator');
const fixtureClock = dateCalculator.getNowBRT(new Date('2026-10-01T12:00:00Z'));
dateCalculator.getNowBRT = () => fixtureClock;
dateCalculator.todayInSaoPaulo = () => fixtureClock.iso;

const nativeFetch = global.fetch;
const upstreamCalls = [];

function staysListing(id, propertyId, price) {
  return {
    id,
    _idproperty: propertyId,
    bookingPrice: { _mctotal: { BRL: price }, mainCurrency: 'BRL' },
    _i_maxGuests: 4,
    _i_rooms: 1,
    _i_beds: 2
  };
}

const imobRecords = [
  { id: 1086, condominio: 91, nomeCond: 'Golden Dolphin Supreme', unidade: 'B0802', titulo: 'Apartamento B0802', maxOcupantes: 5, linkParceiro: 'https://reservascrcn.com.br/parceiro/1/1086?01-11-2026,03-11-2026?s1,,' },
  { id: 1002, condominio: 44, nomeCond: 'Everest Flat Service', unidade: '00604', titulo: 'Apartamento 00604', maxOcupantes: 4, valorTotal: 442, linkParceiro: 'https://reservascrcn.com.br/parceiro/1/1002?01-11-2026,03-11-2026?s1,,' },
  { id: 1184, condominio: 89, nomeCond: 'Golden Dolphin G Hotel', unidade: 'B0901', titulo: 'Apartamento B0901', maxOcupantes: 11, linkParceiro: 'https://reservascrcn.com.br/parceiro/1/1184?01-11-2026,03-11-2026?s1,,' }
];
const piazzaImobRecord = {
  id: 2084,
  condominio: 84,
  nomeCond: 'Piazza diRoma',
  unidade: 'A0601',
  titulo: 'Apartamento Piazza A0601',
  maxOcupantes: 6,
  valorTotal: 900,
  linkParceiro: 'https://reservascrcn.com.br/parceiro/1/2084?24-12-2026,27-12-2026?s1,,'
};

let summaryRequests = 0;
let checkoutScenario;
global.fetch = async (input, options = {}) => {
  const url = new URL(input);
  upstreamCalls.push({ url, options });
  if (url.hostname === 'centraldereservascaldas.com') {
    summaryRequests++;
    assert.equal(url.href, 'https://centraldereservascaldas.com/api/existing-reservations/QA19J/checkout-summary');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(options.headers, { Accept: 'application/json' });
    assert.equal(options.body, undefined);
    if (checkoutScenario === 'offline') throw new Error('temporary outage');
    if (checkoutScenario === 'unavailable') return Response.json({ success: false }, { status: 503 });
    const partial = checkoutScenario === 'partial';
    const balance = partial ? 57194 : 77194;
    return Response.json({ success: true, reservation: {
      code: 'QA19J', partnerCode: partial ? 'QA-BALANCE' : 'QA-BEFORE', listingId: 'QA-LISTING',
      status: partial ? 'booked' : 'reserved',
      checkIn: '2099-01-02', checkOut: '2099-01-04', totalCents: 77194,
      balanceStatus: 'unrecorded_candidate', candidateBalanceCents: balance, outstandingBalanceCents: balance,
      paymentEnabled: true, paymentMethods: ['pix', 'card'],
      paymentPlans: { full: { methods: ['pix', 'card'], amountCents: balance } },
      url: 'https://invalid.example/', propertyDetails: { description: 'do not copy' }
    } });
  }
  if (url.hostname === 'stays.test' && url.pathname.endsWith('/booking/searchfilter')) {
    return Response.json({
      amenities: [{ _id: 'pool-open', _mstitle: { pt_BR: 'Piscina ao ar livre (Compartilhada)' } }], inventory: [], properties: [
        { _id: 'STAY-P1', _mstitle: { pt_BR: 'Hotel Stays' } },
        { _id: '6a3499da086cdffd520549e8', id: 'LH23J', _mstitle: { pt_BR: 'CRCN - Piazza diRoma' } }
      ], cities: [], regions: [], rooms: [], guests: []
    });
  }
  if (url.hostname === 'stays.test' && url.pathname.endsWith('/booking/search-listings')) {
    const body = JSON.parse(options.body || '{}');
    if ((body.properties || []).includes('6a3499da086cdffd520549e8')) return Response.json([]);
    if (body.from === '2027-01-08') return Response.json([staysListing('TEST8', 'TEST8', 655)]);
    if (body.from === '2027-01-01') return Response.json([]);
    if (body.from === '2027-01-09') {
      await new Promise(resolve => setTimeout(resolve, 100));
      return Response.json([]);
    }
    const count = body.guests === 5 ? 3 : 1;
    return Response.json(Array.from({ length: count }, (_, i) => staysListing(`STAY-${body.guests}-${i}`, `P-${i}`, 500 + i * 100)));
  }
  if (url.hostname === 'stays.test' && url.pathname.endsWith('/booking/reservations-export')) {
    assert.equal(options.method, 'POST');
    const { from, to, dateType } = JSON.parse(options.body);
    assert.equal(from, to);
    assert.equal(dateType, 'arrival');
    const row = { checkInDate: from, checkOutDate: '2027-01-15', type: 'booked', partnerName: 'Outro canal',
      partnerCode: 'PRIVATE-CODE', client: { name: 'José Exemplo', phoneNumber: '5511999990000' } };
    if (from === '2027-01-12') return Response.json([row, row]);
    if (from === '2027-01-13') return Response.json({ error: true });
    return Response.json([row, { ...row, type: 'canceled' }, { ...row, checkInDate: '2026-12-12' }]);
  }
  if (url.hostname === 'stays.test' && url.pathname.includes('/booking/reservations/')) {
    const reservationId = decodeURIComponent(url.pathname.split('/').pop());
    const segments = url.pathname.split('/');
    const qaCode = decodeURIComponent(segments[segments.indexOf('reservations') + 1]).replace(/-internal$/, '');
    if (['QA-BEFORE', 'QA-BALANCE', 'QA-AFTER'].includes(qaCode)) {
      const paid = qaCode === 'QA-AFTER' ? 771.94 : qaCode === 'QA-BALANCE' ? 200 : 0;
      const debit = { type: 'debit', status: 'pending', _f_val: 115.79 };
      if (url.pathname.endsWith('/payments')) return Response.json(paid
        ? [debit, { type: 'credit', status: paid === 200 ? 'completed' : 'pending', _f_val: paid }] : [debit]);
      return Response.json({
        _id: qaCode + '-internal', id: 'QA19J', partnerCode: qaCode, _idlisting: 'QA-LISTING',
        type: paid ? 'booked' : 'reserved', partner: { name: 'API booking.com' },
        checkInDate: '2099-01-02', checkOutDate: '2099-01-04', guests: 2,
        price: { currency: 'BRL', _f_total: 771.94 }, stats: { _f_totalPaid: paid }
      });
    }
    if (qaCode === 'QA-UNAVAILABLE') return Response.json({ message: 'Unavailable' }, { status: 503 });
    const qaStatus = { 'QA-REGISTERED': 'pending', 'QA-PAID': 'completed', 'QA-PUBLIC': 'completed', 'QA-MISMATCH': 'completed', 'QA-PENDING': 'pending', 'QA-PARTIAL': 'completed', 'QA-CANCELED': 'completed' };
    if (Object.hasOwn(qaStatus, qaCode)) {
      if (url.pathname.endsWith('/payments')) return Response.json([
        { type: 'credit', status: qaStatus[qaCode], _f_val: qaCode === 'QA-PARTIAL' ? 150 : 470 }
      ]);
      return Response.json({
        _id: qaCode === 'QA-MISMATCH' ? 'other-internal' : `${qaCode}-internal`,
        id: qaCode === 'QA-MISMATCH' ? 'other-public' : qaCode,
        partnerCode: qaCode === 'QA-PUBLIC' || qaCode === 'QA-MISMATCH' ? 'other-partner' : qaCode,
        _idlisting: 'QA-LISTING',
        type: qaCode === 'QA-CANCELED' ? 'canceled' : 'booked',
        ...(qaCode === 'QA-REGISTERED' ? { stats: { _f_totalPaid: 470 } } : {}),
        partner: { name: qaCode === 'QA-REGISTERED' ? 'API booking.com' : 'Reserva direta QA' }, checkInDate: '2026-11-06', checkOutDate: '2026-11-08',
        guests: 3, guestsDetails: { adults: 3 }, price: { currency: 'BRL', _f_total: 470 }
      });
    }
    if (url.pathname.endsWith('/payments')) return Response.json([]);
    if (reservationId === '5237057474') {
      return Response.json({
        _id: 'internal-reservation-1',
        id: 'QC02J',
        partnerCode: '5237057474',
        _idlisting: 'RESERVATION-LISTING',
        type: 'canceled',
        partner: { name: 'API booking.com' },
        checkInDate: '2026-10-21',
        checkOutDate: '2026-10-24',
        guests: 6,
        guestsDetails: { adults: 5, children: 1 },
        price: { currency: 'BRL', _f_total: 1200 },
        stats: { _f_totalPaid: 0 }
      });
    }
    return Response.json({ message: 'Not found' }, { status: 404 });
  }
  if (url.hostname === 'stays.test' && url.pathname.includes('/content/listings/')) {
    const id = decodeURIComponent(url.pathname.split('/').pop());
    if (id === 'LG16J') return Response.json({
      id, status: 'active', _mssummary: { pt_BR: 'Cozinha equipada' },
      _msdesc: { pt_BR: 'Não incluído<br>Enxoval' }
    });
    if (id === 'QA-LISTING') return Response.json({
      id: 'LG03J', _mstitle: { pt_BR: 'Aquarius Flat Apto D 704' },
      _msdesc: { pt_BR: 'Apartamento de teste controlado, com cozinha e varanda.' },
      _idproperty: 'QA-PROPERTY', _i_maxGuests: 5
    });
    const index = Number(id.slice(-1)) || 0;
    return Response.json({
      id,
      _mstitle: { pt_BR: `Apartamento Stays ${id}` },
      _idproperty: `P-${index}`,
      _i_maxGuests: 4,
      _i_rooms: 1,
      _i_beds: 2,
      _f_bathrooms: 1,
      address: { city: 'Caldas Novas' }
    });
  }
  if (url.hostname === 'stays.test' && url.pathname.includes('/content/properties/')) {
    if (url.pathname.endsWith('/QA-PROPERTY')) return Response.json({ _mstitle: { pt_BR: 'CRCN - Aquarius Flat' } });
    return Response.json({ _mstitle: { pt_BR: 'Condomínio Teste' } });
  }
  if (url.hostname === 'imob.test' && url.pathname.endsWith('/listOrcamento')) {
    const body = JSON.parse(options.body || '{}');
    if (['2027-01-01', '2027-01-02'].includes(body.entrada)) {
      return Response.json({ erro: 'Data não permite entrada!!' });
    }
    if (body.entrada === '2026-11-01' && body.saida === '2026-11-02' && String(body.condominio) !== '84') {
      return Response.json({ erro: 'Min de 2 Noites' });
    }
    if (String(body.condominio) === '84') {
      return Response.json(process.env.TEST_PIAZZA_IMOB_EMPTY === '1' ? [] : [piazzaImobRecord]);
    }
    if (body.condominio) return Response.json(imobRecords.filter((item) => String(item.condominio) === String(body.condominio)));
    return Response.json({ opcoes: imobRecords });
  }
  if (url.hostname === 'reservascrcn.test' && url.pathname === '/') {
    return new Response('<script>var quote = {"formReserva-totalDinheiro": "1130"};</script>');
  }
  throw new Error(`Unexpected upstream request: ${url.hostname}${url.pathname}`);
};

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function waitForHealth(url) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await nativeFetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Local Search API did not start.');
}

async function main() {
  const port = await freePort();
  process.env.PORT = String(port);
  process.env.NODE_ENV = 'test';
  process.env.STAYS_BASE_URL = 'https://stays.test/external/v1';
  process.env.STAYS_CLIENT_ID = 'test-client-id';
  process.env.STAYS_CLIENT_SECRET = 'test-client-secret';
  process.env.RESERVATION_LOOKUP_TOKEN = 'test-reservation-token';
  process.env.VOICE_AGENT_TOKEN = 'test-voice-agent-token';
  process.env.IMOB_BASE_URL = 'https://imob.test/crcn';
  process.env.IMOB_PUBLIC_BASE_URL = 'https://reservascrcn.test';
  process.env.IMOB_AUTHORIZATION = 'Basic test-token';
  // Match the simulated Stays inventory independently of today's live availability.
  const fixture = require('../data/property-catalog.json');
  fixture.properties.find(row => row.property_key === 'crcn:piazza-diroma').sources.stays.status = 'active';
  const deadline = require('../src/search-deadline');
  const makeDeadline = deadline.searchDeadline;
  let budget;
  deadline.searchDeadline = () => makeDeadline(budget);
  require('../src/index');

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForHealth(`${baseUrl}/health`);
  const details = require('../config/sofia-detalhes.json');
  const unit = await nativeFetch(baseUrl + details.endpoint + '?listingId=LG16J');
  assert.equal(unit.status, 200);
  assert.equal((await unit.json()).textos.descricao, 'Não incluído\nEnxoval');
  const search = async (from, to) => (await nativeFetch(
    `${baseUrl}/api/v1/search?from=${from}&to=${to}&persons=4`
  )).json();
  const blocked = await search('2027-01-01', '2027-01-03');
  assert.equal(blocked.provedores_consultados.imob.code, 'IMOB_CHECKIN_RESTRICTED');
  assert.equal(blocked.opcoes.length, 0);
  assert.equal(upstreamCalls.filter(call => call.url.hostname === 'imob.test' && JSON.parse(call.options.body).entrada === '2027-01-01').length, 1);
  assert.match(blocked.instrucao_para_o_agente.o_que_fazer, /Não transfira/);
  assert.deepEqual(blocked.alternativas_cotadas.map(a => a.periodo.check_in), ['2027-01-02', '2027-01-08']);
  for (const { periodo, opcoes } of blocked.alternativas_cotadas) {
    assert.ok(opcoes.length);
    for (const o of opcoes) {
      assert.ok(o.valor_total > 0);
      assert.equal(new URL(o.link_reserva).search, `?from=${periodo.check_in}&to=${periodo.check_out}&persons=4`);
    }
  }
  assert.equal(upstreamCalls.filter(c => c.url.pathname.endsWith('/booking/search-listings')).length, 3);
  const { nearbyQuotes } = require('../src/nearby-quotes');
  const partial = await nearbyQuotes(blocked.periodo, async (from, to, days) => {
    if (days === 7) throw Object.assign(new Error('timeout'), { code: 'SEARCH_DEADLINE' });
    const offer = blocked.alternativas_cotadas[0].opcoes[0];
    return { data: { opcoes: [
      { ...offer, valor_total: null },
      { ...offer, link_reserva: offer.link_reserva.replace('persons=4', 'persons=1') },
      { ...offer, link_reserva: 'https://reservascrcn.com.br/parceiro/1/11?01-01-2027,03-01-2027?s4,,' },
      { ...offer, link_reserva: 'https://reservascrcn.com.br/parceiro/1/11?02-01-2027,04-01-2027?s4,,' }
    ] } };
  }, (iso, days) => new Date(Date.parse(iso) + days * 86400000).toISOString().slice(0, 10));
  assert.equal(partial.alternativas_cotadas[0].opcoes.length, 1);
  assert.match(partial.alternativas_cotadas[0].opcoes[0].link_reserva, /02-01-2027,04-01-2027/);
  assert.equal(partial.alternativas_cotadas[1].status, 'inconclusivo');
  const empty = await nearbyQuotes(blocked.periodo, async () => ({ data: { opcoes: [] } }), iso => iso);
  assert.match(empty.instrucao_para_o_agente.o_que_fazer, /Não foi possível confirmar/);
  const mixed = await search('2027-01-02', '2027-01-04');
  assert.equal(mixed.provedores_consultados.imob.status, 'checkin_restricted');
  assert.equal(mixed.opcoes.length, 1);
  assert.equal(mixed.alternativas_cotadas, undefined);
  assert.equal(mixed.instrucao_para_o_agente, undefined);
  budget = 20;
  const slow = await search('2027-01-09', '2027-01-11');
  budget = undefined;
  assert.equal(slow.codigo, 'SEARCH_DEADLINE');
  assert.match(slow.instrucao_para_o_agente.o_que_fazer, /Não transfira/);
  for (const term of ['pet', 'Pets', 'Pet friendly', 'pet_friendly']) {
    upstreamCalls.length = 0;
    const response = await nativeFetch(`${baseUrl}/api/v1/search`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: '2026-12-24', to: '2026-12-26', persons: 5, amenities: term })
    });
    const result = await response.json();
    assert.equal(response.status, 400);
    assert.equal(result.verificacao_pet, 'nao_confirmada');
    assert.equal(result.valor_recebido, term);
    assert.match(result.instrucao_para_o_agente.o_que_fazer, /Não apresente opções como pet friendly/);
    assert.equal(upstreamCalls.some((c) => c.url.pathname.endsWith('/booking/search-listings')), false);
  }


  const unauthenticatedLookup = await nativeFetch(`${baseUrl}/api/v1/reservations/5237057474`);
  assert.equal(unauthenticatedLookup.status, 401);
  const invalidTokenLookup = await nativeFetch(`${baseUrl}/api/v1/reservations/5237057474`, {
    headers: { 'x-reservation-lookup-token': 'invalid-token' }
  });
  assert.equal(invalidTokenLookup.status, 401);
  upstreamCalls.length = 0;
  const reservationLookup = await nativeFetch(`${baseUrl}/api/v1/reservations/5237057474`, {
    headers: { 'x-reservation-lookup-token': 'test-reservation-token' }
  });
  const reservationPayload = await reservationLookup.json();
  assert.equal(reservationLookup.status, 200);
  assert.equal(reservationPayload.sucesso, true);
  assert.equal(reservationPayload.encontrada, true);
  assert.equal(reservationPayload.reserva.canal, 'API booking.com');
  assert.equal(reservationPayload.reserva.status.codigo, 'canceled');
  assert.equal(reservationPayload.reserva.hospedes.total, 6);
  assert.equal(upstreamCalls.some((call) => call.url.pathname.endsWith('/booking/reservations/5237057474')), true);
  assert.equal(upstreamCalls.some((call) => call.url.pathname.includes('/booking/reservations-export')), false);
  const holder = async (extra = {}, token = 'test-reservation-token') => {
    const result = await nativeFetch(`${baseUrl}/api/v1/reservations/by-holder`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-reservation-lookup-token': token },
      body: JSON.stringify({ nome_completo: ' JOSE  exemplo ', entrada: '2027-01-11', ...extra })
    });
    assert.equal(result.headers.get('cache-control'), 'no-store');
    const body = await result.json();
    assert.doesNotMatch(JSON.stringify(body), /PRIVATE-CODE|Exemplo|99999|Outro canal/i);
    return { status: result.status, ...body };
  };
  assert.equal((await holder({}, 'bad')).status, 401);
  assert.equal((await holder()).codigo, 'SOLICITAR_SAIDA');
  assert.equal((await holder({ telefone_crm: '11999990000' })).contato_confere, true);
  assert.equal((await holder({ saida: '2027-01-15' })).encontrada, true);
  assert.equal((await holder({ saida: '2027-01-14' })).encontrada, false);
  assert.equal((await holder({ entrada: '2027-01-12', saida: '2027-01-15' })).encontrada, false);
  assert.equal((await holder({ nome_completo: 'Jose' })).codigo, 'DADOS_INCOMPLETOS');
  assert.equal((await holder({ entrada: '2027-02-30' })).codigo, 'DADOS_INCOMPLETOS');
  assert.equal((await holder({ entrada: '2027-01-13' })).status, 503);
  assert.equal((await holder({ nome_completo: 'Jose Diferente', saida: '2027-01-15' })).encontrada, false);

  const missingLookup = await nativeFetch(`${baseUrl}/api/v1/reservations/DOES-NOT-EXIST`, {
    headers: { 'x-reservation-lookup-token': 'test-reservation-token' }
  });
  const missingPayload = await missingLookup.json();
  assert.equal(missingLookup.status, 200);
  assert.equal(missingPayload.sucesso, true);
  assert.equal(missingPayload.encontrada, false);
  assert.equal(missingPayload.codigo, 'RESERVATION_NOT_FOUND');
  assert.ok(missingPayload.request_id);

  // Synthetic replay with future dates. Never request a real payment URL.
  for (const [scenario, code, expected] of [
    ['initial', 'QA-BEFORE', 77194], ['paid', 'QA-AFTER', 0], ['partial', 'QA-BALANCE', 57194],
    ['offline', 'QA-BEFORE', 0], ['unavailable', 'QA-BEFORE', 0]
  ]) {
    checkoutScenario = scenario;
    const allowed = expected > 0;
    const response = await nativeFetch(baseUrl + '/api/v1/reservations/' + code, {
      headers: { 'x-reservation-lookup-token': 'test-reservation-token' }
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const { reserva, avisos } = await response.json();
    if (code === 'QA-BEFORE' && !allowed) assert.ok(avisos.some(note => note.includes('validar o saldo')));
    assert.equal(reserva.checkout.elegivel, allowed);
    assert.equal(reserva.voucher, null);
    assert.doesNotMatch(JSON.stringify(reserva), /invalid.example|do not copy/);
    if (allowed) {
      assert.equal(reserva.pagamento.status, scenario === 'partial' ? 'parcial' : 'sem_pagamento');
      assert.equal(reserva.checkout.url, 'https://centraldereservascaldas.com/checkout/QA19J');
      assert.equal(reserva.checkout.saldo_centavos, expected);
      assert.deepEqual(reserva.checkout.metodos, ['pix', 'card']);
      assert.match(reserva.orientacao_para_ia, /checkout.url/);
    } else {
      assert.equal(reserva.checkout.url, null);
      if (code === 'QA-AFTER') {
        assert.equal(reserva.pagamento.regra_aplicada, 'integral_registrado_a_confirmar');
        assert.equal(summaryRequests, 1);
      }
    }
  }
  assert.equal(summaryRequests, 4);

  for (const [code, payment, eligible] of [
    ['QA-PAID', 'pago', true], ['QA-PUBLIC', 'pago', true], ['QA-PENDING', 'pendente', false],
    ['QA-REGISTERED', 'pendente', false], ['QA-PARTIAL', 'parcial', false], ['QA-CANCELED', 'pago', false]
  ]) {
    const lookup = await nativeFetch(`${baseUrl}/api/v1/reservations/${code}`, {
      headers: { 'x-reservation-lookup-token': 'test-reservation-token' }
    });
    const body = await lookup.json();
    assert.equal(lookup.status, 200);
    assert.equal(body.encontrada, true);
    assert.equal(body.reserva.pagamento.status, payment);
    assert.equal(body.reserva.status.pode_seguir_para_voucher, eligible);
    if (code === 'QA-REGISTERED') {
      assert.equal(body.reserva.checkout.url, null);
      assert.equal(body.reserva.voucher, null);
      assert.match(body.reserva.pagamento.nome_status, /integral registrado/i);
      assert.match(body.reserva.orientacao_para_ia, /conferência financeira/i);
    }
    // Only synthetic fixtures may be exported for downstream model tests.
    if (process.env.QA_EXPORT_DIR) {
      const fs = require('node:fs');
      const path = require('node:path');
      fs.mkdirSync(process.env.QA_EXPORT_DIR, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(process.env.QA_EXPORT_DIR, `${code}.json`), JSON.stringify(body), { mode: 0o600 });
    }
  }
  const mismatchLookup = await nativeFetch(`${baseUrl}/api/v1/reservations/QA-MISMATCH`, {
    headers: { 'x-reservation-lookup-token': 'test-reservation-token' }
  });
  assert.equal(mismatchLookup.status, 200);
  assert.equal((await mismatchLookup.json()).encontrada, false);
  const unavailableLookup = await nativeFetch(`${baseUrl}/api/v1/reservations/QA-UNAVAILABLE`, {
    headers: { 'x-reservation-lookup-token': 'test-reservation-token' }
  });
  assert.equal(unavailableLookup.status, 502);
  const unavailablePayload = await unavailableLookup.json();
  assert.equal(unavailablePayload.sucesso, false);
  assert.equal(unavailablePayload.reserva, undefined);

  const response = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-11-01', to: '2026-11-03', persons: 4, max_results: 3 })
  });
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.sucesso, true);
  assert.deepEqual(Object.keys(payload).sort(), [
    'filtros_aplicados', 'mais_opcoes_disponiveis', 'opcoes', 'opcoes_retornadas', 'provedores_consultados',
    'periodo', 'proxima_pagina', 'relogio_oficial', 'sucesso', 'tempo_resposta_ms', 'total_encontrados', 'total_exato'
  ].sort());
  assert.equal(payload.opcoes.length, 3);
  assert.match(payload.opcoes[0].id, /^STAY-/);
  assert.equal(payload.opcoes[1].id, '1002');
  assert.equal(payload.opcoes[1].valor_total, 442);
  assert.equal(payload.opcoes[2].id, '1086');
  assert.equal(payload.opcoes[2].valor_total, 1130);
  assert.deepEqual(Object.keys(payload.opcoes[1]), Object.keys(payload.opcoes[0]));
  assert.equal(upstreamCalls.some((call) => call.url.hostname === 'imob.test'), true);
  assert.equal(upstreamCalls.some((call) => call.url.hostname === 'reservascrcn.test'), true);

  upstreamCalls.length = 0;
  const fullStaysResponse = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-11-01', to: '2026-11-03', persons: 5, max_results: 3 })
  });
  const fullStays = await fullStaysResponse.json();
  assert.equal(fullStays.opcoes.length, 3);
  assert.ok(fullStays.opcoes.every((option) => String(option.id).startsWith('STAY-')));
  assert.equal(upstreamCalls.some((call) => call.url.hostname === 'imob.test'), false);

  // Teste 3: Consulta de condomínio na rota /api/v1/properties (híbrida Stays + Imob)
  const propResponse = await nativeFetch(`${baseUrl}/api/v1/properties?q=Golden`);
  const propPayload = await propResponse.json();
  assert.equal(propResponse.status, 200);
  assert.equal(propPayload.sucesso, true);
  assert.ok(propPayload.propriedades.length >= 1);
  const goldenProperty = propPayload.propriedades.find((property) => property.imob_id === 91);
  assert.ok(goldenProperty);
  assert.equal(goldenProperty.nome, 'GOLDEN DOLPHIN SUPREME');
  assert.equal(goldenProperty.provedor, 'imob');
  assert.ok(goldenProperty.descricao.length > 0);

  // Rotas do agente de voz: exigem token próprio e não consultam sem o total de hóspedes.
  const voiceUnauthorized = await nativeFetch(`${baseUrl}/api/v1/voice/availability`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2030-01-10', to: '2030-01-12', persons: 4 })
  });
  assert.equal(voiceUnauthorized.status, 401);
  upstreamCalls.length = 0;
  const voiceMissingPersons = await nativeFetch(`${baseUrl}/api/v1/voice/availability`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-voice-agent-token' },
    body: JSON.stringify({ from: '2030-01-10', to: '2030-01-12' })
  });
  assert.equal(voiceMissingPersons.status, 400);
  assert.equal(upstreamCalls.length, 0);

  const voiceAvailability = await nativeFetch(`${baseUrl}/api/v1/voice/availability`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-voice-agent-token' },
    body: JSON.stringify({ callId: 'call-test-1', from: '2030-01-10', to: '2030-01-12', persons: 4 })
  });
  const voiceAvailabilityPayload = await voiceAvailability.json();
  const voiceSearchCall = upstreamCalls.find((call) => call.url.hostname === 'stays.test' && call.url.pathname.endsWith('/booking/search-listings'));
  assert.equal(voiceAvailability.status, 200);
  assert.equal(voiceAvailabilityPayload.periodo.hospedes, 4);
  assert.ok(voiceSearchCall);
  assert.equal(JSON.parse(voiceSearchCall.options.body).guests, 4);

  const voiceCondominium = await nativeFetch(`${baseUrl}/api/v1/voice/property-info`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-voice-agent-token' },
    body: JSON.stringify({ kind: 'condominium', query: 'Golden Dolphin' })
  });
  const voiceCondominiumPayload = await voiceCondominium.json();
  assert.equal(voiceCondominium.status, 200);
  assert.ok(voiceCondominiumPayload.properties.some((item) => item.name === 'GOLDEN DOLPHIN SUPREME'));

  const voiceApartment = await nativeFetch(`${baseUrl}/api/v1/voice/property-info`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-voice-agent-token' },
    body: JSON.stringify({ kind: 'apartment', provider: 'stays', listing_id: 'QA-LISTING' })
  });
  const voiceApartmentPayload = await voiceApartment.json();
  assert.equal(voiceApartment.status, 200);
  assert.equal(voiceApartmentPayload.accommodation.listing_id, 'LG03J');
  assert.equal(voiceApartmentPayload.accommodation.capacity, 5);

  // Teste 4: Busca de disponibilidade filtrada por condomínio do Imob (sem quebrar na Stays)
  upstreamCalls.length = 0;
  const imobFilteredResponse = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-11-01', to: '2026-11-03', persons: 4, property: 'crcn:golden-dolphin-supreme', max_results: 3 })
  });
  const imobFilteredPayload = await imobFilteredResponse.json();
  assert.equal(imobFilteredResponse.status, 200);
  assert.equal(imobFilteredPayload.sucesso, true);
  assert.ok(imobFilteredPayload.opcoes.length >= 1);
  assert.equal(imobFilteredPayload.opcoes[0].condominio, 'GOLDEN DOLPHIN SUPREME');

  // Teste 4b: a identidade interna filtra os dois provedores pelos IDs correspondentes.
  upstreamCalls.length = 0;
  const piazzaSearchResponse = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-12-24', to: '2026-12-27', persons: 6, property: 'crcn:piazza-diroma', max_results: 3 })
  });
  const piazzaSearchPayload = await piazzaSearchResponse.json();
  const piazzaImobCall = upstreamCalls.find((call) => call.url.hostname === 'imob.test');
  const piazzaStaysCall = upstreamCalls.find((call) => call.url.hostname === 'stays.test' && call.url.pathname.endsWith('/booking/search-listings'));
  assert.equal(piazzaSearchResponse.status, 200);
  assert.equal(piazzaSearchPayload.sucesso, true);
  assert.equal(piazzaSearchPayload.opcoes[0].condominio, 'PIAZZA DIROMA');
  assert.ok(piazzaImobCall);
  assert.equal(String(JSON.parse(piazzaImobCall.options.body).condominio), '84');
  assert.ok(piazzaStaysCall);
  assert.deepEqual(JSON.parse(piazzaStaysCall.options.body).properties, ['6a3499da086cdffd520549e8']);
  assert.equal(piazzaSearchPayload.provedores_consultados.stays.property_filter, '6a3499da086cdffd520549e8');
  assert.equal(piazzaSearchPayload.provedores_consultados.imob.condominium_filter, '84');
  assert.equal(piazzaSearchPayload.provedores_consultados.imob.status, 'available');

  // A resposta vazia do Imob para a propriedade deve permanecer explícita; não há fallback global.
  process.env.TEST_PIAZZA_IMOB_EMPTY = '1';
  upstreamCalls.length = 0;
  const piazzaNoAvailabilityResponse = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-12-24', to: '2026-12-27', persons: 6, property: 'crcn:piazza-diroma', max_results: 3 })
  });
  delete process.env.TEST_PIAZZA_IMOB_EMPTY;
  const piazzaNoAvailabilityPayload = await piazzaNoAvailabilityResponse.json();
  assert.equal(piazzaNoAvailabilityResponse.status, 200);
  assert.equal(piazzaNoAvailabilityPayload.opcoes.length, 0);
  assert.equal(piazzaNoAvailabilityPayload.provedores_consultados.stays.status, 'no_availability');
  assert.equal(piazzaNoAvailabilityPayload.provedores_consultados.imob.status, 'no_availability');
  assert.match(piazzaNoAvailabilityPayload.instrucao_para_o_agente.o_que_fazer, /provedores requeridos foram consultados/);

  // Comodidades são verificadas na Stays; nunca completar opções pelo Imob sem aplicar o mesmo filtro.
  upstreamCalls.length = 0;
  const amenitySearchResponse = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-12-04', to: '2026-12-06', persons: 2, amenities: 'Piscina ao ar livre (Compartilhada)' })
  });
  const amenitySearch = await amenitySearchResponse.json();
  assert.equal(amenitySearchResponse.status, 200);
  assert.deepEqual(amenitySearch.filtros_aplicados.amenities, ['pool-open']);
  assert.equal(amenitySearch.provedores_consultados.imob.status, 'not_queried');
  assert.equal(amenitySearch.provedores_consultados.imob.code, 'AMENITY_FILTER_UNSUPPORTED');
  assert.deepEqual(amenitySearch.cobertura_filtros.amenities.provedores_com_filtro_aplicado, ['stays']);
  assert.deepEqual(amenitySearch.cobertura_filtros.amenities.provedores_sem_filtro_aplicado, ['imob']);
  assert.equal(upstreamCalls.some((call) => call.url.pathname.endsWith('/listOrcamento')), false);

  // Propriedade exclusiva do Imob não pode aparentar que a comodidade foi conferida.
  upstreamCalls.length = 0;
  const imobOnlyAmenityResponse = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: '2026-12-04', to: '2026-12-06', persons: 2,
      property: 'crcn:lagoa-quente-flat-service', amenities: 'Piscina ao ar livre (Compartilhada)'
    })
  });
  const imobOnlyAmenity = await imobOnlyAmenityResponse.json();
  assert.equal(imobOnlyAmenityResponse.status, 422);
  assert.equal(imobOnlyAmenity.codigo, 'AMENITY_FILTER_UNSUPPORTED_BY_PROVIDER');
  assert.equal(upstreamCalls.some((call) => call.url.pathname.endsWith('/booking/search-listings') || call.url.pathname.endsWith('/listOrcamento')), false);

  // Sem resultado na Stays e sem filtro de comodidade no Imob, pedir outras datas preservando todos os filtros.
  upstreamCalls.length = 0;
  const partialAmenityResponse = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: '2026-12-24', to: '2026-12-27', persons: 2,
      property: 'crcn:piazza-diroma', amenities: 'Piscina ao ar livre (Compartilhada)'
    })
  });
  const partialAmenity = await partialAmenityResponse.json();
  const amenityStaysCall = upstreamCalls.find((call) => call.url.hostname === 'stays.test' && call.url.pathname.endsWith('/booking/search-listings'));
  assert.equal(partialAmenityResponse.status, 200);
  assert.equal(partialAmenity.opcoes.length, 0);
  assert.equal(partialAmenity.provedores_consultados.stays.status, 'no_availability');
  assert.equal(partialAmenity.provedores_consultados.imob.status, 'not_queried');
  assert.equal(partialAmenity.provedores_consultados.imob.code, 'AMENITY_FILTER_UNSUPPORTED');
  assert.match(partialAmenity.instrucao_para_o_agente.o_que_fazer, /NÃO afirme indisponibilidade geral/);
  assert.match(partialAmenity.instrucao_para_o_agente.o_que_fazer, /outras datas/);
  assert.match(partialAmenity.instrucao_para_o_agente.o_que_fazer, /mesmo condomínio, a mesma comodidade e os demais filtros/);
  assert.ok(amenityStaysCall);
  assert.deepEqual(JSON.parse(amenityStaysCall.options.body).properties, ['6a3499da086cdffd520549e8']);
  assert.deepEqual(JSON.parse(amenityStaysCall.options.body).amenities, ['pool-open']);
  assert.equal(upstreamCalls.some((call) => call.url.pathname.endsWith('/listOrcamento')), false);

  // Propriedade desconhecida nunca deve remover silenciosamente o filtro nem pesquisar o inventário geral.
  upstreamCalls.length = 0;
  const unresolvedPropertyResponse = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-12-24', to: '2026-12-27', persons: 6, property: 'crcn:not-in-catalog' })
  });
  const unresolvedPropertyPayload = await unresolvedPropertyResponse.json();
  assert.equal(unresolvedPropertyResponse.status, 422);
  assert.equal(unresolvedPropertyPayload.codigo, 'PROPERTY_NOT_RESOLVED');
  assert.equal(upstreamCalls.some((call) => call.url.pathname.endsWith('/booking/search-listings') || call.url.pathname.endsWith('/listOrcamento')), false);

  const rawNameResponse = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-12-24', to: '2026-12-27', persons: 6, property: 'Piazza diRoma' })
  });
  const rawNamePayload = await rawNameResponse.json();
  assert.equal(rawNameResponse.status, 422);
  assert.equal(rawNamePayload.codigo, 'PROPERTY_KEY_REQUIRED');

  // Teste 5: Paginação sequencial disjunta (page 1 vs page 2)
  const page1Res = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-11-01', to: '2026-11-03', persons: 4, max_results: 1, page: 1 })
  });
  const page1Data = await page1Res.json();
  assert.equal(page1Data.opcoes.length, 1);
  assert.equal(page1Data.mais_opcoes_disponiveis, true);
  assert.equal(page1Data.proxima_pagina, 2);

  const page2Res = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-11-01', to: '2026-11-03', persons: 4, max_results: 1, page: 2 })
  });
  const page2Data = await page2Res.json();
  assert.equal(page2Data.opcoes.length, 1);
  assert.notEqual(page1Data.opcoes[0].id, page2Data.opcoes[0].id);

  // Teste 6: resposta de estadia mínima inclui automaticamente opções para duas noites
  const minimumStayRes = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-11-01', to: '2026-11-02', persons: 2, max_results: 3 })
  });
  const minimumStayData = await minimumStayRes.json();
  assert.equal(minimumStayRes.status, 200);
  assert.equal(minimumStayData.periodo.noites, 1);
  assert.equal(minimumStayData.alternativa_estadia_minima.minimo_noites, 2);
  assert.equal(minimumStayData.alternativa_estadia_minima.periodo.check_in, '2026-11-01');
  assert.equal(minimumStayData.alternativa_estadia_minima.periodo.check_out, '2026-11-03');
  assert.equal(minimumStayData.alternativa_estadia_minima.opcoes.length, 1);
  assert.equal(minimumStayData.instrucao_para_o_agente.o_que_fazer.includes('consultou automaticamente'), true);

  // Teste 7: amplia a capacidade somente quando a faixa preferida não tem opções
  const capacityFallbackRes = await nativeFetch(`${baseUrl}/api/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-11-01', to: '2026-11-03', persons: 8, max_results: 3 })
  });
  const capacityFallbackData = await capacityFallbackRes.json();
  assert.equal(capacityFallbackRes.status, 200);
  assert.ok(capacityFallbackData.avisos.some((warning) => warning.codigo === 'IMOB_CAPACITY_FILTER_WIDENED'));
  assert.ok(capacityFallbackData.opcoes.some((option) => option.capacidade === 11));
  assert.match(capacityFallbackData.instrucao_para_o_agente.o_que_fazer, /capacidade de cada opção/);

  // Teste 8: Consulta de acomodação por ID numérico do Imob
  const listingImobRes = await nativeFetch(`${baseUrl}/api/v1/listings/91`);
  const listingImobData = await listingImobRes.json();
  assert.equal(listingImobRes.status, 200);
  assert.equal(listingImobData.sucesso, true);
  assert.equal(listingImobData.acomodacao.nome, 'GOLDEN DOLPHIN SUPREME');

  console.log('search-api integration: local endpoint preserves response option shape and supplements only when needed');
  console.log('search-api integration: property lookup, imob resolution, pagination and numeric listings verified successfully');
  process.exit(0);
}

main().catch((error) => { console.error(error); process.exit(1); });
