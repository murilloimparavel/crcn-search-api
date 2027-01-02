const { todayInSaoPaulo } = require('./date-calculator');

const SITE = 'https://centraldereservascaldas.com';

function cents(value) {
  if (!['string', 'number'].includes(typeof value) || !/^\d+(?:\.\d{1,2})?$/.test(String(value))) return null;
  const n = Math.round(Number(value) * 100);
  return Number.isSafeInteger(n) ? n : null;
}

function isBookingCheckoutChannel(name) {
  return typeof name === 'string' && name.trim().toLowerCase() === 'api booking.com';
}

function validStayDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Only a prefilter. A receivable is not authorization to collect it.
function candidate(r, payments) {
  if (!isBookingCheckoutChannel(r?.partner?.name) || !['reserved', 'booked'].includes(r.type)
    || typeof r.id !== 'string' || !/^[A-Z0-9]{5}$/.test(r.id)
    || typeof r._idlisting !== 'string' || !r._idlisting.trim()
    || !validStayDate(r.checkInDate) || !validStayDate(r.checkOutDate)
    || r.checkInDate < todayInSaoPaulo() || r.checkOutDate <= r.checkInDate
    || r.price?.currency !== 'BRL' || !Array.isArray(payments)) return null;
  const total = cents(r.price._f_total);
  const paid = cents(r.stats?._f_totalPaid);
  if (!total || paid === null || paid >= total) return null;

  let completed = 0;
  let pending = null;
  for (const p of payments) {
    if (!['completed', 'pending'].includes(p?.status)) return null;
    if (p.type === 'debit') continue;
    const value = cents(p._f_val);
    if (p.type !== 'credit' || !value) return null;
    if (p.status === 'completed') completed += value;
    else if (pending !== null) return null;
    else pending = value;
  }
  if (completed > paid || (pending !== null && pending !== total - paid)) return null;
  if (r.type === 'booked' && !paid && !pending) return null;
  return { total, paid, balance: total - paid, status: pending ? 'pending_candidate' : 'unrecorded_candidate' };
}

async function readCheckoutSummary(reservation, payments) {
  if (!candidate(reservation, payments)) return undefined;
  try {
    const response = await fetch(SITE + '/api/existing-reservations/' + reservation.id + '/checkout-summary', {
      method: 'GET', redirect: 'error', cache: 'no-store', headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4000)
    });
    if (response.status !== 200) return null;
    const body = await response.json();
    return body?.success === true && body.reservation && typeof body.reservation === 'object'
      && !Array.isArray(body.reservation) ? body.reservation : null;
  } catch {
    // Preserve the reservation lookup even if checkout is unavailable.
    return null;
  }
}

function normalizeCheckout(r, payments, apartment, summary) {
  const blocked = { elegivel: false, url: null, motivo: 'Não envie link. Saldo não autorizado ou indisponível.' };
  const c = candidate(r, payments);
  const full = summary?.paymentPlans?.full;
  if (!apartment || !c || summary?.paymentEnabled !== true || summary.state != null
    || summary.code !== r.id || summary.status !== r.type || summary.listingId !== r._idlisting
    || (r.partnerCode && summary.partnerCode !== r.partnerCode)
    || summary.checkIn !== r.checkInDate || summary.checkOut !== r.checkOutDate
    || summary.totalCents !== c.total || summary.balanceStatus !== c.status
    || summary.outstandingBalanceCents !== c.balance || summary.candidateBalanceCents !== c.balance
    || full?.amountCents !== c.balance || !Array.isArray(full.methods) || !Array.isArray(summary.paymentMethods)) {
    return blocked;
  }
  const methods = ['pix', 'card'].filter(m => full.methods.includes(m) && summary.paymentMethods.includes(m));
  if (!methods.length) return blocked;
  return {
    elegivel: true, url: SITE + '/checkout/' + r.id,
    saldo_centavos: c.balance, valor_saldo: c.balance / 100, moeda: 'BRL', metodos: methods,
    motivo: 'Checkout autorizado para o saldo. Confirme a hospedagem com o cliente antes de enviar.'
  };
}

module.exports = { readCheckoutSummary, normalizeCheckout, isBookingCheckoutChannel, validStayDate };
