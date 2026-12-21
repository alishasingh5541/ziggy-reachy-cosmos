'use strict';
const $ = id => document.getElementById(id);
let stream=null, phase='idle', localBusy=false, continuous=false, lastAttempt=0, lastSubmit=0;
let reference=null, submitted=0, skipped=0, lastJob=null, jobStarted=0, completedJob=null, lastText='';
const ignoredJobs=new Set();
const microphoneActive=()=>typeof isMicActive==='function'&&isMicActive();
const canvas=document.createElement('canvas'), small=document.createElement('canvas');
small.width=160; small.height=90;
const ctx=canvas.getContext('2d'), motionCtx=small.getContext('2d',{willReadFrequently:true});
const message=t=>$('message').textContent=t;
async function api(path,body){const r=await fetch('/api/'+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok){const error=Error(typeof d.detail==='string'?d.detail:JSON.stringify(d.detail));error.status=r.status;throw error;}return d;}
function bounded(id,min,max,fallback){const n=Number($(id).value);return Number.isFinite(n)?Math.max(min,Math.min(max,n)):fallback;}
function stopLoop(){continuous=false;$('continuous').textContent='Start continuous';}
function stopCamera(){
  stopLoop();
  if(typeof ReachyDevice!=='undefined')ReachyDevice.releaseVideo();
  if(stream)stream.getTracks().forEach(t=>t.stop());
  stream=null;$('video').srcObject=null;$('empty').hidden=false;reference=null;
  $('format').textContent='No recording · frames held in memory';
}
async function startCamera(deviceId){
  stopCamera();
  try{
    const video={width:{ideal:1280},height:{ideal:720}};
    if(deviceId)video.deviceId={exact:deviceId};
    stream=await getAppMedia({video,audio:false});
    const track=stream.getVideoTracks()[0],settings=track.getSettings();
    if(typeof ReachyDevice!=='undefined')ReachyDevice.trackVideo(track);
    $('video').srcObject=stream;await $('video').play();$('empty').hidden=true;
    $('format').textContent=track.label+' · '+settings.width+' × '+settings.height;
    const devices=await appMediaDevices('videoinput');
    $('camera').replaceChildren(...devices.map(d=>new Option(d.label||'Camera',d.deviceId)));
    $('camera').value=settings.deviceId||'reachy';
    track.onended=()=>{
      if(!stream?.getVideoTracks().includes(track))return;
      stopCamera();
      if(typeof monitor==='undefined'||!monitor.enabled||monitor.stopping)return;
      if(typeof Companion!=='undefined'&&Companion.fixedVideo){
        monitorMessage('Reachy video disconnected. Safety monitoring continues on the fixed camera.');
      }else{
        stopMonitoring().then(()=>monitorMessage('The safety camera disconnected. Reconnect the camera and restart monitoring.'))
          .catch(e=>monitorMessage(e.message));
      }
    };
    message('Camera ready. Load a model, then interpret a frame.');
  }catch(e){stopCamera();message('Camera: '+e.message);}
}
function motionFrame(video=$('video')){motionCtx.drawImage(video,0,0,160,90);const rgba=motionCtx.getImageData(0,0,160,90).data;const gray=new Uint8Array(160*90);for(let i=0;i<gray.length;i++)gray[i]=(rgba[4*i]*.299+rgba[4*i+1]*.587+rgba[4*i+2]*.114);return gray;}
function motionScore(current){if(!reference)return Infinity;let sum=0;for(let i=0;i<current.length;i++)sum+=Math.abs(current[i]-reference[i]);return sum/current.length;}
function counters(){$('sampling').textContent=`Submitted: ${submitted} · skipped: ${skipped} · ${continuous?'continuous on':'manual'}`;}
async function analyze(manual=true){if(microphoneActive()||localBusy||['loading','running','transcribing','maintenance'].includes(phase))return;if(!stream||!$('video').videoWidth){if(manual)message('Enable the camera first.');return;}if(phase!=='ready'&&phase!=='error'){if(manual)message('Load a model first.');return;}const gray=motionFrame();if(!manual&&$('mode').value==='motion'&&motionScore(gray)<bounded('threshold',1,50,6)&&performance.now()-lastSubmit<15000){skipped++;counters();return;}localBusy=true;try{const start=performance.now(),v=$('video'),scale=Math.min(1,Number($('resolution').value)/Math.max(v.videoWidth,v.videoHeight));canvas.width=Math.round(v.videoWidth*scale);canvas.height=Math.round(v.videoHeight*scale);ctx.drawImage(v,0,0,canvas.width,canvas.height);const frame=canvas.toDataURL('image/jpeg',.8);const d=await api('analyze',{frame,prompt:$('prompt').value,locale:responseLocale($('prompt').value),max_tokens:Number($('tokens').value),mode:$('mode').value,frame_age_ms:performance.now()-start});lastJob=d.job;jobStarted=start;lastSubmit=performance.now();reference=gray;submitted++;$('thumb').src=frame;$('thumb').style.display='block';$('result').textContent='';message('Interpreting the submitted frame…');phase='running';}catch(e){message(e.message);stopLoop();}finally{localBusy=false;counters();}}
async function speak(text,locale,purpose="conversation",announcement=null,reminderId=null){
  if(!text)return;
  if(typeof monitor!=='undefined'&&monitor.enabled){
    monitor.speaking=true;monitor.suppressUntil=performance.now()+500;monitor.gate?.reset();
  }
  const session=purpose==='conversation'&&typeof openDialogue!=='undefined'&&openDialogue?voiceSession:null;
  const result=await api('speak',{text:text.slice(0,1800),voice:purpose==='conversation'?($('voice').value||'auto'):'auto',
    locale:locale||responseLocale(text),purpose,announcement,reminder_id:reminderId,voice_session:session});
  if(session&&session===voiceSession&&openDialogue)dialogueSpeechId=result.speech_id;
  $('voiceStatus').textContent='Output voice: '+result.voice;
  return result;
}
async function poll(){try{const s=await api('status');phase=s.phase;$('phase').textContent=s.phase;$('load').disabled=(typeof conversationEnabled!=='undefined'&&conversationEnabled)||microphoneActive()||localBusy||['loading','running','transcribing','maintenance'].includes(s.phase);$('analyze').disabled=microphoneActive()||localBusy||s.phase!=='ready';if(s.error)message(s.error);if(s.phase==='loading')message('Loading selected model. First load may download weights; see Terminal for progress.');if(s.result?.text!==undefined&&!s.result.background&&!s.result.metrics?.background&&!ignoredJobs.has(s.job)){$('result').textContent=s.result.text;if(s.phase==='ready'&&s.job!==completedJob){completedJob=s.job;lastText=s.result.text;const m=s.result.metrics;if(m){$('ttft').textContent=m.ttft_ms===null?'—':(m.ttft_ms/1000).toFixed(2);$('total').textContent=(m.total_ms/1000).toFixed(2);$('tps').textContent=(m.generation_tps||0).toFixed(1);const roundTrip=s.job===lastJob?` · round trip ${((performance.now()-jobStarted)/1000).toFixed(2)} s`:'';$('extra').textContent=`Peak MLX memory: ${m.peak_memory_gb} GB · ${m.generation_tokens} tokens${roundTrip}${m.model_directed?' · '+m.model_passes+' model pass(es) · context preparation '+(m.routing_ms/1000).toFixed(2)+' s':''}${m.role_inference_ms?' · vision '+(m.role_inference_ms.vision/1000).toFixed(2)+' s · conversation '+(m.role_inference_ms.conversation/1000).toFixed(2)+' s':''}${m.cancelled?' · cancelled':''}`;message(m.cancelled?'Stopped.':'Interpretation complete.');const conversational=!!m.interaction; const shouldSpeak=conversational?false: $('autoSpeak').checked; if(shouldSpeak&&!m.cancelled&&!(typeof micStream!=='undefined'&&micStream))await speak(lastText);}}}else if(s.phase==='ready'&&s.result?.load_seconds)message(`Ready: ${s.mode==='split'?'Vision: '+s.models.vision+' · Conversation: '+s.models.conversation:s.model} · loaded in ${s.result.load_seconds.toFixed(1)} s`);if(typeof updateChatSpeech==='function')await updateChatSpeech(s);if(typeof observeConversation==='function')observeConversation(s);if(typeof observeMonitoring==='function')await observeMonitoring(s,true);const safetyReserved=typeof observeSafety==='function'?await observeSafety(s):false;if(!safetyReserved&&typeof observeMonitoring==='function')await observeMonitoring(s);if(typeof maybeResumeConversation==='function')await maybeResumeConversation(s);if(typeof renderAudioControl==='function')renderAudioControl();if(continuous&&s.phase==='ready'&&!localBusy&&performance.now()-lastAttempt>=bounded('interval',1,30,3)*1000){lastAttempt=performance.now();await analyze(false);}}catch(e){message('Connection: '+e.message);}finally{setTimeout(poll,(typeof conversationEnabled!=='undefined'&&(conversationEnabled||chatSpeech)||['running','transcribing'].includes(phase))?100:500);}}
function action(id,fn){$(id).onclick=async()=>{try{await fn();}catch(e){message(e.message);}};}
action('startCamera',()=>startCamera());action('stopCamera',stopCamera);$('camera').onchange=()=>startCamera($('camera').value);
action('load',async()=>{if(typeof monitor!=='undefined'&&monitor.enabled){message('Stop monitoring before changing models.');return;}if(microphoneActive()||(typeof conversationEnabled!=='undefined'&&conversationEnabled)){message('Stop audio conversation before changing models.');return;}stopLoop();localBusy=true;try{await api('load',{model:$('model').value,mode:$('modelMode').value,vision:$('visionModel').value,conversation:$('conversationModel').value});phase='loading';message('Loading selected model…');}finally{localBusy=false;}});
action('analyze',()=>analyze());action('continuous',()=>{if(typeof monitor!=='undefined'&&monitor.enabled){message('Use the monitoring controls while continuous monitoring is on.');return;}if(microphoneActive())return;if(!stream||phase!=='ready'){message('Enable the camera and load a model first.');return;}continuous=!continuous;$('continuous').textContent=continuous?'Pause continuous':'Start continuous';lastAttempt=0;counters();});
action('cancel',async()=>{stopLoop();await api('cancel',{});message('Stop requested; an active GPU operation must finish before cancellation.');});action('speak',()=>speak(lastText));action('stopVoice',()=>{discardVoiceReply=true;if(typeof resetChatSpeech==='function')resetChatSpeech();return api('stop-speech',{});});
action('testVoice',()=>{const locale=responseLocale('');return speak(locale.startsWith('hi')?'नमस्ते। यह स्थानीय आवाज़ का परीक्षण है।':locale.startsWith('fr')?'Bonjour. Ceci est un test de la voix locale.':locale.startsWith('es')?'Hola. Esta es una prueba de la voz local.':'Hello. This is a local voice test.',locale);});
api('voices').then(voices=>{const preferred=['Samantha','Lekha','Thomas','Mónica'];const rank=v=>{const i=preferred.findIndex(n=>v.name.startsWith(n));return i<0?99:i;};voices.sort((a,b)=>rank(a)-rank(b)||a.locale.localeCompare(b.locale)||a.name.localeCompare(b.name));$('voice').replaceChildren(...voices.map(v=>{const o=new Option(`${v.name} · ${v.locale}`,v.name);o.dataset.locale=v.locale;return o;}));const english=voices.find(v=>v.name.startsWith('Samantha')&&v.locale==='en_US')||voices.find(v=>v.locale==='en_US')||voices.find(v=>v.locale.startsWith('en'));$('voice').prepend(new Option('Automatic · match response language','auto'));$('voice').value='auto';}).catch(e=>message(e.message));
window.addEventListener('pagehide',stopCamera);poll();

function showModelMode(){ $('splitModels').hidden=$('modelMode').value!=='split'; $('singleModel').hidden=$('modelMode').value!=='single'; }
$('modelMode').onchange=showModelMode;
api('models').then(catalog=>{
  for(const id of ['visionModel','conversationModel']) {
    $(id).replaceChildren(...Object.entries(catalog.models).map(([key,spec])=>new Option(spec.repo.replace('mlx-community/',''),key)));
  }
  $('visionModel').value=catalog.default.vision;
  $('conversationModel').value=catalog.default.conversation;
  showModelMode();
}).catch(e=>message('Model catalog: '+e.message));
