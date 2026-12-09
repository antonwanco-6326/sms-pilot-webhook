const express = require('express');
const querystring = require('node:querystring');
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');
const twilio = require('twilio');
const Telnyx = require('telnyx');
const { normalizeUsPhone, isStopWord, mapStatus, validatePlivoSignature } = require('./shared');

function openDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS webhook_events(id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT NOT NULL, provider_event_id TEXT, event_type TEXT NOT NULL, phone TEXT, provider_message_id TEXT, campaign_id INTEGER, message_id INTEGER, status TEXT, raw_json TEXT NOT NULL, received_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(provider,provider_event_id,event_type));`);
  return db;
}

function createApp({ env = process.env, db = openDb(env.WEBHOOK_DB || path.join(__dirname, 'data', 'webhooks.sqlite')), sdk = { twilio, Telnyx } } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.raw({ type: '*/*', limit: '1mb' }));
  const base = String(env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
  const put = db.prepare(`INSERT OR IGNORE INTO webhook_events(provider,provider_event_id,event_type,phone,provider_message_id,campaign_id,message_id,status,raw_json)
    VALUES(?,?,?,?,?,?,?,?,?)`);
  const store = (event) => put.run(event.provider,event.eventId||null,event.type,event.phone||null,event.messageId||null,event.campaignId||null,event.localMessageId||null,event.status||null,JSON.stringify(event.payload||{}));
  function verifyTwilio(req, params, token) {
    const signature = req.get('x-twilio-signature') || '';
    return !!base && sdk.twilio.validateRequest(token, signature, `${base}${req.originalUrl}`, params);
  }
  function verifyTelnyx(raw, req, publicKey) {
    const client = new sdk.Telnyx({ apiKey: env.TELNYX_API_KEY || 'webhook-verification-only' });
    return client.webhooks.unwrap(raw.toString('utf8'), { headers: req.headers, key: publicKey });
  }
  function verifyPlivo(req, token) {
    const signature=req.get('x-plivo-signature-v2')||req.get('x-plivo-signature-ma-v2')||'';
    const nonce=req.get('x-plivo-signature-v2-nonce')||'';
    return !!base && validatePlivoSignature(`${base}${req.path}`,nonce,signature,token);
  }
  function accountSecret(provider,key){
    let map={};try{map=JSON.parse(env.WEBHOOK_ACCOUNTS_JSON||'{}')}catch{}
    return map[provider]?.[key]||null;
  }
  app.get('/health',(_req,res)=>res.json({ok:true,service:'sms-pilot-webhooks'}));
  app.post('/webhooks/twilio/:key', (req,res)=>{
    const token=accountSecret('twilio',req.params.key); if(!token)return res.sendStatus(404);
    const params=querystring.parse(req.body.toString('utf8'));
    if(!verifyTwilio(req,params,token))return res.sendStatus(403);
    const body=String(params.Body||''); const from=normalizeUsPhone(params.From); const sid=params.MessageSid||params.SmsSid||'';
    if(from&&isStopWord(body))store({provider:'Twilio',eventId:sid||`${from}:${Date.now()}`,type:'opt_out',phone:from,payload:{messageSid:sid,body}});
    if(sid&&params.MessageStatus)store({provider:'Twilio',eventId:`${sid}:${params.MessageStatus}`,type:'status',messageId:sid,status:mapStatus(params.MessageStatus),payload:params});
    res.type('text/xml').send('<Response/>');
  });
  app.post('/webhooks/telnyx/:key', async(req,res)=>{
    const key=accountSecret('telnyx',req.params.key); if(!key)return res.sendStatus(404);
    try{
      const event=await verifyTelnyx(req.body,req,key); const data=event.data||{}; const p=data.payload||{}; const type=data.event_type||'unknown';
      if(type==='message.received') {const from=normalizeUsPhone(p.from?.phone_number||p.from); const text=p.text||'';if(from&&isStopWord(text))store({provider:'Telnyx',eventId:data.id,type:'opt_out',phone:from,payload:event});}
      if(type==='message.finalized'||type==='message.sent'||type==='message.failed') {const id=p.id||data.id;const destination=Array.isArray(p.to)?p.to[0]:null;store({provider:'Telnyx',eventId:data.id||`${id}:${p.to?.[0]?.status}`,type:'status',messageId:id,status:mapStatus(destination?.status||type.split('.').pop()),payload:event});}
      res.sendStatus(200);
    }catch(e){res.status(403).json({error:'Invalid webhook signature'});}
  });
  app.post('/webhooks/plivo/:key',(req,res)=>{
    const token=accountSecret('plivo',req.params.key);if(!token)return res.sendStatus(404);
    if(!verifyPlivo(req,token))return res.sendStatus(403);
    const p=querystring.parse(req.body.toString('utf8'));const from=normalizeUsPhone(p.From);const uuid=p.MessageUUID||p.MessageUuid||'';const eventType=String(p.Event||p.Status||'');
    if(from&&p.Text&&isStopWord(p.Text))store({provider:'Plivo',eventId:uuid||`${from}:${Date.now()}`,type:'opt_out',phone:from,payload:p});
    if(uuid&&eventType)store({provider:'Plivo',eventId:`${uuid}:${eventType}`,type:'status',messageId:uuid,status:mapStatus(eventType),payload:p});
    res.sendStatus(200);
  });
  app.get('/api/events',(req,res)=>{
    if(!env.SYNC_TOKEN||req.get('authorization')!==`Bearer ${env.SYNC_TOKEN}`)return res.sendStatus(401);
    const after=Math.max(0,Number(req.query.after)||0);const rows=db.prepare('SELECT id,provider,event_type,phone,provider_message_id,campaign_id,message_id,status,raw_json,received_at FROM webhook_events WHERE id>? ORDER BY id LIMIT 1000').all(after);
    res.json({events:rows.map(x=>({...x,payload:JSON.parse(x.raw_json)})),cursor:rows.at(-1)?.id||after});
  });
  return app;
}
if(require.main===module){const port=Number(process.env.PORT||3000);if(!process.env.PUBLIC_BASE_URL||!process.env.SYNC_TOKEN||!process.env.WEBHOOK_ACCOUNTS_JSON)throw new Error('Set PUBLIC_BASE_URL, SYNC_TOKEN, and WEBHOOK_ACCOUNTS_JSON before starting.');createApp().listen(port,'0.0.0.0',()=>console.log(`SMS Pilot webhook service listening on ${port}`));}
module.exports={createApp,openDb};
