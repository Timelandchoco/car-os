(()=>{'use strict';
const $=id=>document.getElementById(id),code=new URLSearchParams(location.hash.slice(1)).get('join');
if(location.hash)history.replaceState(null,'',location.pathname+location.search);
// A second QR opened in the same tab is fragment-only navigation. Reload to
// initialise the new one-time pairing code instead of reusing the closed session.
window.addEventListener('hashchange',()=>{const next=new URLSearchParams(location.hash.slice(1)).get('join');if(/^[A-Za-z0-9_-]{22}$/.test(next||''))location.reload();});
const guest=/^[A-Za-z0-9_-]{22}$/.test(code||'');
let active=null,serial=0;
function show(id,v){$(id).hidden=!v;}
function status(s){$('status').textContent=s;}
function diag(s){$('diagnostics').textContent=s;}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function current(s){return active===s&&!s.cancelled;}
function uiIdle(){show('start',!guest);show('phone',guest);show('pair',false);show('tools',false);show('remote',false);show('retry',false);$('host').disabled=false;$('join').disabled=false;$('headline').textContent=guest?'Подключение к Tesla':'Подключи телефон';$('quality').textContent='';}
function stopLocal(s){s.cancelled=true;s.abort.abort();clearInterval(s.ticker);clearInterval(s.adapt);clearTimeout(s.deadline);clearTimeout(s.disconnectTimer);if(s.stream)s.stream.getTracks().forEach(t=>t.stop());if(s.pc)s.pc.close();$('remote').srcObject=null;$('qr').removeAttribute('src');}
async function closeRemote(s){if(!s.token)return;try{await fetch('/close',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+s.token},body:'{}',keepalive:true});}catch(e){}}
function cancel(){const s=active;active=null;if(s){try{if(s.channel?.readyState==='open')s.channel.send('close');}catch(e){}stopLocal(s);void closeRemote(s);}uiIdle();status('Отключено. '+(guest?'Для новой сессии сканируй новый QR.':'Можно подключить телефон снова.'));if(guest)$('join').disabled=true;diag('Сессия закрыта');}
function fail(s,message){if(!current(s))return;active=null;stopLocal(s);void closeRemote(s);uiIdle();show('tools',true);show('retry',!guest);if(guest)$('join').disabled=true;status(message+(guest?' Сканируй новый QR на Tesla.':' Нажми «Повторить».'));diag('Соединение завершено: '+(s.phase||'инициализация'));}
async function api(s,p,body){if(!current(s))throw Error('cancelled');let last;
 for(let attempt=0;attempt<(body===undefined?3:1);attempt++){
  const ctrl=new AbortController(),abort=()=>ctrl.abort();s.abort.signal.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,65000);
  try{const resp=await fetch(p,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(s.token?{Authorization:'Bearer '+s.token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:ctrl.signal,cache:'no-store'});
   if(!resp.ok){last=Error('HTTP '+resp.status);if(resp.status<500)throw Object.assign(last,{permanent:true});throw last;}
   return await resp.json();
  }catch(e){last=e;if(e.permanent||!current(s))throw e;}finally{clearTimeout(timer);s.abort.signal.removeEventListener('abort',abort);}
  await wait(500*(attempt+1));
 }
 throw last||Error('network');
}
function createPeer(s,iceServers){const p=s.pc=new RTCPeerConnection({iceServers});
 p.onicecandidate=e=>{if(e.candidate&&current(s)){s.pending.push({generation:s.generation,candidate:e.candidate.toJSON()});s.count++;diag('ICE: '+s.count+' локальных кандидатов; '+p.iceConnectionState);}};
 p.oniceconnectionstatechange=()=>{if(current(s))diag('ICE: '+s.count+' локальных кандидатов; '+p.iceConnectionState);};
 p.onconnectionstatechange=()=>{if(!current(s))return;
  if(p.connectionState==='connected'){const recovered=s.phase==='connected'||s.phase==='restarting';s.phase='connected';s.restartRequested=false;clearTimeout(s.deadline);clearTimeout(s.disconnectTimer);s.disconnectTimer=null;status(s.role==='host'?(recovered?'Связь восстановлена':'Телефон подключён. Ожидаем видео…'):'Тестовая трансляция запущена');show('pair',false);if(s.role==='guest')adapt(s);}
  if(p.connectionState==='disconnected'||p.connectionState==='failed'){
   status('Связь прервана. Восстанавливаем…');
   if(!s.disconnectTimer)s.disconnectTimer=setTimeout(()=>{if(current(s)&&p.connectionState!=='connected')fail(s,'Связь потеряна.');},30000);
   if(s.role==='host'&&s.phase==='connected'&&s.generation<3)s.restartRequested=true;
   else if(s.phase!=='connected'&&s.phase!=='restarting'&&p.connectionState==='failed')fail(s,'Не удалось установить прямое соединение. Проверь общую Wi-Fi сеть.');
  }
 };
 function bind(c){s.channel=c;c.onopen=()=>{if(current(s)&&s.role==='host')c.send('ping');};c.onclose=()=>{if(current(s)&&s.phase==='connected')fail(s,'Второе устройство отключилось.');};c.onmessage=e=>{if(e.data==='close'){if(current(s))fail(s,'Второе устройство отключилось.');}else if(e.data==='ping'&&c.readyState==='open')c.send('pong');else if(e.data==='pong'&&current(s))s.pong=true;};}
 p.ondatachannel=e=>bind(e.channel);
 if(s.role==='host'){bind(p.createDataChannel('car-os'));p.addTransceiver('video',{direction:'recvonly'});p.ontrack=e=>{if(!current(s))return;const v=$('remote');v.srcObject=e.streams[0]||new MediaStream([e.track]);show('remote',true);v.play().catch(()=>status('Нажми на видео для запуска'));};}
 return p;
}
$('remote').onclick=()=>$('remote').play().catch(()=>{});
$('remote').onplaying=()=>{if(active&&active.role==='host'){status('Трансляция работает');$('quality').textContent='Видео '+$('remote').videoWidth+' × '+$('remote').videoHeight;}};
function pattern(s){const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=720;const ctx=canvas.getContext('2d');if(!ctx||!canvas.captureStream)throw Error('canvas unsupported');let n=0;function draw(){ctx.fillStyle='#101820';ctx.fillRect(0,0,1280,720);ctx.fillStyle='#c9f77c';ctx.fillRect((n++*14)%1100,280,180,140);ctx.font='48px sans-serif';ctx.fillText('CAR OS · 720p TEST',50,100);ctx.fillText(String(n),50,650);}draw();s.stream=canvas.captureStream(30);s.ticker=setInterval(draw,1000/30);return s.stream.getVideoTracks()[0];}
async function setProfile(s,level){const sender=s.sender,params=sender.getParameters();if(!params.encodings||!params.encodings.length)return;const p=CarQuality.profiles[level];Object.assign(params.encodings[0],{scaleResolutionDownBy:p.scaleResolutionDownBy,maxBitrate:p.maxBitrate,maxFramerate:p.maxFramerate});await sender.setParameters(params);s.level=level;$('quality').textContent='Цель: '+p.height+'p';}
function adapt(s){if(s.adapt||!s.sender)return;let good=0,busy=false;s.level=0;setProfile(s,0).catch(()=>{$('quality').textContent='Автокачество браузера';});s.adapt=setInterval(async()=>{if(!current(s)||busy)return;busy=true;try{const stats=await s.pc.getStats();let pair,remote;stats.forEach(x=>{if(x.type==='candidate-pair'&&x.state==='succeeded'&&x.nominated)pair=x;if(x.type==='remote-inbound-rtp'&&x.kind==='video')remote=x;});const q=CarQuality.nextQuality(s.level,good,{rtt:pair?.currentRoundTripTime,loss:remote?.fractionLost});good=q.good;if(q.level!==s.level&&current(s))await setProfile(s,q.level);}catch(e){}finally{busy=false;}},3000);}
async function flush(s){while(current(s)&&s.pending.length){const entry=s.pending.shift();if(entry.generation!==s.generation)continue;try{await api(s,'/candidate',entry);}catch(e){if(e.message!=='HTTP 409')throw e;}}}
async function restartHost(s){
 const p=s.pc;s.restartRequested=false;if(s.generation>=3||!p.remoteDescription||p.signalingState!=='stable')return;
 s.phase='restarting';s.generation++;s.offset=0;s.pending=[];status('Восстанавливаем ICE…');
 await p.setLocalDescription(await p.createOffer({iceRestart:true}));
 if(!current(s))return;
 await api(s,'/signal',{type:'offer',generation:s.generation,sdp:p.localDescription.sdp});
}
async function poll(s){while(current(s)){
 if(Date.now()>=s.expires){if(s.pc.connectionState==='connected')return;throw Error('expired');}
 if(s.role==='host'&&s.restartRequested)await restartHost(s);
 const data=await api(s,'/signal');
 if(!current(s))return;
 s.expires=data.expires||s.expires;
 const p=s.pc;
 if(s.role==='guest'&&data.offer&&(!p.remoteDescription||data.generation>s.generation)){
  const initial=!p.remoteDescription;s.phase=initial?'answer':'restarting';s.generation=data.generation;s.pending=[];s.offset=0;
  await p.setRemoteDescription(data.offer);if(!current(s))return;
  if(initial){const tr=p.getTransceivers().find(t=>t.receiver.track.kind==='video');if(!tr)throw Error('video unavailable');await tr.sender.replaceTrack(pattern(s));s.sender=tr.sender;tr.direction='sendonly';}
  await p.setLocalDescription(await p.createAnswer());if(!current(s))return;
  const reply=await api(s,'/signal',{type:'answer',generation:s.generation,sdp:p.localDescription.sdp});s.expires=reply.expires||s.expires;status(initial?'Соединяем с Tesla…':'Восстанавливаем ICE…');
 }
 if(s.role==='host'&&data.answer&&data.generation===s.generation&&p.signalingState==='have-local-offer'){if(s.generation===0)s.phase='answer';await p.setRemoteDescription(data.answer);}
 if(p.remoteDescription&&data.generation===s.generation&&p.signalingState==='stable'){const candidates=data.candidates||[];while(s.offset<candidates.length){await p.addIceCandidate(candidates[s.offset++]);}}
 await flush(s);
 await wait(900);
 }}
async function start(role){if(active)return;const s={id:++serial,role,abort:new AbortController(),pending:[],offset:0,count:0,generation:0,restartRequested:false,phase:'server',cancelled:false};active=s;
 show('tools',true);show('retry',false);$('host').disabled=true;$('join').disabled=true;status('Подключаемся к серверу…');
 try{const data=await api(s,role==='host'?'/rooms':'/join',role==='host'?{}:{code});s.token=data.token;if(!current(s)){void closeRemote(s);return;}s.expires=data.expires;s.phase='ice';const p=createPeer(s,data.iceServers||[]);
  if(role==='host'){await p.setLocalDescription(await p.createOffer());if(!current(s))return;await api(s,'/signal',{type:'offer',sdp:p.localDescription.sdp});if(!current(s))return;$('qr').src=data.qr;show('pair',true);show('start',false);status('Сканируй QR-код камерой iPhone');}
  else{show('phone',false);status('Соединяем с Tesla…');}
  s.deadline=setTimeout(()=>{if(current(s)&&s.pc.connectionState!=='connected')fail(s,'Истекло время подключения.');},Math.max(0,s.expires-Date.now()));
  await poll(s);
 }catch(e){if(current(s)){if(s.phase==='connected'&&e.message==='HTTP 401'&&Date.now()>=s.expires)return;fail(s,s.phase==='connected'?'Сессия завершена или связь с сервером потеряна.':'Не удалось подключиться.');}}
}
window.addEventListener('online',()=>{if(active?.role==='host'&&active.phase==='connected'&&active.generation<3)active.restartRequested=true;});
$('host').onclick=()=>start('host');$('join').onclick=()=>start('guest');$('cancel').onclick=cancel;$('retry').onclick=()=>{if(!guest)start('host');};window.addEventListener('pagehide',()=>{if(active)cancel();});uiIdle();if(guest)status('Телефон готов. Нажми кнопку для тестовой трансляции.');
})();
