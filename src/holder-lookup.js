'use strict';

// Stays export is read-only and includes the holder even for reseller bookings.
// Never return rows, platform identifiers, contact data or payment/voucher links.
function canonical(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/['’.-]/g, ' ').trim().replace(/\s+/g, ' ');
}

function validDate(s) {
  return typeof s === 'string' && /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
}

function phone(s) {
  const digits = String(s || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
  return /^\d{10,11}$/.test(digits) ? digits : '';
}

async function lookupHolder(stays, input) {
  const { nome_completo, entrada, saida, telefone_crm } = input || {};
  const name = canonical(nome_completo);
  if (name.length < 5 || name.length > 150 || !/^\p{L}+(?: \p{L}+)+$/u.test(name) ||
      !validDate(entrada) || (saida && (!validDate(saida) || saida <= entrada))) {
    return { sucesso: false, codigo: 'DADOS_INCOMPLETOS' };
  }
  const rows = await stays.request('/booking/reservations-export', {
    method: 'POST', body: { dateType: 'arrival', from: entrada, to: entrada }
  });
  if (!Array.isArray(rows)) throw new Error('Invalid reservation export');
  const matches = rows.filter(r => r?.checkInDate === entrada && ['booked', 'reserved'].includes(r.type)
    && canonical(r.client?.name || [r.client?.firstName, r.client?.lastName].join(' ')) === name
    && (!saida || r.checkOutDate === saida));
  const contact = phone(telefone_crm);
  const verified = matches.length === 1 && contact && phone(matches[0].client?.phoneNumber) === contact;
  // Zero and multiple matches are indistinguishable. Do not expose an itinerary
  // from a name and an arrival alone. Never treat a date as proof of identity.
  if (!verified && !saida) return { sucesso: true, encontrada: false, codigo: 'SOLICITAR_SAIDA' };
  if (matches.length !== 1) return { sucesso: true, encontrada: false, codigo: 'SEM_CORRESPONDENCIA_UNICA' };
  return { sucesso: true, encontrada: true, codigo: 'TITULAR_LOCALIZADO',
    contato_confere: Boolean(verified), entrada, ...(saida ? { saida } : {}) };
}
module.exports = { lookupHolder };
