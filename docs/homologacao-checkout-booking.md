# P0 de checkout Booking

Base local 83e060c. A decisão de oferecer o link passa pelo resumo de saldo do Hospeda Reservas. O cliente continua confirmando e pagando no site. A consulta da Sofia não cria uma ordem.

## Reprodução isolada

Execute `npm ci` e `npm test`. Os testes HTTP substituem Stays e checkout por respostas sintéticas. O cenário usa um código fictício e datas futuras. A autorização histórica do gateway não pode ser reconstruída só com os eventos da conversa.

| Caso | Resultado esperado |
| --- | --- |
| Pré-reserva, total 771,94, pago zero, apenas débito, saldo autorizado | Link HTTPS pelo ID público, 77194 centavos |
| Hospedagem confirmada, entrada de 200,00, plano integral do saldo autorizado | Link pelo saldo de 57194 centavos |
| Valor integral registrado com crédito pendente | Sem checkout e sem voucher |
| Resumo indisponível ou divergente, valor desconhecido, nenhuma forma de pagamento, somente plano de entrada | Sem checkout |
| Reserva já quitada | Sem checkout, preservadas as regras de voucher |

## Ensaio comportamental

O especialista Booking foi testado com o modelo deepseek/deepseek-v4.1-flash, o prompt candidato, histórico sintético e resultados gerados pelo normalizador. As ferramentas foram declaradas sem executar o atendimento real. Em uma rodada sem ferramentas declaradas, o modelo escreveu uma instrução interna como texto e o avaliador não tratava chamadas sem conteúdo. A rodada final separou as chamadas estruturadas do texto e rejeitou marcadores internos.

Sete verificações passaram. Dois casos receberam exatamente um link e o saldo certo. Antes da confirmação, o agente perguntou pelos dados da hospedagem sem enviar URL. Nos cenários de débito relatado, valor integral registrado, indisponibilidade e cancelamento, solicitou transferência interna sem texto público. Isso não valida a execução do agente pai, da fila ou a entrega pelo WhatsApp.

## Antes de ativar

Conferir o hash do prompt, a descrição da ferramenta e a comunicação HTTPS entre serviços no ambiente de homologação. Testar o fluxo do agente pai com CRM isolado e a regra de não duplicação. Validar o resumo contra uma reserva de teste com saldo autorizado no ambiente do checkout. Monitorar `checkout_lookup`, `checkout_eligible` e a latência. Nenhuma chave avulsa deve ser usada como alternativa automática.
