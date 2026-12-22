# Apply the same first-account policy as the source changes to this pinned release.
# No workspace files, secrets or host dependencies enter the build context.
FROM ghcr.io/elie222/rakazo/app@sha256:9f950131de9af6e2feb348c80fcaa41747a86caa4ecd43a66d8997e85649f7eb
USER root
RUN node <<'JS'
const fs = require('node:fs');
const api = '/app/apps/api/dist/index.js', web = '/app/apps/web/dist/assets/Auth-Dm_ROJGm.js';
const server = fs.readFileSync(api,'utf8'), client = fs.readFileSync(web,'utf8');
const rule = /(var firstAccountInput = [^{]+\{[^}]+password: z\d+\.string\(\)\.min\()16(\)\.max\(MAX_PASSWORD_LENGTH\))/g;
if(!server.includes('MIN_PASSWORD_LENGTH = 8') || [...server.matchAll(rule)].length!==1 ||
    client.split('minLength:16,maxLength:128').length!==2) throw Error('Unexpected upstream authentication build');
fs.writeFileSync(api,server.replace(rule,'$1MIN_PASSWORD_LENGTH$2'));
fs.writeFileSync(web,client.replace('minLength:16,maxLength:128','minLength:8,maxLength:128'));
// Personal display name only. Preserve protocols, product identifiers and upstream links.
const dist='/app/apps/web/dist/';
for (const file of ['index.html','site.webmanifest',...fs.readdirSync(dist+'assets')
  .filter(x=>/^messages-[\w-]+\.js$/.test(x)).map(x=>'assets/'+x)]) {
  const before=fs.readFileSync(dist+file,'utf8');
  const after=before.replace(/\bRakazo\b(?![.]com|\s+(?:credits?|크레딧|Cloud))/g,'모아');
  if (before!==after) fs.writeFileSync(dist+file,after);
}
// The server supports a shared client per issuer. Limit Google discovery's
// scope list per service without changing issuer, client or redirect validation.
for (const file of [api, '/app/apps/worker/dist/index.js']) {
  const source=fs.readFileSync(file,'utf8');
  const original='return server ? matchingDefault(clients, material.oauth?.discoveryState, server) : void 0;';
  if(source.split(original).length!==2) throw Error('Unexpected deployment client resolver');
  const replacement=`const configured = server ? matchingDefault(clients, material.oauth?.discoveryState, server) : void 0;
  if (!configured || configured.scope || originOf(material.oauth?.discoveryState?.authorizationServerUrl) !== 'https://accounts.google.com') return configured;
  const limited = {
    'https://gmailmcp.googleapis.com': ['gmail.readonly','gmail.compose'],
    'https://calendarmcp.googleapis.com': ['calendar.calendarlist.readonly','calendar.events'],
    'https://drivemcp.googleapis.com': ['drive.readonly','drive.file']
  }[server];
  return limited ? {...configured,scope:limited.map(x=>'https://www.googleapis.com/auth/'+x).join(' ')} : configured;`;
  fs.writeFileSync(file,source.replace(original,replacement));
}
// Keep personal data in the runtime's untrusted current-turn memory envelope.
// The worker can reach only this socket. The service rechecks the run in Postgres.
const worker='/app/apps/worker/dist/index.js';
let bundle=fs.readFileSync(worker,'utf8');
function replaceOnce(needle,value) {
  if (bundle.split(needle).length!==2)throw Error('Unexpected worker turn interface');
  bundle=bundle.replace(needle,()=>value);
}
const turnCall='const request3 = modelTurnRequest(services, hold, turn);';
replaceOnce(turnCall,`let assistant;
    if (turn.records.bot.name==="Chief" && hold.run.trigger==="user" && !turn.records.nonOwnerChatRun &&
        turn.capabilities.ownerStartedRun && !turn.records.conversationThread.groupId && !turn.records.thread.externalConversationId &&
        !turn.records.messagingChannelRun && !turn.prompt.turnCheckpoint) {
      try {
        const http = await import('node:http');
        assistant=await new Promise((resolve,reject)=>{
          const req=http.request({socketPath:"/run/private-assistant/context.sock",method:"POST",path:"/turn",signal:AbortSignal.timeout(4500)},res=>{
            if(res.statusCode!==200){res.resume();resolve(null);return;}
            let data="";
            res.setEncoding("utf8");
            res.on("data",s=>{data+=s;if(data.length>200000)res.destroy(Error("response limit"))});
            res.on("error",reject);
            res.on("end",()=>{try{resolve(JSON.parse(data))}catch(e){reject(e)}});
          });
          req.on("error",reject);
          req.end(JSON.stringify({account:hold.run.userId,run:hold.runId}));
        });
      } catch { /* An unavailable private service never blocks ordinary conversation. */ }
    }
    const request3 = modelTurnRequest(services, hold, turn,assistant);`);
replaceOnce('function modelTurnRequest(services, hold, turn) {','function modelTurnRequest(services, hold, turn,assistant) {');
replaceOnce('const redactedMemoryContext = memoryText ? redactSecrets(memoryText, runSecrets) : void 0;',`const privateNotes=assistant?.data ? JSON.stringify(assistant.data) : "";
  const redactedMemoryContext = (memoryText||privateNotes) ? redactSecrets([memoryText,privateNotes].filter(Boolean).join("\\n"),runSecrets) : void 0;`);
replaceOnce('runIdentityInstruction(bot4, run4.trigger),','runIdentityInstruction(bot4, run4.trigger), assistant?.guidance || "",');
fs.writeFileSync(worker,bundle);
JS
RUN node --check /app/apps/worker/dist/index.js
USER node
