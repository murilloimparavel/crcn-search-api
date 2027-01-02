const assert = require('node:assert/strict');
const { normalizePayment, normalizeReservation } = require('../src/reservation-normalizer');
const reservation = (channel, type = 'booked') => ({
  type, partner: { name: channel }, price: { currency: 'BRL', _f_total: 1000 },
  stats: { _f_totalPaid: 1000 }, checkInDate: '2026-11-06', checkOutDate: '2026-11-08', guests: 3
});
const listing = { _mstitle: { pt_BR: 'Apartamento QA' }, _msdesc: { pt_BR: 'Descrição QA' } };
const property = { _mstitle: { pt_BR: 'Condomínio QA' } };
for (const channel of ['API airbnb', 'Decolar', 'EXPEDIA']) {
  const payments = [{ type: 'credit', status: 'pending', _f_val: 0.01 }];
  const result = normalizeReservation({ reservation: reservation(channel), payments, listing, property });
  assert.equal(result.pagamento.status, 'pago');
  assert.equal(result.pagamento.regra_aplicada, 'a_confirmar_por_canal');
  assert.equal(result.pagamento.valor_pago_confirmado, 0); // Never fabricate completed funds.
  assert.equal(result.pagamento.valor_a_confirmar, 0.01);
  assert.equal(result.status.pode_seguir_para_voucher, true);
  for (const type of ['canceled', 'reserved']) {
    assert.equal(normalizeReservation({ reservation: reservation(channel, type), payments, listing, property }).status.pode_seguir_para_voucher, false);
  }
  assert.equal(normalizeReservation({ reservation: reservation(channel), payments, listing: null, property }).status.pode_seguir_para_voucher, false);
  assert.equal(normalizePayment(reservation(channel), null).status, 'indisponivel');
  for (const value of [0, -1, 'invalid', 'Infinity']) {
    assert.notEqual(normalizePayment(reservation(channel), [{ type: 'credit', status: 'pending', _f_val: value }]).status, 'pago');
  }
  assert.notEqual(normalizePayment(reservation(channel), [{ type: 'debit', status: 'pending', _f_val: 1000 }]).status, 'pago');
}
for (const channel of ['Booking Airbnb', 'Reserva direta', 'Outro']) {
  const result = normalizeReservation({ reservation: reservation(channel), payments: [{ type: 'credit', status: 'pending', _f_val: 1000 }], listing, property });
  assert.equal(result.pagamento.status, 'divergente');
  assert.equal(result.pagamento.regra_aplicada, null);
  assert.equal(result.status.pode_seguir_para_voucher, false);
}

const booking = { ...reservation('API booking.com'), id: 'QA01J', checkInDate: '2099-01-01', checkOutDate: '2099-01-03' };
const credit = { type: 'credit', status: 'pending', _f_val: 1000 };
const debit = { type: 'debit', status: 'pending', _f_val: 150 };
const registered = normalizeReservation({ reservation: booking, payments: [debit, credit], listing, property });
assert.equal(registered.pagamento.status, 'pendente');
assert.equal(registered.pagamento.regra_aplicada, 'integral_registrado_a_confirmar');
assert.equal(registered.pagamento.valor_pago_confirmado, 0);
assert.equal(registered.pagamento.valor_a_confirmar, 1000);
assert.equal(registered.pagamento.valor_pago_informado_stays, 1000);
assert.equal(registered.status.pode_seguir_para_voucher, false);
assert.equal(registered.voucher, null);
assert.equal(registered.checkout.url, null);
assert.match(registered.resumo_amigavel, /integral registrado/i);
assert.doesNotMatch(JSON.stringify(registered), /divergente|pix|manual/i);
assert.match(registered.orientacao_para_ia, /não solicite novo pagamento/i);
for (const payments of [
  [credit, credit], [credit, { ...credit, status: 'completed' }],
  [{ ...credit, _f_val: 999.99 }], [{ ...credit, _f_val: 1000.01 }],
  [credit, { ...credit, status: 'unknown' }], [debit], []
]) {
  assert.equal(normalizePayment(booking, payments).status, 'divergente');
}
for (const type of ['reserved', 'canceled']) {
  const result = normalizeReservation({ reservation: { ...booking, type }, payments: [credit], listing, property });
  assert.equal(result.pagamento.status, 'divergente');
  assert.equal(result.checkout.url, null);
}
assert.equal(normalizePayment(booking, [{ ...credit, status: 'completed' }]).status, 'pago');
assert.equal(normalizePayment(booking, null).status, 'indisponivel');
console.log('reservation payment policy: channel approval, Booking exclusion and voucher safety passed');
