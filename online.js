// لعبة البوستر أونلاين: غرفة 3 أشخاص، اتصال مباشر بين الجوالات (PeerJS/WebRTC)
// صاحب الغرفة هو المرجع: يوزع البطاقات سرًا لكل لاعب، يدير الوقت والتصويت.
// الكلمة وهوية البوستر لا تُبث للكل إلا في النتيجة.
(function(){
const $=id=>document.getElementById(id);
const PREFIX='booster-husam-room-';
let peer=null,myId=null,myName='',isHost=false,roomCode='',duration=120;
let conns={};           // host: peerId -> data conn
let hostConn=null;      // guest: conn to host
let players=[];         // [{id,name,host}]
let phase='lobby';      // lobby|pick|discuss|investigate|vote|result
// التحقيق آخر اللعبة: نقاش مفتوح طول الوقت أولًا، وبس يخلص الوقت بيبدأ التحقيق بالأدوار، وبعده التصويت. ما في كشف/تصويت بأول اللعبة.
let taken={};           // cardIndex -> playerId
let myCard=null;        // {booster,word} private
let seenReady=new Set();
let votes={};           // voterId -> targetId (host only full; guests get count)
let voteCount=0,myVote=null;
let result=null;
let pickTurn=0,invTurn=0; // نظام أدوار صارم: اختيار البطاقات والتحقيق بالترتيب
let endsAt=0,timerInt=null;
// host secret state
let secretWord='',boosterCard=-1,cardOwner={};
let micStream=null,muted=false,calls={},calledPeers=new Set(),callsWithMic=new Set(),audioCtx=null;
const PEER_CFG={debug:0,config:{iceTransportPolicy:'all',iceServers:[
 {urls:'stun:stun.l.google.com:19302'},{urls:'stun:stun1.l.google.com:19302'},
 {urls:'stun:stun2.l.google.com:19302'},{urls:'stun:stun.cloudflare.com:3478'},
 {urls:'turn:openrelay.metered.ca:80',username:'openrelayproject',credential:'openrelayproject'},
 {urls:'turn:openrelay.metered.ca:443',username:'openrelayproject',credential:'openrelayproject'},
 {urls:'turn:openrelay.metered.ca:443?transport=tcp',username:'openrelayproject',credential:'openrelayproject'}
]}};
// تنظيف رمز الغرفة: لصق الرمز مع مسافة/سطر/نص حوله كان يأكل الحرف السادس
// بسبب maxlength. نشيل كل شي مش حرف/رقم وناخد أول 6.
function cleanCode(v){return String(v||'').replace(/[٠-٩]/g,d=>'٠١٢٣٤٥٦٧٨٩'.indexOf(d)).toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6);}
$('joinCode').addEventListener('input',e=>{const c=cleanCode(e.target.value);if(e.target.value!==c)e.target.value=c;});
$('joinCode').addEventListener('paste',e=>{e.preventDefault();const t=(e.clipboardData||window.clipboardData).getData('text');e.target.value=cleanCode(t);err('');});
function unlockAudio(){try{audioCtx=audioCtx||new (window.AudioContext||window.webkitAudioContext)();if(audioCtx.state==='suspended')audioCtx.resume();}catch(e){} playAudios();}
function playAudios(){document.querySelectorAll('audio[id^="aud-"]').forEach(a=>{a.muted=false;a.volume=1;const pr=a.play();if(pr)pr.catch(()=>{});});}
document.addEventListener('pointerdown',unlockAudio);
setInterval(()=>{playAudios();voiceMesh();},3000);

$('myName').value=localStorage.getItem('cg-name')||'';

function setMode(on){
  $('tabOn').classList.toggle('on',on);$('tabOff').classList.toggle('on',!on);
  if(on){['setup','play','guess','result'].forEach(s=>$(s).classList.add('hide'));$('onlineHome').classList.remove('hide');}
  else{$('onlineHome').classList.add('hide');$('onlineRoom').classList.add('hide');show('setup');}
  $('subtitle').textContent=on?'العب مع أصحابك عن طريق النت واحكوا بالمايك':'كل اللاعبين نفس الشيء، إلا بوستر واحد ما عنده كلمة وبيمثل إنه عارف';
}
$('tabOn').onclick=()=>setMode(true);
$('tabOff').onclick=()=>setMode(false);

function err(m){$('onlineErr').textContent=m||'';}
function genCode(){const c='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';let s='';for(let i=0;i<6;i++)s+=c[Math.floor(Math.random()*c.length)];return s;}
function nameOrErr(){myName=$('myName').value.trim();if(!myName){err('اكتب اسمك أول');return false;}localStorage.setItem('cg-name',myName);err('');return true;}

async function ensureMic(){
  if(micStream)return true;
  try{micStream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});
    $('micHint').textContent='احكوا مع بعض بالمايك';return true;}
  catch(e){$('micHint').textContent='المايك مش مسموح، فعّله من إعدادات المتصفح عشان تحكوا';return false;}
}
function micAllowed(){
  if(phase!=='investigate')return true; // النقاش/الانتظار/التصويت/النتيجة: الكل يحكي
  const inv=players[invTurn],tgt=players[(invTurn+1)%players.length];
  return !!inv&&!!tgt&&(myId===inv.id||myId===tgt.id); // التحقيق: المحقق ومن يحقق معه بس
}
function applyMicGate(){
  if(micStream)micStream.getAudioTracks().forEach(t=>t.enabled=!muted&&micAllowed());
  const b=$('muteBtn');if(!b)return;
  b.textContent=!micAllowed()?'🔇 المايك مسكّر (مش دورك)':(muted?'🔇 المايك مسكّر':'🎤 المايك شغال');
}
$('muteBtn').onclick=async()=>{unlockAudio();
  if(!micStream){if(await ensureMic()){voiceMesh();playAudios();applyMicGate();}return;}
  muted=!muted;applyMicGate();
};
function attachAudio(call){
  call.on('stream',st=>{
    let a=document.getElementById('aud-'+call.peer);
    if(!a){a=document.createElement('audio');a.id='aud-'+call.peer;a.autoplay=true;a.playsInline=true;document.body.appendChild(a);}
    a.srcObject=st;a.muted=false;a.volume=1;const pr=a.play();if(pr)pr.catch(()=>setTimeout(playAudios,500));
  });
  const drop=()=>{const a=document.getElementById('aud-'+call.peer);if(a)a.remove();delete calls[call.peer];calledPeers.delete(call.peer);callsWithMic.delete(call.peer);};
  call.on('close',drop);call.on('error',drop);
}
async function voiceMesh(){
  if(!peer||!myId)return;
  await ensureMic();if(!micStream)return;
  players.forEach(p=>{
    if(p.id===myId)return;
    const existing=calls[p.id];
    if(existing&&callsWithMic.has(p.id))return;
    if(existing&&!callsWithMic.has(p.id)){try{existing.close();}catch(e){}delete calls[p.id];calledPeers.delete(p.id);}
    if(calledPeers.has(p.id))return;
    if(myId<p.id||existing){ // one side initiates; re-call if previous had no mic
      calledPeers.add(p.id);
      const call=peer.call(p.id,micStream);
      if(call){calls[p.id]=call;callsWithMic.add(p.id);attachAudio(call);}
      else calledPeers.delete(p.id);
    }
  });
}

function publicState(){
  return {t:'state',players,phase,taken,pickTurn,invTurn,voteCount:Object.keys(votes).length||voteCount,
    endsAt,duration,result:phase==='result'?result:null,seen:[...seenReady]};
}
function broadcast(){const m=publicState();Object.values(conns).forEach(c=>{try{c.send(m)}catch(e){}});renderRoom();}
function sendHost(m){if(isHost)handleHostMsg(myId,m);else if(hostConn)hostConn.send(m);}

function enterRoom(){
  $('onlineHome').classList.add('hide');$('onlineRoom').classList.remove('hide');
  $('roomCode').textContent=roomCode;
  $('roomDur').textContent='وقت النقاش '+(duration>=60?(duration/60)+' دقيقة':duration+' ثانية');
  ensureMic().then(voiceMesh);renderRoom();
}
$('copyCode').onclick=()=>{navigator.clipboard&&navigator.clipboard.writeText(roomCode);$('copyCode').textContent='اننسخ ✓';setTimeout(()=>$('copyCode').textContent='نسخ الرمز',1500);};
$('leaveRoom').onclick=()=>location.reload();

function answerCall(call){
  calls[call.peer]=call;calledPeers.add(call.peer);
  if(micStream){callsWithMic.add(call.peer);call.answer(micStream);}
  else{call.answer(undefined);ensureMic().then(ok=>{if(ok)voiceMesh();});}
  attachAudio(call);playAudios();
}
// ---------- host ----------
let creating=false;
$('createRoom').onclick=()=>{unlockAudio();ensureMic();
  if(creating)return;
  if(!nameOrErr())return;
  if(!window.Peer){err('ما تحمّلت مكتبة الاتصال، حدّث الصفحة وحاول مرة ثانية');return;}
  creating=true;$('createRoom').disabled=true;err('عم ننشئ الغرفة…');
  duration=+$('durSel').value;isHost=true;roomCode=genCode();
  let tries=0;
  const attempt=()=>{
    tries++;
    peer=new Peer(PREFIX+roomCode.toLowerCase(),PEER_CFG);
    const failTimer=setTimeout(()=>{if(!myId){try{peer.destroy();}catch(e){} if(tries<4){err('الاتصال بطيء، عم نحاول مرة ثانية ('+tries+'/4)…');attempt();}else{creating=false;$('createRoom').disabled=false;err('مشكلة بالاتصال، تأكد من النت وحاول مرة ثانية');}}},12000);
    peer.on('open',id=>{clearTimeout(failTimer);myId=id;players=[{id,name:myName,host:true}];phase='lobby';err('');enterRoom();});
    peer.on('disconnected',()=>{try{peer.reconnect();}catch(e){}});
    peer.on('connection',conn=>{
      conns[conn.peer]=conn; // سجّل فورًا: رسالة join ممكن توصل قبل حدث open عند المضيف
      conn.on('open',()=>{
        if(players.length>=3&&!players.find(p=>p.id===conn.peer)){conn.send({t:'full'});setTimeout(()=>conn.close(),300);return;}
        try{conn.send(publicState());}catch(e){}
      });
      conn.on('data',m=>handleHostMsg(conn.peer,m));
      conn.on('close',()=>{delete conns[conn.peer];players=players.filter(p=>p.id!==conn.peer);broadcast();});
    });
    peer.on('call',call=>answerCall(call));
    peer.on('error',e=>{
      if(myId)return; // خطأ بعد ما اشتغلت الغرفة ما بيوقف اللعبة
      clearTimeout(failTimer);
      if(e.type==='unavailable-id'){roomCode=genCode();try{peer.destroy();}catch(x){}attempt();}
      else if(tries<4){try{peer.destroy();}catch(x){}err('عم نحاول مرة ثانية ('+tries+'/4)…');setTimeout(attempt,1200);}
      else{creating=false;$('createRoom').disabled=false;err('مشكلة بالاتصال، تأكد من النت وحاول مرة ثانية');}
    });
  };
  attempt();
};

function handleHostMsg(from,m){
  if(!m||!m.t)return;
  if(m.t==='join'){
    if(players.length>=3&&!players.find(p=>p.id===from))return;
    if(!players.find(p=>p.id===from))players.push({id:from,name:String(m.name||'لاعب').slice(0,20),host:false});
    broadcast();
    if(conns[from]){try{conns[from].send(publicState());}catch(e){}} // تأكيد وصول الحالة للمنضم نفسه
    voiceMesh();return;
  }
  if(m.t==='start'&&from===myId&&players.length===3){
    secretWord=drawWord();boosterCard=Math.floor(Math.random()*3);
    taken={};cardOwner={};seenReady=new Set();votes={};result=null;myCard=null;myVote=null;pickTurn=0;invTurn=0;
    phase='pick';broadcast();return;
  }
  if(m.t==='pick'&&phase==='pick'){
    const i=m.card;
    if(!players[pickTurn]||players[pickTurn].id!==from)return; // بس صاحب الدور يدعس بطاقته
    if(taken[i]!==undefined||Object.values(taken).includes(from))return;
    taken[i]=from;cardOwner[from]=i;pickTurn++;
    const card={booster:i===boosterCard,word:i===boosterCard?null:secretWord};
    if(from===myId){myCard=card;renderRoom();}
    else if(conns[from])conns[from].send({t:'card',card});
    broadcast();return;
  }
  if(m.t==='seen'&&phase==='pick'){
    seenReady.add(from);
    if(seenReady.size>=3){phase='discuss';invTurn=0;endsAt=Date.now()+duration*1000;startTimer();} // نقاش مفتوح أولًا، التحقيق بعد ما يخلص الوقت
    broadcast();return;
  }
  if(m.t==='endInv'&&phase==='investigate'){
    if(!players[invTurn]||players[invTurn].id!==from)return; // بس المحقق ينهي تحقيقه
    invTurn++;
    if(invTurn>=players.length){phase='vote';}
    broadcast();return;
  }
  if(m.t==='endDiscuss'&&from===myId&&phase==='discuss'){phase='investigate';invTurn=0;broadcast();return;} // نهاية النقاش = بداية التحقيق، مش تصويت
  if(m.t==='vote'&&phase==='vote'){
    if(m.target===from||!players.find(p=>p.id===m.target))return;
    votes[from]=m.target;
    if(Object.keys(votes).length>=3){
      const boosterPlayer=players.find(p=>cardOwner[p.id]===boosterCard);
      const tally={};Object.values(votes).forEach(v=>tally[v]=(tally[v]||0)+1);
      const max=Math.max(...Object.values(tally));
      const accused=Object.keys(tally).filter(k=>tally[k]===max);
      result={boosterId:boosterPlayer.id,boosterName:boosterPlayer.name,word:secretWord,
        votes:players.map(p=>({voter:p.name,target:(players.find(x=>x.id===votes[p.id])||{}).name||''})),
        caught:accused.length===1&&accused[0]===boosterPlayer.id};
      phase='result';
    }
    broadcast();return;
  }
  if(m.t==='again'&&from===myId&&phase==='result'){phase='lobby';taken={};seenReady=new Set();votes={};result=null;myCard=null;myVote=null;pickTurn=0;invTurn=0;broadcast();return;}
}
function startTimer(){
  clearInterval(timerInt);
  timerInt=setInterval(()=>{
    if(phase!=='discuss'){clearInterval(timerInt);return;}
    renderTimer();
    if(isHost&&Date.now()>=endsAt){clearInterval(timerInt);phase='investigate';invTurn=0;broadcast();} // خلص الوقت: هسا التحقيق
  },250);
}
function renderTimer(){
  const el=$('timerBig');if(!el)return;
  const left=Math.max(0,Math.ceil((endsAt-Date.now())/1000));
  el.textContent=Math.floor(left/60)+':'+String(left%60).padStart(2,'0');
}

// ---------- guest ----------
let joining=false;
$('joinRoom').onclick=()=>{unlockAudio();ensureMic();
  if(joining)return;
  if(!nameOrErr())return;
  roomCode=cleanCode($('joinCode').value);$('joinCode').value=roomCode;
  if(roomCode.length!==6){err('حط رمز الغرفة من 6 حروف/أرقام');return;}
  if(!window.Peer){err('ما تحمّلت مكتبة الاتصال، حدّث الصفحة وحاول مرة ثانية');return;}
  joining=true;$('joinRoom').disabled=true;err('عم نتصل بالغرفة…');
  isHost=false;
  let tries=0,done=false;
  const giveUp=msg=>{if(done)return;done=true;joining=false;$('joinRoom').disabled=false;err(msg);try{peer&&peer.destroy();}catch(e){}};
  const attempt=()=>{
    if(done)return;
    tries++;
    peer=new Peer(undefined,PEER_CFG);
    let opened=false;
    const failTimer=setTimeout(()=>{if(!opened&&!done){try{peer.destroy();}catch(e){}
      if(tries<5){err('لسا عم نتصل… محاولة '+tries+' من 5');attempt();}
      else giveUp('ما قدرنا نوصل للغرفة. تأكد من الرمز وإن صاحب الغرفة فاتحها، وحاول مرة ثانية');}},12000);
    peer.on('open',id=>{
      myId=id;
      hostConn=peer.connect(PREFIX+roomCode.toLowerCase(),{reliable:true});
      hostConn.on('open',()=>{opened=true;clearTimeout(failTimer);hostConn.send({t:'join',name:myName});});
      hostConn.on('data',m=>{
        if(m.t==='full'){giveUp('الغرفة مليانة، 3 أشخاص بس');return;}
        if(m.t==='card'){myCard=m.card;renderRoom();return;}
        if(m.t==='state'){
          done=true;joining=false;err('');
          const first=players.length===0;
          players=m.players;phase=m.phase;taken=m.taken||{};pickTurn=m.pickTurn||0;invTurn=m.invTurn||0;voteCount=m.voteCount||0;
          endsAt=m.endsAt||0;duration=m.duration||duration;result=m.result;
          seenReady=new Set(m.seen||[]);
          if(phase==='lobby'){myCard=null;myVote=null;}
          if(first)enterRoom();else renderRoom();
          if(phase==='discuss')startTimer();
          voiceMesh();
        }
      });
      hostConn.on('close',()=>{if(opened&&players.length)alert('انقطع الاتصال بصاحب الغرفة');});
      hostConn.on('error',()=>{});
    });
    peer.on('disconnected',()=>{try{peer.reconnect();}catch(e){}});
    peer.on('call',call=>answerCall(call));
    peer.on('error',e=>{
      if(done||opened)return;
      clearTimeout(failTimer);
      try{peer.destroy();}catch(x){}
      if(tries<5){err('لسا عم نتصل… محاولة '+tries+' من 5');setTimeout(attempt,1200);}
      else giveUp(e.type==='peer-unavailable'?'ما لقينا الغرفة، تأكد من الرمز وإن صاحبها فاتحها':'مشكلة بالاتصال، تأكد من النت وحاول مرة ثانية');
    });
  };
  attempt();
};

// ---------- render ----------
function esc(s){return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));}
function renderRoom(){
  if($('onlineRoom').classList.contains('hide'))return;
  applyMicGate();
  $('pcount').textContent='('+players.length+'/3)';
  $('plist').innerHTML=players.map(p=>'<div class="prow"><span>'+esc(p.name)+(p.id===myId?' (انت)':'')+(p.host?' 👑':'')+'</span><span>'+(phase==='vote'?(p.id===myId?(myVote?'صوّتّ ✓':''):''):'')+'</span></div>').join('')
    +(players.length<3?'<div class="prow" style="opacity:.6"><span>بانتظار لاعب…</span><span>'+players.length+'/3</span></div>':'');
  const box=$('phaseBox');
  if(phase==='lobby'){
    box.innerHTML='<h2>غرفة الانتظار</h2><p class="hint">'+(players.length<3?'استنوا يكتملوا 3 أشخاص، واحكوا بالمايك على ما يوصلوا':'اكتملتوا! '+(isHost?'اكبس ابدأ':'استنى صاحب الغرفة يبدأ'))+'</p>'
      +(isHost?'<button class="bigbtn btn-primary" id="startOnline" '+(players.length<3?'disabled style="opacity:.5"':'')+'>ابدأ اللعبة</button>':'');
    const b=$('startOnline');if(b)b.onclick=()=>sendHost({t:'start'});
  }
  else if(phase==='pick'){
    const mine=Object.values(taken).includes(myId);
    const turnP=players[pickTurn];const myTurn=!!turnP&&turnP.id===myId&&!mine;
    let h='<h2>'+(turnP?'دور '+esc(turnP.name)+' يفتح بطاقته':'خلص اختيار البطاقات')+'</h2><p class="hint">'+(myTurn?'دورك انت، ادعس بطاقتك':(turnP?'استنى دورك، ما بتقدر تدعس أي بطاقة هسا':'كل واحد شاف بطاقته'))+' — بطاقتك بتظهر إلك بس</p><div class="grid" style="grid-template-columns:repeat(3,1fr)">';
    for(let i=0;i<3;i++){
      const owner=taken[i];const ownerName=owner?(players.find(p=>p.id===owner)||{}).name:'';
      h+='<div class="scene"><div class="inner" data-card="'+i+'"><div class="face cover'+(owner?' taken':'')+'" style="background:linear-gradient(155deg,#9d7bff,#5a35e8)"><div class="num">'+(i+1)+'</div><div class="medal">◆</div><div class="tag">'+(owner?esc(ownerName):'مغطاة')+'</div></div></div></div>';
    }
    h+='</div>';
    if(myCard){
      h+=myCard.booster?'<div class="myCard boost">؟<br>انت البوستر!<br><span style="font-size:16px">ما عندك كلمة، مثّل إنك عارف</span></div>'
        :'<div class="myCard">الإشي هو<br>'+esc(myCard.word)+'</div>';
      if(!seenReady.has(myId))h+='<button class="bigbtn btn-primary" id="seenBtn" style="margin-top:12px">فهمت، جاهز</button>';
      else h+='<p class="hint" style="text-align:center">جاهز ✓ بانتظار الباقي ('+seenReady.size+'/3)</p>';
    }else if(mine)h+='<p class="hint" style="text-align:center">عم توصلك بطاقتك…</p>';
    box.innerHTML=h;
    box.querySelectorAll('[data-card]').forEach(el=>{el.style.opacity=myTurn?'1':'.55';el.onclick=()=>{if(myTurn)sendHost({t:'pick',card:+el.dataset.card});};});
    const sb=$('seenBtn');if(sb)sb.onclick=()=>sendHost({t:'seen'});
  }
  else if(phase==='discuss'){
    box.innerHTML='<h2 style="text-align:center">النقاش</h2><p class="hint" style="text-align:center">احكوا كلكم بالمايك عن الإشي بدون ما تقولوا اسمه<br>التحقيق بالدور بيجي آخر الوقت، وبعده التصويت</p><div class="timerBig" id="timerBig">--:--</div>'
      +(isHost?'<button class="glassbtn" id="endDiscuss" style="width:100%;margin-top:8px">خلصنا نقاش، للتحقيق</button>':'');
    renderTimer();
    const b=$('endDiscuss');if(b)b.onclick=()=>sendHost({t:'endDiscuss'});
  }
  else if(phase==='investigate'){
    const inv=players[invTurn],tgt=players[(invTurn+1)%players.length];
    const iAmInv=!!inv&&inv.id===myId;
    box.innerHTML='<h2 style="text-align:center">التحقيق بالدور</h2><p class="hint" style="text-align:center">'
      +(inv&&tgt?esc(inv.name)+' بيحقق مع '+esc(tgt.name):'')+'<br>'
      +(micAllowed()?'المايك مفتوح إلكم انتو الاثنين بس':'المايك مسكّر عندك، اسمع بس لحد ما يجي دورك')
      +'<br>احكوا عن الإشي بدون ما تقولوا اسمه</p>'
      +(iAmInv?'<button class="bigbtn btn-primary" id="endInv" style="width:100%">خلص تحقيق</button>':'<p class="hint" style="text-align:center">بعد ما تخلص التحقيقات بيجي التصويت</p>');
    const ei=$('endInv');if(ei)ei.onclick=()=>sendHost({t:'endInv'});
  }
  else if(phase==='vote'){
    const vc=isHost?Object.keys(votes).length:voteCount;
    box.innerHTML='<h2>صوّت: مين البوستر؟</h2><p class="hint">صوّت '+vc+' من 3</p>'
      +players.filter(p=>p.id!==myId).map(p=>'<button class="voteBtn'+(myVote===p.id?' picked':'')+'" data-vote="'+p.id+'">'+esc(p.name)+'</button>').join('');
    box.querySelectorAll('[data-vote]').forEach(el=>el.onclick=()=>{myVote=el.dataset.vote;sendHost({t:'vote',target:myVote});renderRoom();});
  }
  else if(phase==='result'&&result){
    box.innerHTML='<h2 style="text-align:center">'+(result.caught?'انكشف البوستر! 🎉':'البوستر فلت! 😎')+'</h2>'
      +'<div class="myCard boost" style="font-size:26px">البوستر هو '+esc(result.boosterName)+'<br><span style="font-size:18px">والإشي كان: '+esc(result.word)+'</span></div>'
      +'<div class="plist" style="margin-top:12px">'+result.votes.map(v=>'<div class="prow"><span>'+esc(v.voter)+'</span><span>صوّت على '+esc(v.target)+'</span></div>').join('')+'</div>'
      +(isHost?'<button class="bigbtn btn-primary" id="againBtn" style="margin-top:12px">لعبة جديدة بنفس الغرفة</button>':'<p class="hint" style="text-align:center">استنى صاحب الغرفة يبدأ لعبة جديدة</p>');
    const b=$('againBtn');if(b)b.onclick=()=>sendHost({t:'again'});
  }
}
})();
