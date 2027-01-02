# Custom tools EvoCRM para a Search API

As ferramentas ativas do EvoCRM acessam a Search API por `https://search-api.caldasindica.com`, publicado via Cloudflare e Traefik. O domínio tem `X-Robots-Tag: noindex, nofollow`; isso reduz a indexação por buscadores, mas não é autenticação. A API continua sem exigir token, conforme a decisão operacional da CRCN. O tráfego entre EvoCRM e Search API não depende de uma rede Docker compartilhada.

## Busca por hotel/propriedade

A tool `buscar_propriedade_crcn` recebe o trecho do nome que o cliente mencionou; a Sofia não precisa conhecer previamente os rótulos do catálogo Stays.

- Método: `GET`
- Endpoint: `https://search-api.caldasindica.com/api/v1/properties`
- Parâmetro tipado: `q` (string, obrigatório)
- Limite: até cinco correspondências, com o `property_key` estável e o nome canônico. A resposta também pode incluir os IDs de origem (`stays_id` e `imob_id`) apenas para diagnóstico; a IA deve usar `property_key` na busca de disponibilidade.
- Descrição da tool deve instruir: escolher a opção por `nome`, confirmar se houver ambiguidade e guardar seu `property_key`; nunca passar `stays_id`, `imob_id` ou ID numérico como propriedade.

Exemplo: para “Quero um hotel no Eldorado”, chamar a tool com `q="Eldorado"`. Se houver várias correspondências, perguntar qual empreendimento a pessoa prefere. Não escolher uma propriedade aleatoriamente.

## Busca de disponibilidade

A tool `buscar_disponibilidade_crcn` aceita estes campos tipados no `body_params`:

```json
{
  "from": {"type": "string", "required": true, "description": "Check-in exato em YYYY-MM-DD."},
  "to": {"type": "string", "required": true, "description": "Check-out exato em YYYY-MM-DD."},
  "persons": {"type": "integer", "required": true, "description": "Total de adultos e crianças."},
  "property": {"type": "string", "required": false, "description": "property_key interno (ex.: crcn:piazza-diroma) retornado por buscar_propriedade_crcn. Use este valor; não envie stays_id, imob_id, ID numérico de anúncio ou nome."},
  "amenities": {"type": "string", "required": false, "description": "Comodidades do catálogo, separadas por vírgulas."},
  "page": {"type": "integer", "required": false, "description": "Página de resultados. Omita ou use 1 na primeira busca. Para trazer mais opções, envie o valor proxima_pagina da resposta anterior e mantenha datas, hóspedes e filtros."}
}
```

Exemplo: depois de a pessoa escolher uma das propriedades encontradas, enviar o `property_key` retornado em `property`, junto com `from`, `to` e `persons`. O campo `property` é opcional para buscas sem preferência por empreendimento.

Quando o cliente pedir mais opções e `mais_opcoes_disponiveis` for `true`, chame novamente `buscar_disponibilidade_crcn` com `page` incrementado em um. Preserve `from`, `to`, `persons` e os mesmos filtros; não repita opções que já foram mostradas.

O filtro `amenities` é verificado somente na Stays. O Imob não aplica esse filtro, então a API não usa opções do Imob para completar resultados com comodidade. Confira `cobertura_filtros.amenities` e `provedores_consultados.imob`; quando não houver opções na Stays e o Imob estiver marcado `not_queried` com `AMENITY_FILTER_UNSUPPORTED`, não afirme indisponibilidade geral. Pergunte se a pessoa autoriza tentar outras datas; se autorizar, altere apenas as datas e mantenha o condomínio, a comodidade e os demais filtros. Se a propriedade só existir no Imob, a API interrompe a busca com `AMENITY_FILTER_UNSUPPORTED_BY_PROVIDER`; não apresente opções como se a comodidade tivesse sido confirmada.

## Fluxo recomendado para a Sofia

1. Resolva datas relativas com `calcular_data_brt` e confirme o período com o cliente.
2. Se o cliente pedir um hotel específico, chame `buscar_propriedade_crcn` com o nome ou trecho dito pelo cliente.
3. Se vier mais de uma opção, mostre no máximo cinco correspondências e pergunte qual prefere. Guarde o `property_key` da opção escolhida.
4. Chame `buscar_disponibilidade_crcn` com o `property_key` interno da opção escolhida, as datas exatas e a quantidade informada de hóspedes. Não passe `stays_id` nem `imob_id` em `property`.
5. Confira `provedores_consultados`: em propriedades `both`, Stays e Imob precisam estar como `available` ou `no_availability`. Se houver `error`, `not_queried` ou `not_configured`, não afirme indisponibilidade; siga a instrução de cobertura incompleta. Apresente somente acomodações e valores retornados pela API.
6. Se a pessoa pedir outras opções, use `proxima_pagina` na mesma tool, sem pedir novamente as datas ou hóspedes.

## Detalhes de uma acomodação

A rota `GET /api/v1/listings/{id}` continua oferecendo a ficha resumida e imagens. A ferramenta candidata `consultar_detalhes_acomodacao_crcn` consulta o anúncio por `GET /api/v1/listing-details?listingId=LG16J`. A resposta contém apenas a identificação e as seções públicas em português. Cada chamada consulta a Stays. A ficha omite a expressão promocional de percentual de desconto sobre enxoval ou aluguel. Para preços, usar a cotação vigente. A rota não copia anúncios para o índice de conhecimento, não faz cotação e não consulta dados de hóspedes.

O arquivo [config/sofia-detalhes.json](../config/sofia-detalhes.json) é uma proposta de configuração, sem instalação automática. Para cada ambiente, usar a origem HTTPS aprovada da Search API e o caminho `endpoint`. Registrar os campos name, description, method e query_params. Os campos agents, instruction_append e agent_append são instruções para montagem dos candidatos, fora do corpo de criação da ferramenta. Conferir o UUID de cada agente, preservar instruções e vínculos atuais, acrescentar uma vez a regra comum e o complemento de agent_append correspondente ao nome do agente, quando existir e vincular o ID da ferramenta a custom_tool_ids. Publicar o endpoint e validar a leitura antes de habilitar os vínculos. Para reverter, remover a regra e o vínculo adicionados antes de retirar a rota.

A base editorial pode explicar como solicitar enxoval ou lidar com conflitos. Nunca generalizar a regra de um apartamento para outro. Se a oferta contratada divergir do anúncio atual, manter o combinado e buscar confirmação da divergência.

## Consulta de reserva para o pós-vendas

Configure uma tool somente de leitura para `GET https://search-api.caldasindica.com/api/v1/reservations/{partnerCode}`. O parâmetro `partnerCode` é o código da reserva informado pelo hóspede. A tool deve enviar o cabeçalho secreto `x-reservation-lookup-token`, com valor guardado na configuração segura do EvoCRM e igual a `RESERVATION_LOOKUP_TOKEN` configurado no ambiente da Search API. Não envie esse segredo em query params, no body ou no prompt.

A resposta já apresenta campos normalizados para a IA: situação da reserva, canal, entrada/saída com horários, hóspedes, apartamento, condomínio, descrição, pagamentos e `orientacao_para_ia`. A rota não expõe dados pessoais do titular. Trate HTTP 404 como código não localizado e HTTP 409 como código ambíguo; não tente enumerar códigos. Só prossiga para dados de voucher quando `reserva.status.pode_seguir_para_voucher` for `true` e depois da confirmação dos detalhes pelo hóspede. Pendências ou divergências financeiras devem ser encaminhadas para conferência humana/financeira.

### Checkout da Booking

A ferramenta existente continua usando a consulta da reserva. Leia `reserva.checkout` do resultado atual. Só forneça ao hóspede a URL HTTPS retornada quando `elegivel=true`, após reconhecer a reserva e confirmar unidade e datas. Não gere URL por conta própria. Preserve o pedido original quando o cliente responder apenas “sim”. Não repita o link sem necessidade.

A Search API faz apenas GET de `https://centraldereservascaldas.com/api/existing-reservations/{codigoStays}/checkout-summary` sem enviar credenciais da Stays ou do CRM. Usa prazo de quatro segundos e rejeita redirecionamentos. Não cria sessão de cobrança, Pix ou pedido. O resumo só autoriza o link se corresponder ao registro da Stays, ao período, à unidade, ao saldo em centavos e ao plano integral do saldo com pelo menos um método comum. Uma oferta apenas de entrada não habilita o saldo total. O checkout revalida o pagamento quando o cliente avança.

- `checkout.url` usa `https://centraldereservascaldas.com/checkout/{codigoStays}` com o código público da Stays. O código da Booking serve para a busca.
- `saldo_centavos` é o valor integral ainda devido. `valor_saldo` é esse mesmo valor em BRL. `metodos` pode conter `pix` e `card`. Não use `pagamento.valor_pendente` para calcular a cobrança.
- Um débito isolado não é crédito do hóspede. Pré-reserva com zero explicitamente informado pode ter saldo integral. A reserva confirmada com entrada registrada pode ter saldo parcial. Relato de outra cobrança não contabilizada, contestação ou cancelamento interrompe a oferta.
- Falha de rede, ausência de resumo, divergência ou método indisponível bloqueiam a URL. Não ofereça chave Pix avulsa. O log registra apenas o estado da consulta e a elegibilidade junto aos metadados existentes.
- `config/sofia-checkout-candidato.json` contém substituições propostas para o agente Booking. Compare o hash da instrução antes da aplicação. Substitua o campo inteiro, inclusive o modelo multilinha. Este arquivo não ativa instruções no CRM.

Para uma reserva confirmada (`booked`) de `API booking.com` em BRL, quando o total positivo da reserva coincide com o resumo pago da Stays e com um único crédito pendente, a resposta usa `pagamento.status=pendente` e `regra_aplicada=integral_registrado_a_confirmar`. O valor está registrado e aguarda conferência. Não some o resumo e o lançamento. O campo legado `valor_pendente` indica créditos a confirmar e não o saldo a cobrar do hóspede. Débitos não entram na soma dos créditos.

A regra não infere forma de pagamento ou lançamento manual. Não comprova liquidação bancária, não libera checkout ou voucher e não executa transferência, cancelamento ou reembolso. Preserve o contexto da solicitação e os comprovantes já enviados. Se houver outros créditos, valores inconsistentes ou uma pré-reserva, continuam valendo as regras anteriores.


## Registro no EvoCRM

Os registros ativos estão em `evo_core_custom_tools` e nas entradas correspondentes de `evo_core_agents.config.custom_tools.http_tools` do `subagent_reservas_crcn`. A ferramenta de busca de propriedade tem UUID `584dd0b6-a136-4eb8-bfc1-698f7ade0aa1`; a busca de disponibilidade mantém UUID `f25b1f02-9950-4db8-a213-2345678901bc`.

Os quatro endpoints em produção apontam para o domínio HTTPS: `GET /api/v1/date/now`, `POST /api/v1/date/calculate`, `GET /api/v1/properties` e `POST /api/v1/search`.

## Localização por titular

Use POST /api/v1/reservations/by-holder com o mesmo cabeçalho protegido da consulta por código.
Envie nome_completo e entrada (AAAA-MM-DD) no JSON, nunca na URL. O adaptador pode incluir telefone_crm do contato vinculado, fora dos argumentos do modelo. Quando a resposta for SOLICITAR_SAIDA, peça a data de saída e repita incluindo saida. SEM_CORRESPONDENCIA_UNICA não comprova inexistência. Não repita automaticamente uma tentativa sem dados novos.

A consulta usa o relatório de chegadas da Stays para o dia exato e considera reservas booked e reserved independentemente do canal. Confere o nome inteiro sem distinção de acento, capitalização e espaços extras. Não aceita coincidência parcial. Duas reservas compatíveis impedem confirmação. A resposta confirma apenas a localização, sem revelar identificador, endereço, valores, pagamento, link ou voucher. Não autoriza alteração, cobrança ou divulgação de dados de uma reserva.

### Entrada restrita e tempo de consulta

A ferramenta de disponibilidade reserva 21 segundos para responder ao CRM, cujo limite é 25 segundos. A busca de inventário Imob compartilha um prazo de 18,5 segundos contado desde o início da requisição. Operações compartilhadas podem terminar depois da resposta.

Quando a Imob informa que a data não permite entrada, o resultado recebe `IMOB_CHECKIN_RESTRICTED` e status `checkin_restricted`, sem nova tentativa. A Sofia deve apresentar primeiro as opções confirmadas de outras fontes. Sem opções no período original, a primeira página da busca de texto consulta em paralelo as entradas um dia e sete dias depois. Preserva noites, ocupação e filtros dentro do prazo compartilhado. A voz permanece com o comportamento anterior.

O campo `alternativas_cotadas` separa os dois períodos de `opcoes`, que continua exclusivo das datas originais. Apresente até duas ofertas por período cotado, com datas, nome, valor total e link completo. Pergunte se algum período serve ou se o cliente prefere outra data. Uma busca inconclusiva ou sem oferta confirmada não comprova esgotamento. Não transfira por essa restrição.

Em caso de `SEARCH_DEADLINE`, informar que a consulta ficou inconclusiva e oferecer os mesmos deslocamentos de data. Não atribuir o atraso a uma restrição comercial.
