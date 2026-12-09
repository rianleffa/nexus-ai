// Isolated database adapters for regression testing. No Gemini responses are mocked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {pathToFileURL} = require('node:url');
const ts = require('typescript');
const root = path.resolve(__dirname, '../../..');
const backend = (async()=>{
  globalThis.Deno={env:{get:()=>undefined}};
  let source=(await fs.readFile(path.join(__dirname,'index.ts'),'utf8')).split('\nDeno.serve')[0];
  source=source.replace(/from 'npm:@supabase\/supabase-js@2'/,'from '+JSON.stringify(pathToFileURL(path.join(root,'node_modules/@supabase/supabase-js/dist/index.mjs')).href));
  source=source.replace(/from '\.\/(\w+\.mjs)'/g,(_,name)=>'from '+JSON.stringify(pathToFileURL(path.join(__dirname,name)).href));
  source+='\nexport {executeTool,prepareCalendarAction,prepareResolvedAction,findRecentDuplicate,makeIdempotencyKey,describe,explicitlyUnlinkedMeeting,declarations,automaticWriteTools,resolveCalendarContext};';
  const file=path.join(os.tmpdir(),'nexus-gemini-backend-regression.mjs');
  await fs.writeFile(file,ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText);
  return import(pathToFileURL(file).href+'?t='+Date.now());
})();
function readOnlyDb(rows,count,allowUpdate=false){
  const calls=[];
  const db={calls,from(table){calls.push(['from',table]);const chain={};
    for(const method of ['select','eq','neq','ilike','limit','order','gte','lt','or','range'])chain[method]=(...args)=>{calls.push([method,...args]);return chain;};
    chain.then=(resolve,reject)=>Promise.resolve({data:rows,error:null,count}).then(resolve,reject);
    chain.single=chain.maybeSingle=()=>Promise.resolve({data:rows[0]??null,count,error:null});
    for(const method of ['insert','update','delete'])chain[method]=(...args)=>{
      if (method !== 'update' || !allowUpdate) assert.fail('Preflight must not mutate business data');
      calls.push([method,...args]);return chain;
    };
    return chain;
  }};return db;
}
test('a missing client returns a structured result and keeps the tenant filter',async()=>{
  const {executeTool}=await backend;const db=readOnlyDb([]);
  const result=await executeTool(db,'tenant-a','user-a','get_client',{query:'João'});
  assert.equal(result.data.found,false);assert.match(result.data.guidance,/sem vínculo/);
  assert.ok(db.calls.some(c=>c[0]==='eq'&&c[1]==='company_id'&&c[2]==='tenant-a'));
});
test('missing CRM link blocks the calendar preflight before any write',async()=>{
  const {prepareCalendarAction}=await backend;
  await assert.rejects(prepareCalendarAction(readOnlyDb([]),'tenant-a','create_calendar_event',{title:'Reunião',event_date:'2026-11-19',start_time:'14:00',client_name:'João'}),/cadastrar.*sem vínculo/);
});
test('ambiguous client names require clarification',async()=>{
  const {prepareCalendarAction}=await backend;
  await assert.rejects(prepareCalendarAction(readOnlyDb([{id:'one'},{id:'two'}]),'tenant-a','create_calendar_event',{title:'Reunião',event_date:'2026-11-19',start_time:'14:00',client_name:'João'}),/mais de um cliente/);
});
test('an explicitly unlinked meeting needs no client lookup',async()=>{
  const {prepareCalendarAction}=await backend;const db=readOnlyDb([]);
  await prepareCalendarAction(db,'tenant-a','create_calendar_event',{title:'Reunião com João',event_date:'2026-11-19',start_time:'14:00',participant_name:'João'},true);
  assert.deepEqual(db.calls,[]);
});
test('rescheduling pins a single company-scoped event ID before confirmation',async()=>{
  const {prepareCalendarAction}=await backend;const db=readOnlyDb([{id:'event-one',title:'Reunião com João'}]);
  const args={query:'João',new_date:'2026-11-20',new_start_time:'16:00'};
  await prepareCalendarAction(db,'tenant-a','reschedule_calendar_event',args);
  assert.equal(args.event_id,'event-one');assert.equal(args.query,'Reunião com João');
  assert.ok(db.calls.some(c=>c[0]==='eq'&&c[1]==='company_id'&&c[2]==='tenant-a'));
});
test('canceling never guesses between multiple meetings',async()=>{
  const {prepareCalendarAction}=await backend;
  await assert.rejects(prepareCalendarAction(readOnlyDb([{id:'one'},{id:'two'}]),'tenant-a','cancel_calendar_event',{query:'João'}),/mais de um compromisso/);
});

test('a participant defaults to a company-scoped CRM lookup',async()=>{
  const {prepareCalendarAction}=await backend;const db=readOnlyDb([{id:'client-one',name:'Mariana'}]);
  const args={title:'Reunião com Mariana',event_date:'2026-11-19',start_time:'08:00',participant_name:'Mariana'};
  await prepareCalendarAction(db,'tenant-a','create_calendar_event',args);
  assert.equal(args.client_name,'Mariana');assert.equal(args.participant_name,undefined);
  assert.ok(db.calls.some(c=>c[0]==='eq'&&c[1]==='company_id'&&c[2]==='tenant-a'));
});
test('an unknown participant triggers clarification before confirmation',async()=>{
  const {prepareCalendarAction}=await backend;
  await assert.rejects(prepareCalendarAction(readOnlyDb([]),'tenant-a','create_calendar_event',{title:'Reunião com Mariana',event_date:'2026-11-19',start_time:'08:00',participant_name:'Mariana'}),/cadastrar.*sem vínculo/);
});
test('only an explicit no-link request skips the CRM lookup',async()=>{
  const {explicitlyUnlinkedMeeting}=await backend;
  assert.equal(explicitlyUnlinkedMeeting('Agende sem vínculo com cliente.'),true);
  assert.equal(explicitlyUnlinkedMeeting('Agende uma reunião com Mariana.'),false);
});

test('new CRUD tools are available and every mutating tool requires confirmation',async()=>{
  const {declarations}=await backend;
  const names=new Set(declarations.map(item=>item.name));
  for(const name of ['delete_client','delete_project','delete_task','update_financial_transaction','delete_financial_transaction','delete_document']) assert.ok(names.has(name),`${name} declaration exists`);
  const source=await fs.readFile(path.join(__dirname,'index.ts'),'utf8');
  const writeBlock=source.match(/const writeTools = new Set<ToolName>\(\[([\s\S]*?)\]\);/)?.[1]||'';
  for(const name of ['delete_client','delete_project','delete_task','update_financial_transaction','delete_financial_transaction','delete_document']) assert.ok(writeBlock.includes(`'${name}'`),`${name} requires confirmation`);
});

test('common create/edit operations are automatic while destructive and financial writes stay protected',async()=>{
  const {automaticWriteTools}=await backend;
  for(const name of ['create_client','update_client','create_project','update_project','create_task','update_task','complete_task','create_calendar_event','reschedule_calendar_event','update_calendar_event','create_client_and_meeting']) assert.ok(automaticWriteTools.has(name),`${name} is permitted to run automatically`);
  for(const name of ['delete_client','delete_project','delete_task','delete_document','create_financial_transaction','update_financial_transaction','delete_financial_transaction','cancel_calendar_event']) assert.equal(automaticWriteTools.has(name),false,`${name} keeps confirmation`);
});

test('destructive action preflight pins one tenant-scoped record and rejects ambiguity',async()=>{
  const {prepareResolvedAction}=await backend;
  const db=readOnlyDb([{id:'doc-one',title:'Contrato Mariana'}]);
  const args={query:'Contrato Mariana'};
  await prepareResolvedAction(db,'tenant-a','delete_document',args);
  assert.equal(args.document_id,'doc-one');
  assert.ok(db.calls.some(c=>c[0]==='eq'&&c[1]==='company_id'&&c[2]==='tenant-a'));
  await assert.rejects(prepareResolvedAction(readOnlyDb([{id:'a',title:'Contrato'},{id:'b',title:'Contrato aditivo'}]),'tenant-a','delete_document',{query:'Contrato'}),/mais de um registro/);
});

test('recent identical actions are detected within the tenant and user scope',async()=>{
  const {findRecentDuplicate}=await backend;const calls=[];const row={id:'action-1',status:'success',result:{id:'client-1'}};
  const db={from(table){calls.push(['from',table]);const q={};for(const name of ['select','eq','contains','in','gte','order','limit'])q[name]=(...args)=>{calls.push([name,...args]);return q;};q.then=(resolve,reject)=>Promise.resolve({data:[{...row,id:'different-status',parameters:{name:'João',status:'pendente'}},{...row,parameters:{name:'João'}}],error:null}).then(resolve,reject);return q;}};
  assert.equal((await findRecentDuplicate(db,'company-a','user-a','create_client',{name:'João',status:'ativo'})).id,'action-1');
  assert.ok(calls.some(c=>c[0]==='eq'&&c[1]==='company_id'&&c[2]==='company-a'));
  assert.ok(calls.some(c=>c[0]==='eq'&&c[1]==='user_id'&&c[2]==='user-a'));
  assert.ok(calls.some(c=>c[0]==='contains'&&c[1]==='parameters'));
});

test('idempotency keys are stable for the same tenant, user, tool, and arguments',async()=>{
  const {makeIdempotencyKey}=await backend;
  const argsA={name:'Lucas',email:'lucas@example.com'};
  const argsB={email:'lucas@example.com',name:'Lucas'};
  assert.equal(await makeIdempotencyKey('company-a','user-a','create_client',argsA),await makeIdempotencyKey('company-a','user-a','create_client',argsB));
  assert.notEqual(await makeIdempotencyKey('company-b','user-a','create_client',argsA),await makeIdempotencyKey('company-a','user-a','create_client',argsA));
});

test('user-facing success text omits internal IDs and tool JSON',async()=>{
  const {describe}=await backend;
  const text=describe('create_client',{data:{id:'internal-id',name:'Lucas'}});
  assert.equal(text,'Cliente Lucas cadastrado com sucesso.');
  assert.doesNotMatch(text,/internal-id|JSON|tool/i);
});
test('financial category remains optional because the backend defaults it',async()=>{
  const {declarations}=await backend;const tool=declarations.find(item=>item.name==='create_financial_transaction');
  assert.deepEqual(tool.parameters.required,['type','description','amount','due_date']);
  assert.match(tool.parameters.properties.category.description,/Opcional/);
});


test('empty calendar queries report the queried date and keep filter context', async () => {
  const { describe } = await backend;
  const result = { data: [] };
  assert.equal(describe('get_calendar_events', result, { date: '2026-12-08' }),
    'Você não tem compromissos agendados para 08/12/2026.');
  assert.equal(describe('get_calendar_events', result, { date: '2026-12-08', client_name: 'Cliente' }),
    'Você não tem compromissos agendados para 08/12/2026 com esses filtros.');
  assert.equal(describe('get_calendar_events', result), 'Não encontrei compromissos na Agenda.');
});

test('dashboard summary directly reports the monthly cash balance', async () => {
  const { describe } = await backend;
  const data = { activeClients: 0, activeProjects: 0, pendingTasks: 0, overdueTasks: 0,
    todayAppointments: 0, monthRevenue: 137.19, monthExpenses: 39.27 };
  assert.ok(describe('get_dashboard_summary', { data }).includes('Saldo de caixa no mês: R$ 97,92'));
});

test('omitting the active client status uses the same duplicate key', async () => {
  const { makeIdempotencyKey } = await backend;
  const key = args => makeIdempotencyKey('company-a', 'user-a', 'create_client', args);
  const args = { name: 'Cliente de teste' };
  assert.equal(await key(args), await key({ ...args, status: 'ativo' }));
  assert.notEqual(await key(args), await key({ ...args, status: 'inativo' }));
});

test('financial reading scopes November to the tenant, uses cash dates, and separates totals', async () => {
  const { executeTool, describe } = await backend;
  const rows = [
    { type: 'receita', status: 'pago', amount: '140.10' },
    { type: 'receita', status: 'atrasado', amount: '59.90' },
    { type: 'despesa', status: 'pago', amount: '35.00' },
    { type: 'despesa', status: 'pendente', amount: '20.00' },
  ];
  const db = readOnlyDb(rows);
  const args = { month: '2026-11', summary: true };
  const result = await executeTool(db, 'tenant-a', 'user-a', 'get_financial_transactions', args);
  assert.deepEqual(db.calls.filter(([method]) => method === 'from'), [['from', 'financial_transactions']]);
  assert.ok(db.calls.some(call => call.join('/') === 'eq/company_id/tenant-a'));
  const filter = db.calls.find(([method]) => method === 'or')[1];
  assert.match(filter, /payment_date\.gte\.2026-11-01,payment_date\.lt\.2026-12-01/);
  assert.match(filter, /payment_date\.is\.null,due_date\.gte\.2026-11-01,due_date\.lt\.2026-12-01/);
  assert.match(filter, /status\.neq\.pago,due_date\.gte\.2026-11-01,due_date\.lt\.2026-12-01/);
  assert.deepEqual(result.data.summary, { billed: 200, received: 140.10, receivables: 59.90, expenses: 35, payables: 20, balance: 105.10 });
  assert.match(describe('get_financial_transactions', result, args), /Resultado de caixa: R\$\s105,10/);
});

test('calendar exact date uses a tenant-scoped interval and renders local dates and times', async () => {
  const { executeTool, describe } = await backend;
  const db = readOnlyDb([{ title: 'Reunião', event_date: '2026-12-09', start_time: '11:30:00', status: 'agendado' }]);
  const args = { start_date: '2026-12-09', end_date: '2026-12-10', event_type: 'reuniao' };
  const result = await executeTool(db, 'tenant-a', 'user-a', 'get_calendar_events', args);
  for (const expected of [['eq','company_id','tenant-a'], ['gte','event_date','2026-12-09'], ['lt','event_date','2026-12-10'], ['eq','event_type','reuniao']]) {
    assert.ok(db.calls.some(call => call.join('/') === expected.join('/')));
  }
  assert.match(describe('get_calendar_events', result, args), /09\/12\/2026 às 11:30/);
});

test('client count uses database cardinality instead of the list limit', async () => {
  const { executeTool, describe } = await backend;
  const db = readOnlyDb([], 71);
  const args = { count_only: true };
  const result = await executeTool(db, 'tenant-a', 'user-a', 'get_clients', args);
  assert.equal(describe('get_clients', result, args), 'Total de clientes cadastrados: 71.');
  assert.ok(db.calls.some(call => call.join('/') === 'eq/company_id/tenant-a'));
  assert.ok(!db.calls.some(([method]) => method === 'limit'));
});
test('calendar reference is read from a successful action by this user and tenant', async () => {
  const { resolveCalendarContext } = await backend;
  const eventId = '99ffdba1-9abc-4d38-af95-cfcf12dd22ed';
  const logId = '50eedba1-9abc-4d38-af95-cfcf12dd22ed';
  const db = readOnlyDb([{ tool_name: 'create_client_and_meeting', result: { event: { id: eventId } } }]);
  assert.equal(await resolveCalendarContext(db, 'tenant-a', 'user-a', logId), eventId);
  assert.ok(db.calls.some(call => call.join('/') === 'eq/company_id/tenant-a'));
  assert.ok(db.calls.some(call => call.join('/') === 'eq/user_id/user-a'));
  assert.ok(db.calls.some(call => call.join('/') === 'eq/status/success'));
});

test('reagendamento por ID muda somente o horário e mantém o escopo da empresa', async () => {
  const { executeTool, prepareCalendarAction } = await backend;
  const id = '99ffdba1-9abc-4d38-af95-cfcf12dd22ed';
  const args = { new_start_time: '21:00' };
  const preflight = readOnlyDb([{ id, title: 'Reunião de teste' }]);
  await prepareCalendarAction(preflight, 'tenant-a', 'reschedule_calendar_event', args, false, id);
  assert.equal(args.event_id, id);
  assert.ok(preflight.calls.some(call => call.join('/') === 'eq/id/' + id));
  assert.ok(!preflight.calls.some(call => call[0] === 'ilike'));

  const write = readOnlyDb([{ id, title: 'Reunião de teste', event_date: '2026-12-09', start_time: '21:00' }], 1, true);
  assert.equal((await executeTool(write, 'tenant-a', 'user-a', 'reschedule_calendar_event', args)).data.event_date, '2026-12-09');
  assert.deepEqual(write.calls.find(call => call[0] === 'update'), ['update', { start_time: '21:00' }]);
  assert.ok(write.calls.filter(call => call.join('/') === 'eq/company_id/tenant-a').length === 2);
});

test('ambiguous calendar titles return candidates for selection and never write', async () => {
  const { prepareCalendarAction } = await backend;
  const results = [{ id: 'one', title: 'João', event_date: '2026-12-09', start_time: '14:00' },
    { id: 'two', title: 'João', event_date: '2026-12-09', start_time: '14:00' }];
  const result = readOnlyDb(results);
  await assert.rejects(prepareCalendarAction(result, 'tenant-a', 'cancel_calendar_event', { query: 'João' }),
    err => err.rows?.length === 2 && err.rows[0].id === 'one' && err.rows[1].id === 'two');
});

test('open receivables can cover all periods without classifying them as cash received', async () => {
  const { executeTool, describe } = await backend;
  const args = { summary: true, type: 'receita', metric: 'receivables', open_only: true };
  const db = readOnlyDb([{ type: 'receita', status: 'pendente', amount: '900' }]);
  const result = await executeTool(db, 'tenant-a', 'user-a', 'get_financial_transactions', args);
  assert.equal(result.data.period, null);
  assert.ok(db.calls.some(call => call.join('/') === 'neq/status/pago'));
  assert.match(describe('get_financial_transactions', result, args), /Contas a receber:\*\* R\$\s900,00/);
});

test('financial settlement records today while preserving the payment date of already paid rows', async () => {
  const { executeTool } = await backend;
  const transaction_id = '99ffdba1-9abc-4d38-af95-cfcf12dd22ed';
  const args = { status: 'pago', transaction_id };
  const pending = readOnlyDb([{ status: 'pendente' }], 1, true);
  await executeTool(pending, 'tenant-a', 'user-a', 'update_financial_transaction', args);
  const payment = pending.calls.find(call => call[0] === 'update')[1];
  const today = new Intl.DateTimeFormat('en-CA', {timeZone:'America/Sao_Paulo', year:'numeric',month:'2-digit',day:'2-digit'}).format();
  assert.deepEqual(payment, { status: 'pago', payment_date: today });
  const paid = readOnlyDb([{ status: 'pago' }], 1, true);
  await executeTool(paid, 'tenant-a', 'user-a', 'update_financial_transaction', args);
  assert.deepEqual(paid.calls.find(call => call[0] === 'update')[1], { status: 'pago' });
});
