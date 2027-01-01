const { test } = require('node:test');
const assert = require('node:assert/strict');
const { listingDetails } = require('../src/listing-details');
const tool = require('../config/sofia-detalhes.json');

async function invoke(id, read) {
  const res = { statusCode: 200, set(k,v) {assert.equal(k,'Cache-Control');assert.equal(v,'no-store');},
    status(n) { this.statusCode=n;return this; }, json(data) {this.data=data;} };
  await listingDetails({ getListing: read })({ query: { listingId:id } },res);
  return res;
}

test('somente código público, sem chamadas para entradas inválidas', async () => {
  let calls=0;
  for(const id of [undefined,'706','12345','../x','LG16J/',['LG16J','OB02J']]) {
    assert.equal((await invoke(id,()=>calls++)).statusCode,400);
  }
  assert.equal(calls,0);
});

test('5682 preserva exclusão após o resumo, aluguel e alterações na origem', async () => {
  const unit={id:'LG16J',status:'active',_mssummary:{pt_BR:'Cozinha'},
    _msdesc:{pt_BR:'Varanda '.repeat(140)+'<br>Não inclusos:<br>✗ Roupa de cama e banho'},
    _msnotes:{pt_BR:'Aluguel sob consulta'},_mshouserules:{pt_BR:'Regra da unidade'},
    privateNote:'interno',address:{number:'interno'}};
  const get=()=>invoke('LG16J',id=>id===unit.id && unit);
  const {data}=await get();
  assert.match(data.textos.descricao,/Não inclusos:\n✗ Roupa de cama e banho/);
  assert.equal(data.textos.observacoes,'Aluguel sob consulta');
  assert.equal(data.textos.regras,'Regra da unidade');
  assert.ok(!JSON.stringify(data).includes('interno'));
  unit._msdesc.pt_BR='Enxoval incluído';
  assert.equal((await get()).data.textos.descricao,'Enxoval incluído');
});

test('recusa divergência e inatividade, distingue omissão e indisponibilidade', async () => {
  const get=read=>invoke('LG16J',read);
  for(const unit of [{id:'OB02J',status:'active'},{id:'LG16J',status:'inactive'},null]) {
    assert.equal((await get(()=>unit)).statusCode,404);
  }
  assert.equal((await get(()=>({id:'LG16J',status:'active'}))).data.tem_conteudo,false);
  const failure=await get(()=>{throw new Error('interno');});
  assert.equal(failure.statusCode,503);
  assert.ok(!JSON.stringify(failure.data).includes('interno'));
  assert.equal(tool.method,'GET');
  assert.equal(tool.query_params.listingId.required,true);
});

test('preserva textos divergentes sem escolher uma política e remove cópias idênticas', async () => {
  const {data} = await invoke('OB02J', id => ({
    id, status: 'active', _mstitle: {pt_BR:'Outra unidade'},
    _msdesc: {pt_BR:'Roupa de cama incluída'},
    _msnotes: {pt_BR:'Roupa de cama não incluída'},
    _mssummary: {pt_BR:'<p>Roupa de cama incluída</p>'}
  }));
  assert.deepEqual(data.textos, {
    descricao:'Roupa de cama incluída', observacoes:'Roupa de cama não incluída'
  });
  assert.equal(data.nome,'Outra unidade');
});

test('a ferramenta de leitura cobre os agentes que respondem ao cliente', () => {
  assert.deepEqual(Object.keys(tool.query_params), ['listingId']);
  assert.ok(tool.instruction_append.includes(tool.name));
  assert.deepEqual(tool.agents.slice().sort(), [
    'sofia_orquestradora_crcn', 'subagent_fechamento_crcn', 'subagent_posvenda_booking_crcn',
    'subagent_posvenda_crcn', 'subagent_reservas_crcn'
  ]);
});

test('complementos de concisão são exclusivos de Reservas e Booking', () => {
  assert.deepEqual(Object.keys(tool.agent_append).sort(), [
    'subagent_posvenda_booking_crcn', 'subagent_reservas_crcn'
  ]);
  for (const [agent, instruction] of Object.entries(tool.agent_append)) {
    assert.ok(tool.agents.includes(agent));
    assert.match(instruction, /duas frases/);
    assert.match(instruction, /desconto/);
  }
});

test('detalhes não anunciam percentual promocional nem removem taxas ou negativas', async () => {
  const {data} = await invoke('LG16J', () => ({
    id:'LG16J',status:'active',
    _msdesc:{pt_BR:'Não incluído: enxoval<br>Aluguel com até 50% de desconto! Consulte o preço.'},
    _msnotes:{pt_BR:'Aluguel com até 15,5% de desconto. Taxa de 10%. Sem desconto no feriado. Não conte com até 20% de desconto.'}
  }));
  assert.equal(data.textos.descricao,'Não incluído: enxoval\nAluguel! Consulte o preço.');
  assert.equal(data.textos.observacoes,'Aluguel. Taxa de 10%. Sem desconto no feriado. Não conte com até 20% de desconto.');
});
