function matchesPeriod(link, from, to, guests) {
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:') return false;
    if (url.hostname === 'centraldereservascaldas.com') {
      return url.searchParams.get('from') === from && url.searchParams.get('to') === to &&
        url.searchParams.get('persons') === String(guests);
    }
    const date = iso => iso.split('-').reverse().join('-');
    return ['reservascrcn.com.br', 'www.reservascrcn.com.br'].includes(url.hostname) &&
      url.search.startsWith(`?${date(from)},${date(to)}?s${guests},`);
  } catch {
    return false;
  }
}

async function nearbyQuotes(period, search, shift) {
  const alternatives = await Promise.all([1, 7].map(async days => {
    const from = shift(period.check_in, days);
    const to = shift(period.check_out, days);
    const result = { periodo: { ...period, check_in: from, check_out: to }, opcoes: [] };
    try {
      const { data } = await search(from, to, days);
      result.opcoes = data.opcoes.filter(o => o.valor_total > 0 && Number.isFinite(o.valor_total) &&
        o.moeda === 'BRL' && o.capacidade >= period.hospedes &&
        matchesPeriod(o.link_reserva, from, to, period.hospedes))
        .sort((a, b) => a.valor_total - b.valor_total).slice(0, 2)
        .map(({ nome, condominio, valor_total, moeda, link_reserva, capacidade, id }) =>
          ({ nome, condominio, valor_total, moeda, link_reserva, capacidade, id }));
      result.status = result.opcoes.length ? 'cotado' : 'sem_oferta_confirmada';
    } catch (error) {
      result.status = 'inconclusivo';
      result.codigo = error.code || 'SEARCH_ERROR';
    }
    return result;
  }));
  const found = alternatives.some(a => a.opcoes.length);
  return {
    alternativas_cotadas: alternatives,
    instrucao_para_o_agente: {
      o_que_fazer: 'Não transfira nem repita a busca. As duas datas próximas já foram pesquisadas. ' +
        (found
          ? 'Explique que não encontrou opção para as datas pedidas, mas encontrou para datas próximas. Apresente agora as opções de CADA período cotado com entrada e saída, nome, valor total da estadia em reais e link_reserva completo sem alterações. Não misture datas, preços ou links. Pergunte se algum período serve ou se prefere outra data.'
          : 'Não foi possível confirmar ofertas com preço e link para as datas pedidas nem para as duas alternativas. Pergunte quais outras datas o cliente deseja consultar. Não declare esgotamento.')
    }
  };
}

module.exports = { nearbyQuotes };
