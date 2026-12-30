const assert = require('node:assert/strict');
const { test } = require('node:test');
const { normalizeReservation } = require('../src/reservation-normalizer');

const reservation = {
  id: 'QAB01',
  type: 'reserved',
  partner: { name: 'API booking.com' },
  checkInDate: '2099-01-20',
  checkOutDate: '2099-01-23',
  price: { currency: 'BRL', _f_total: 300 },
  stats: { _f_totalPaid: 0 }
};
const pending = { type: 'credit', status: 'pending', _f_val: 300 };
const listing = { internalName: 'Apartamento 204' };

test('returns the checkout only for a recognized pending Booking pre-reservation', () => {
  const result = normalizeReservation({ reservation, listing, payments: [pending] });
  assert.equal(result.checkout.elegivel, true);
  assert.equal(result.voucher, null);
  assert.match(result.orientacao_para_ia, /Aguarde a confirmação explícita em nova mensagem/);
  assert.equal(result.checkout.url, 'https://centraldereservascaldas.com/checkout/QAB01');
  for (const candidate of [
    { ...reservation, partner: { name: 'Direct Booking' } },
    { ...reservation, partner: { name: 'Booking.com' } },
    { ...reservation, stats: { _f_totalPaid: 100 } },
    { ...reservation, type: 'canceled' },
    { ...reservation, id: 'not-a-stays-code' },
    { ...reservation, price: { currency: 'USD', _f_total: 300 } },
    { ...reservation, checkInDate: '2001-01-01' },
    { ...reservation, checkInDate: null },
    { ...reservation, checkOutDate: '2099-02-30' },
    { ...reservation, checkOutDate: '2099-01-20' },
    { ...reservation, checkOutDate: '2099-01-19' }
  ]) {
    const { checkout } = normalizeReservation({ reservation: candidate, listing, payments: [pending] });
    assert.equal(checkout.elegivel, false);
    assert.equal(checkout.url, null);
  }
  assert.equal(normalizeReservation({ reservation, payments: [pending] }).checkout.url, null);
});

test('withholds checkout when completed credits already cover the total', () => {
  const completed = { type: 'credit', status: 'completed', _f_val: 300 };
  const result = normalizeReservation({ reservation, listing, payments: [completed, pending] });
  assert.equal(result.pagamento.status, 'divergente');
  assert.equal(result.checkout.elegivel, false);
  assert.equal(result.checkout.url, null);
});

test('distinguishes an explicit zero and an empty ledger from missing payment information', () => {
  for (const value of [0, '0.00']) {
    const result = normalizeReservation({ reservation: { ...reservation, stats: { _f_totalPaid: value } }, listing, payments: [] });
    assert.equal(result.pagamento.status, 'sem_pagamento');
    assert.equal(result.checkout.elegivel, true);
    assert.equal(result.status.pode_seguir_para_voucher, false);
  }
  for (const value of [null, undefined, false, [0], ' ', 0.001, 100, 300]) {
    const result = normalizeReservation({ reservation: { ...reservation, stats: { _f_totalPaid: value } }, listing, payments: [] });
    assert.notEqual(result.pagamento.status, 'sem_pagamento');
    assert.equal(result.checkout.url, null);
  }
  assert.equal(normalizeReservation({ reservation, listing, payments: null }).checkout.url, null);
  const direct = { ...reservation, partner: { name: 'Direta' } };
  assert.equal(normalizeReservation({ reservation: direct, listing, payments: [] }).pagamento.status, 'indisponivel');
  const unknown = { ...pending, status: 'processing' };
  assert.equal(normalizeReservation({ reservation, listing, payments: [unknown, pending] }).checkout.url, null);
});

test('distinguishes a partial payment from a fully covered or inconsistent balance', () => {
  const payments = [{ type: 'credit', status: 'completed', _f_val: 100 }];
  for (const paid of [0, 100, 300]) {
    const result = normalizeReservation({ reservation: { ...reservation, stats: { _f_totalPaid: paid } }, listing, payments });
    assert.equal(result.checkout.elegivel, paid === 100);
    assert.equal(result.pagamento.status, paid === 300 ? 'divergente' : 'parcial');
  }
});

test('guest form uses only the verified public Stays id for eligible stays', () => {
  const lookup = (changes = {}, payments = [{ type: 'credit', status: 'completed', _f_val: 300 }]) => normalizeReservation({
    reservation: { ...reservation, type: 'booked', guests: 2, partnerCode: 'OTHER',
      stats: { _f_totalPaid: 300 }, ...changes },
    payments,
    listing: { ...listing, _msdesc: { pt_BR: 'Apartamento de teste' } },
    property: { internalName: 'Condomínio' }
  });
  assert.equal(lookup({ stats: { _f_totalPaid: 0 } }, [pending]).voucher, null);
  for (const name of ['API booking.com', 'Direta']) {
    assert.deepEqual(lookup({ partner: { name } }).voucher, {
      code_stays: 'QAB01', url: 'https://portal.centraldereservascaldas.com/v/QAB01'
    });
  }
  for (const changes of [{ id: undefined }, { id: '../ab' }, { type: 'reserved' },
    { type: 'canceled' }, { checkInDate: '2020-01-01' }, { checkOutDate: '2099-01-19' },
    { guests: null }]) assert.equal(lookup(changes).voucher, null);
});
