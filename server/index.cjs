'use strict';
const http=require('node:http'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),QR=require('qrcode');
const VERSION='0.6.0';
function createServer({publicOrigin=process.env.PUBLIC_ORIGIN||'https://car-os-backend.onrender.com',ttl=300000,sessionTtl=1800000,iceServers=[{urls:'stun:stun.cloudflare.com:3478'}],allowLoopback=false}={}){
 const rooms=new Map(),tokens=new Map(),limits=new Map();
 const secret=()=>crypto.randomBytes(24).toString('base64url');
 const remove=r=>{rooms.delete(r.code);tokens.delete(r.host);tokens.delete(r.guest);};
 const sweep=()=>{const now=Date.now();for(const r of rooms.values())if(r.expires<=now)remove(r);for(const [k,v] of limits)if(v.until<=now)limits.delete(k);};
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  const send=(status,data)=>{res.writeHead(status);res.end(JSON.stringify(data));};
  const localOrigin='http://127.0.0.1:'+server.address().port;
  const site=allowLoopback?localOrigin:publicOrigin;
  if(req.headers.origin&&req.headers.origin!==site)return send(403,{error:'origin'});
  sweep();
  try{
   const url=new URL(req.url,site),p=url.pathname;
   const staticFiles={'/':'index.html','/connect/':'index.html','/style.css':'style.css','/connection.js':'connection.js','/quality.js':'quality.js'};
   if(req.method==='GET'&&Object.hasOwn(staticFiles,p)){
    const f=staticFiles[p];res.setHeader('Content-Type',f.endsWith('.js')?'text/javascript; charset=utf-8':f.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8');return res.end(fs.readFileSync(path.join(__dirname,'public',f)));
   }
   if(p==='/health'&&req.method==='GET')return send(200,{ok:true,version:VERSION,relayConfigured:iceServers.some(s=>[s.urls].flat().some(u=>/^turns?:/.test(u)))});
   if(!['/rooms','/join','/signal','/candidate','/close'].includes(p))return send(404,{error:'route'});
   if(!['GET','POST'].includes(req.method))return send(405,{error:'method'});
   let body={};if(req.method==='POST'){
    if(!(req.headers['content-type']||'').startsWith('application/json'))return send(415,{error:'content type'});
    let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>120000)return send(413,{error:'size'});}
    body=JSON.parse(raw||'{}');if(!body||typeof body!=='object'||Array.isArray(body))return send(400,{error:'invalid request'});
   }
   if((p==='/rooms'||p==='/join')&&req.method==='POST'){
    const key=req.socket.remoteAddress||'unknown',now=Date.now(),limit=limits.get(key)||{count:0,until:now+60000};
    if(limits.size>=2000&&!limits.has(key))return send(429,{error:'capacity'});
    if(++limit.count>60)return send(429,{error:'rate'});limits.set(key,limit);
   }
   if(p==='/rooms'&&req.method==='POST'){
    if(rooms.size>=100)return send(429,{error:'capacity'});
    const code=crypto.randomBytes(16).toString('base64url'),host=secret(),r={code,host,guest:null,expires:Date.now()+ttl,generation:0,offer:null,answer:null,candidates:{host:[],guest:[]}};
    rooms.set(code,r);tokens.set(host,{r,role:'host'});
    const joinUrl=site+'/#join='+code;
    try{return send(201,{code,token:host,expires:r.expires,joinUrl,qr:await QR.toDataURL(joinUrl,{errorCorrectionLevel:'M',width:320,margin:4}),iceServers});}catch(e){remove(r);throw e;}
   }
   if(p==='/join'&&req.method==='POST'){
    const r=rooms.get(body.code);if(!r||r.guest)return send(404,{error:'unavailable'});
    r.guest=secret();tokens.set(r.guest,{r,role:'guest'});return send(200,{token:r.guest,expires:r.expires,iceServers});
   }
   const auth=tokens.get((req.headers.authorization||'').replace(/^Bearer /,''));if(!auth)return send(401,{error:'token'});
   const {r,role}=auth,other=role==='host'?'guest':'host';
   if(p==='/close'&&req.method==='POST'){remove(r);return send(200,{ok:true});}
   if(p==='/signal'&&req.method==='GET')return send(200,{offer:r.offer,answer:r.answer,joined:!!r.guest,generation:r.generation,expires:r.expires,candidates:r.candidates[other]});
   if(p==='/signal'&&req.method==='POST'){
    const type=role==='host'?'offer':'answer';
    const generation=body.generation??0;
    if(body.type!==type||typeof body.sdp!=='string'||!body.sdp.startsWith('v=0')||body.sdp.length>100000||!Number.isSafeInteger(generation))return send(400,{error:'invalid signal'});
    // Only the host can advance one generation at a time. Never mix old ICE and SDP.
    if(role==='host'&&generation===r.generation+1&&r.answer&&generation<=3){
     r.generation=generation;r.offer=null;r.answer=null;r.candidates={host:[],guest:[]};
    }
    if(generation!==r.generation||(type==='answer'&&!r.offer))return send(409,{error:'generation'});
    if(r[type])return send(r[type].sdp===body.sdp?200:409,r[type].sdp===body.sdp?{ok:true}:{error:'signal exists'});
    r[type]={type,sdp:body.sdp};
    if(type==='answer'&&generation===0)r.expires=Date.now()+sessionTtl;
    return send(200,{ok:true,generation:r.generation,expires:r.expires});
   }
   if(p==='/candidate'&&req.method==='POST'){
    if((body.generation??0)!==r.generation)return send(409,{error:'generation'});
    const c=body.candidate;if(!c||typeof c.candidate!=='string'||!c.candidate.startsWith('candidate:')||c.candidate.length>2048||(typeof c.sdpMid!=='string'&&!Number.isInteger(c.sdpMLineIndex)))return send(400,{error:'invalid candidate'});
    const clean={candidate:c.candidate,sdpMid:typeof c.sdpMid==='string'?c.sdpMid.slice(0,64):null,sdpMLineIndex:Number.isInteger(c.sdpMLineIndex)?c.sdpMLineIndex:null};
    const list=r.candidates[role];if(list.some(v=>JSON.stringify(v)===JSON.stringify(clean)))return send(200,{ok:true});
    if(list.length>=64)return send(429,{error:'candidate limit'});list.push(clean);return send(200,{ok:true});
   }
   return send(404,{error:'route'});
  }catch(e){if(!res.headersSent)return send(400,{error:'invalid request'});res.end();}
 });
 server.requestTimeout=20000;server.headersTimeout=10000;return server;
}
if(require.main===module)createServer().listen(Number(process.env.PORT||8080),'0.0.0.0');
module.exports={createServer,VERSION};
