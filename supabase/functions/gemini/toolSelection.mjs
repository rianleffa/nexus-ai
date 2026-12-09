// Reduce the schema sent to Gemini; fall back to all tools for ambiguous requests.
const normalizeIntentText = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export function isMutationRequest(text) {
 const normalized = normalizeIntentText(text);
 return /\b(?:mude|mudar|troque|trocar|cadastre|cadastrar|crie|criar|adicione|adicionar|inclua|incluir|registre|registrar|lance|lancar|agende|agendar|marque|marcar|altere|alterar|atualize|atualizar|edite|editar|exclua|excluir|apague|apagar|cancele|cancelar|reagende|reagendar|remarque|remarcar|conclua|concluir)\b/.test(normalized);
}

export function isReadOnlyRequest(text) {
 const normalized = normalizeIntentText(text);
 const asksForInformation = /^(?:oi|ola|bom dia|boa tarde|boa noite)?\s*(?:quais?|quem|quando|onde|como|quanto|quantos|quantas|liste|listar|mostre|mostrar|consulte|consultar|verifique|verificar|resuma|resumir|me diga|me mostre|me informe)\b/.test(normalized)
  || /[?]\s*$/.test(normalized)
  || /^(?:faturamento|saldo|receitas|despesas|contas a (?:pagar|receber)|agenda|compromissos|reunioes|tarefas pendentes|qto|qnts?)\b/.test(normalized)
  || /\b(?:tenho|existem|esta[o]?|estao|ha|saldo|progresso)\b/.test(normalized) && /[?]|\b(?:quais?|quanto|quantos|quantas|resumo|saldo)\b/.test(normalized);
 const asksForMutation = isMutationRequest(text);
 return asksForInformation && !asksForMutation;
}

export function extractCalendarClientName(text) {
 const normalized = String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
 const match = normalized.match(/\b(?:reunioes?|compromissos?|eventos?)\b[^?!]*?\bcom\s+([^?!,.;]+?)(?:\s+\b(?:amanha|hoje|para\s+(?:amanha|hoje|segunda|terca|quarta|quinta|sexta|sabado|domingo))\b)?\s*[?!.,;]*$/i);
 const name = match?.[1]?.trim()
  .replace(/\s+(?:(?:na|nesta|essa)\s+semana|(?:no|neste|esse)\s+mes|(?:em|no dia)\s+\d{2}\/\d{2}\/\d{4})$/i, '')
  .replace(/\s+/g, ' ');
 if (!name || /^(?:ess[aeo]s?|est[aeo]s?|aquel[aeo]s?|el[ae]s?)\b/i.test(name)) return null;
 return name;
}

export function getInstantReply(contents) {
 const last = [...contents].reverse().find(c => c.role === 'user');
 const text = (last?.parts || []).map(p => p.text || '').join(' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
 if (/^(ola|oi|bom dia|boa tarde|boa noite)[!,.? ]*(voce esta funcionando|esta funcionando|quais funcionalidades voce possui|o que voce consegue fazer|como pode me ajudar)?[?.! ]*$/.test(text)) {
  return 'Olá! Posso ajudar com clientes, projetos, tarefas, agenda, financeiro, relatórios e documentos. Executo solicitações comuns diretamente e peço confirmação para ações sensíveis.';
 }
 return null;
}
export function selectDeclarations(declarations, contents, requestMessage) {
 const last = [...contents].reverse().find(c => c.role === 'user');
 const message = requestMessage ?? (last?.parts || []).map(p => p.text || '').join(' ');
 const text = normalizeIntentText(message);
 if (getInstantReply([{ role: 'user', parts: [{ text }] }])) return [];
 const only = (names) => declarations.filter(d => names.includes(d.name));
 const finance = /\b(?:fatur\w*|receit\w*|despes\w*|gasto\w*|lucro|prejuizo|saldo|caixa|financeir\w*|pagament\w*|contas?\s+a\s+(?:pagar|receber)|recebemos|arrecadamos|ganhamos|gastamos|pagamos|entrou|saiu)\b/;
 const agenda = /\b(?:compromiss\w*|reuni\w*|agenda|agendad\w*|horarios?)\b/;
 const clients = /\b(?:clientes?|cpf|cnpj|telefones?|contatos?)\b/;
 const projects = /\b(?:projetos?|operacoes?)\b/;
 const tasks = /\b(?:tarefas?|atividades?|afazeres?)\b/;
 const documents = /\b(?:documentos?|arquivos?)\b/;
 const reports = /\b(?:relatorios?|indicadores?|resumo|painel)\b/;
 if (isReadOnlyRequest(message)) {
  if (finance.test(text)) return only(['get_financial_transactions']);
  if (agenda.test(text)) return only(['get_calendar_events']);
  if (documents.test(text)) return only(['get_documents']);
  if (tasks.test(text)) return only(['get_tasks']);
  if (projects.test(text)) return only(['get_projects']);
  if (/\b(?:quantos clientes|total de clientes|numero de clientes|quantidade de clientes)\b/.test(text)) return only(['get_clients']);
  if (clients.test(text) && /\b(?:cpf|cnpj|telefones?|e-mail|email|dados completos|detalhes)\b/.test(text)) return only(['get_client']);
  if (clients.test(text)) return only(['get_clients','get_client','get_clients_needing_attention']);
  if (reports.test(text)) return only(['get_dashboard_summary']);
  if (/\bmeu dia\b/.test(text)) return only(['get_my_day']);
  return declarations.filter(d => d.name.startsWith('get_'));
 }
 if (/cadast/.test(text) && /agend|reuni|marqu/.test(text)) return only(['create_client_and_meeting']);
 if (/reagend|remarc/.test(text) || (/\b(?:mude|mudar|troque|trocar|altere|alterar|atualize|atualizar)\b/.test(text) && (agenda.test(text) || /\bas\s+\d{1,2}(?:h|:|\b)/.test(text)))) return only(['reschedule_calendar_event']);
 if (/cancel/.test(text) && agenda.test(text)) return only(['cancel_calendar_event']);
 if (/agend|marqu|marcar/.test(text) && agenda.test(text)) return only(['create_calendar_event']);
 const groups = [
  [finance, ['get_financial_transactions','create_financial_transaction','update_financial_transaction','delete_financial_transaction']],
  [agenda, ['get_calendar_events','create_calendar_event','reschedule_calendar_event','cancel_calendar_event','update_calendar_event']],
  [clients, ['get_client','get_clients','create_client','update_client','delete_client']],
  [tasks, ['get_tasks','create_task','update_task','complete_task','delete_task']],
  [projects, ['get_projects','create_project','update_project','delete_project']],
  [documents, ['get_documents','delete_document']],
  [reports, ['get_my_day','get_dashboard_summary']],
 ];
 const matching = groups.filter(([pattern]) => pattern.test(text));
 return matching.length ? only(matching.flatMap(([, names]) => names)) : declarations;
}

export function combineClientMeetingCalls(calls) {
 const writes=calls.filter(c=>!c.tool.startsWith('get_'));
 if(writes.length===1)return writes[0];
 if(writes.length===2){
  const client=writes.find(c=>c.tool==='create_client');
  const event=writes.find(c=>c.tool==='create_calendar_event');
  if(client&&event){
   if(event.args.client_name && String(event.args.client_name).trim().toLowerCase()!==String(client.args.name).trim().toLowerCase())return null;
   return {tool:'create_client_and_meeting',args:{...event.args,...client.args}};
  }
 }
 return null;
}
