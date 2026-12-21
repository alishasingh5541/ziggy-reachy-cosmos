'use strict';
// Audio capture and conversation stay in this tab's memory. No Web Speech API.
let micStream=null,micContext=null,micNode=null,micSource=null,micTimer=null,micStarting=false;
let micRate=48000,asrJob=null,asrHandled=null,chatJob=null,chatPending=null;
let voicePending=false, conversationEnabled=false, finishPromise=null;
let voiceTiming=null, rearmAfter=0;
let voiceSession=null, listenUntil=0, oneShotMic=false, utteranceStart=0;
let openDialogue=false, dialogueSpeechId=null;
const queuedUtterances=[];
let chatSpeech=null;
function showVoiceTiming(){
  if(!voiceTiming)return;
  const parts=[`Pause ${voiceTiming.pause.toFixed(2)} s`];
  if(voiceTiming.asr!=null)parts.push(`ASR ${voiceTiming.asr.toFixed(2)} s`);
  if(voiceTiming.firstText!=null)parts.push(`first text ${voiceTiming.firstText.toFixed(2)} s after pause`);
  if(voiceTiming.firstSpeech!=null)parts.push(`speech requested ${voiceTiming.firstSpeech.toFixed(2)} s after pause`);
  $('turnTiming').textContent=parts.join(' · ');
}
function resetChatSpeech(){chatSpeech=null;}
async function updateChatSpeech(s){
  const speech=chatSpeech;if(!speech)return;
  if(s.job===speech.job){
    if(s.result?.metrics?.cancelled){resetChatSpeech();return;}
    if(s.phase==='error'){
      const fallback=s.result?.spoken_error;
      if(!fallback){resetChatSpeech();return;}
      // Speak only the server's fixed, safe message; never the rejected draft or exception.
      speech.locale=fallback.locale;
      s={...s,phase:'ready',result:{text:fallback.text}};
    }
    const text=s.result?.text;
    if(text!==undefined){
      if(text&&voiceTiming&&voiceTiming.firstText==null){voiceTiming.firstText=(performance.now()-voiceTiming.ended)/1000;showVoiceTiming();}
      if(!$('chatSpeak').checked||discardVoiceReply){speech.offset=text.length;speech.queue=[];}
      else {
        let remaining=text.slice(speech.offset),n;
        while((n=MonitorCore.firstSentenceLength(remaining))>0){speech.queue.push(remaining.slice(0,n).trim());speech.offset+=n;remaining=remaining.slice(n);}
        if(s.phase==='ready'&&!speech.done&&remaining.trim()){speech.queue.push(remaining.trim());speech.offset=text.length;}
      }
      if(s.phase==='ready')speech.done=true;
    }
  }
  if(!$('chatSpeak').checked||discardVoiceReply)speech.queue=[];
  // Status predates a speech launch in this poll. Give the OS time to report playback.
  if(s.speaking||performance.now()-speech.started<300)return;
  if(speech.queue.length){
    const text=speech.queue.shift();speech.started=performance.now();
    try{await speak(text,speech.locale);
      if(useNamedVoice()&&!speech.gestured){speech.gestured=true;Companion.spokenReplyStarted(speech.prompt);}
      if(chatSpeech!==speech){await stopConversationPlayback();return;}if(voiceTiming&&voiceTiming.firstSpeech==null){voiceTiming.firstSpeech=(performance.now()-voiceTiming.ended)/1000;showVoiceTiming();}}
    catch(e){speech.queue=[];speech.done=true;$('voiceStatus').textContent='Speech playback: '+e.message;chatStatus('Speech playback: '+e.message);}
  }else if(speech.done){resetChatSpeech();rearmAfter=performance.now()+450;}
}
async function maybeResumeConversation(s){
  if(useNamedVoice())Companion.speechMotion?.(s.speech_records||[]);
  if(openDialogue&&dialogueSpeechId){
    const reply=s.speech_records?.find(item=>item.id===dialogueSpeechId);
    if(reply){
      if(Number.isFinite(reply.activity_at))listenUntil=Math.max(listenUntil,reply.activity_at+120);
      if(reply.state!=='playing')dialogueSpeechId=null;
    }
  }
  if(openDialogue&&Date.now()/1000>=listenUntil&&!sessionCapture?.detector&&!voicePending){
    openDialogue=false;dialogueSpeechId=null;Companion.stopFollowing().catch(()=>{});
  }
  playbackActive=!!s.speaking||!!(chatSpeech&&performance.now()-chatSpeech.started<350);
  if(oneShotMic&&Date.now()/1000>=listenUntil&&!micStarting&&!sessionCapture?.detector&&!voicePending&&!finishPromise&&!sessionClip){
    oneShotMic=false;conversationEnabled=false;clearVoiceInvitation();await releaseMic();renderAudioControl();
  }
  if(useNamedVoice())Companion.updateAddressHint();
  if(conversationEnabled&&!sessionCapture?.detector&&!voicePending&&!chatJob&&!chatSpeech&&!s.speaking)
    chatStatus(useNamedVoice()?Companion.addressHint():'Listening continuously. Pause to send; speak during a reply to interrupt.');
}
let captureIncident=null, sessionClipContext=null;
const useNamedVoice=()=>typeof ReachyDevice!=='undefined'&&ReachyDevice.enabled;
function clearVoiceInvitation(){
  const old=voiceSession;voiceSession=null;listenUntil=0;oneShotMic=false;openDialogue=false;dialogueSpeechId=null;
  if(old)api('companion/listen',{session:old,enabled:false}).catch(()=>{});
}
async function endDialogue(){
  if(oneShotMic){await stopAudioConversation();return;}
  const job=currentConversationJob();
  clearVoiceInvitation();voiceEpoch++;chatVersion++;voicePending=false;discardVoiceReply=true;
  resetChatSpeech();Companion.cancel();monitor.pendingQuestion=null;
  if(job)ignoredJobs.add(job);
  if(chatPending)chatPending.node.textContent=chatPending.node.textContent==='…'?'Conversation ended.':chatPending.node.textContent;
  chatPending=null;chatJob=null;asrJob=null;asrHandled=null;
  await finishRecording(true);
  if(conversationEnabled)voiceSession=crypto.randomUUID();
  await Promise.all([cancelConversationWork(job),Companion.stopFollowing()]);
  Companion.updateAddressHint();
  chatStatus(Companion.addressHint());
}
async function askOnce(){
  if(safetyUI.data?.incident&&safetyUI.data.incident.state!=='resolved')throw Error('Answer the safety check-in first.');
  const opened=!conversationEnabled;
  if(opened)await startRecording(true);
  if(!voiceSession||!micStream)throw Error('Microphone unavailable. Start audio conversation and try again.');
  const current=voiceSession;
  try{
    const result=await api('companion/listen',{session:current,enabled:true});
    if(current!==voiceSession)return;
    listenUntil=result.listen_until;oneShotMic=oneShotMic||opened;
    Companion.attend?.();chatStatus(Companion.addressHint());
  }catch(error){if(opened&&current===voiceSession)await stopAudioConversation();throw error;}
}
function stopConversationPlayback(){
  return api('stop-speech',useNamedVoice()?{preserve_safety:true}:{});
}
function cancelConversationWork(job){
  if(!useNamedVoice())return api('cancel',{});
  return job?api('cancel',{job,preserve_safety:true}):stopConversationPlayback();
}
function currentConversationJob(){
  return chatJob||(asrJob!==asrHandled?asrJob:null);
}
let sessionCapture=null, playbackActive=false, interruptPromise=null, sessionClip=null, inputDetected=null;
function responseLocale(text=''){
  const explicit=$('responseLanguage').value;
  if(explicit&&explicit!=='auto')return explicit;
  if(/[\u0900-\u097f]/u.test(text))return 'hi_IN';
  if(/[\u0a00-\u0a7f]/u.test(text))return 'pa_IN';
  const input=$('inputLanguage').value;
  const lang=input&&input!=='auto'?input:inputDetected;
  return ({en:'en_US',hi:'hi_IN',pa:'pa_IN',es:'es_ES',fr:'fr_FR',de:'de_DE',it:'it_IT',pt:'pt_PT',ja:'ja_JP',ko:'ko_KR',zh:'zh_CN'})[lang]||'en_US';
}
function setTurnLanguage(result){
  const code=typeof result.language==='string'?result.language.toLowerCase().replace('-','_').split('_')[0]:null;
  const transcript=result.transcript||'';
  inputDetected=code&&code!=='auto'?code:/[\u0900-\u097f]/u.test(transcript)?'hi':/[\u0a00-\u0a7f]/u.test(transcript)?'pa':null;
  const input=$('inputLanguage').value,reply=responseLocale(transcript);
  $('languageStatus').textContent=`This turn: input ${input&&input!=='auto'?input+' (fixed)':inputDetected||'not reported'} → response ${reply}. Voice ${$('voice').value==='auto'?'automatic':$('voice').value+' (manual)'}.`;
}
function beginUserSpeech(){
  voiceEpoch++;inputDetected=null;voicePending=true;playbackActive=false;discardVoiceReply=true;resetChatSpeech();
  if(chatJob)ignoredJobs.add(chatJob);
  if(lastJob)ignoredJobs.add(lastJob);
  if(chatPending){chatPending.node.textContent+=' [Interrupted]';}
  chatJob=null;chatPending=null;asrJob=null;asrHandled=null;monitor.pendingQuestion=null;
  chatStatus('Listening — previous reply interrupted. Pause to send your question.');
  // Starts immediately while the worklet continues collecting the new utterance.
  interruptPromise=(typeof safetyUI!=='undefined'&&safetyUI.reviewJob?api('stop-speech',{}):api('cancel',{})).catch(e=>chatStatus('Interruption: '+e.message));
}
function handleSessionAudio(chunk){
  if(!conversationEnabled||!sessionCapture)return;
  sessionCapture.pause=bounded('endPause',.5,2,.9);
  sessionCapture.threshold=bounded('vadThreshold',.003,.1,.018);
  sessionCapture.bargeMultiplier=bounded('bargeThreshold',1,4,1.7);
  const result=sessionCapture.feed(chunk,playbackActive||!!(chatSpeech&&performance.now()-chatSpeech.started<350));
  $('micLevel').value=Math.min(1,result.level*5);
  if(result.start){
    if(useNamedVoice()){
      utteranceStart=Date.now()/1000;
      captureIncident=safetyUI.data?.incident?.awaiting_response?safetyUI.data.incident.id:null;
      Companion.hearStart();
    }else beginUserSpeech();
  }
  if(useNamedVoice())Companion.hearLevel?.(result.level);
  if(result.clip){
    const context={incident:captureIncident,startedAt:utteranceStart,endedAt:Date.now()/1000};
    if(context.incident){
      // A reply to an open check-in goes ahead of unsent room conversation.
      if(sessionClip&&sessionClipContext?.incident!==context.incident)sessionClip=null;
      for(let i=queuedUtterances.length-1;i>=0;i--)
        if(queuedUtterances[i].context.incident!==context.incident)queuedUtterances.splice(i,1);
    }
    if(sessionClip){
      if(queuedUtterances.length<2)queuedUtterances.push({clip:result.clip,context});
      else chatStatus('Several people spoke at once. Please repeat your question.');
    }else{sessionClipContext=context;sessionClip=result.clip;}
    finishRecording().catch(e=>chatStatus(e.message));
  }
}
let conversationHistory=[],chatVersion=0,asrVersion=0,discardVoiceReply=false,voiceEpoch=0,asrEpoch=0;
function isMicActive(){return !!sessionCapture?.detector||micStarting;}
const chatStatus=t=>$('chatStatus').textContent=t;
const isBusy=()=>localBusy||['loading','running','transcribing','maintenance'].includes(phase);
function bubble(role,text){const el=document.createElement('div');el.className='bubble '+role;const title=document.createElement('b');title.textContent=role==='user'?'You':'Assistant';const content=document.createElement('div');content.textContent=text;el.append(title,content);$('conversation').append(el);while($('conversation').children.length>32)$('conversation').firstElementChild.remove();el.scrollIntoView({block:'nearest'});return content;}
function captureChatFrame(edgeOverride=null){if(!$('includeCamera').checked)return null;if(!stream||!$('video').videoWidth)throw Error('Enable the camera, or turn off “Include current camera frame”.');const v=$('video'),scale=Math.min(1,(edgeOverride?Math.min(1920,Math.max(640,Number(edgeOverride))):Number($('resolution').value))/Math.max(v.videoWidth,v.videoHeight));canvas.width=Math.round(v.videoWidth*scale);canvas.height=Math.round(v.videoHeight*scale);ctx.drawImage(v,0,0,canvas.width,canvas.height);return canvas.toDataURL('image/jpeg',.8);}
// Automatic routing belongs to the conversation model. Settings are explicit user overrides.
async function questionContext(prompt){
  const override=$('questionContext').value;
  if(!['text','current','history'].includes(override)){
    $('routeStatus').textContent='Conversation model choosing whether to answer directly, see the current view, or retrieve history…';
    return {frame:null,frames:[],observations:[],context_route:'text',model_routing:true,camera_allowed:!!stream&&$('includeCamera').checked};
  }
  if(override==='history'){
    const data=await api('history/search',{query:prompt});
    $('routeStatus').textContent=`History override · ${data.observations.length} descriptions · no historical images`;
    return {frame:null,frames:[],observations:data.observations,context_route:override};
  }
  $('routeStatus').textContent=override==='current'?'Current-view override · fresh image if permitted':'Text-only override';
  return {frame:override==='current'?captureChatFrame():null,frames:[],observations:[],context_route:override};
}
let deliveredContextId=null;
async function provideRequestedContext(s){
  const request=s.result?.context_request;
  if(!request||s.job!==chatJob||!chatPending||request.request_id===deliveredContextId)return;
  deliveredContextId=request.request_id;
  const epoch=voiceEpoch,job=chatJob;
  try{
    let frame=null;
    try{frame=captureChatFrame(request.longest_edge);}catch(e){$('routeStatus').textContent='Camera unavailable: '+e.message;}
    if(epoch!==voiceEpoch||job!==chatJob)return;
    await api('context',{job,request_id:request.request_id,frame,captured_at:frame?Date.now()/1000:null});
  }catch(e){
    if(epoch!==voiceEpoch||job!==chatJob)return;
    // Release the reserved worker if capture/transfer failed; do not strand a turn.
    try{await api('context',{job,request_id:request.request_id,frame:null});}catch(_){}
    if(epoch===voiceEpoch&&job===chatJob)chatStatus('Camera context: '+e.message);
  }
}
async function submitChat(prompt, extra={}) {
  if(isBusy())throw Error('The inference worker is busy.');
  if(typeof careUI!=='undefined'&&careUI.cloud){careUI.cloud.pending.node.textContent+=' [Superseded by a new question]';careUI.cloud=null;}
  if(typeof submitSafetyReply==='function'&&await submitSafetyReply(prompt))return;
  const spoken=extra.spoken===true,acknowledge=extra.acknowledge!==false;
  delete extra.spoken;delete extra.acknowledge;
  if(useNamedVoice()&&await Companion.route(prompt,extra.locale||responseLocale(prompt),spoken))return;
  localBusy=true; const start=performance.now(),epoch=voiceEpoch,locale=extra.locale||responseLocale(prompt);
  try {
    await stopConversationPlayback();
    if(spoken&&acknowledge&&useNamedVoice())await Companion.spokenCue(locale);
    if(epoch!==voiceEpoch)return null;
    const context=(typeof careUI!=='undefined'&&careUI.session)?{care_session:careUI.session,model_routing:false,context_route:'text'}:await questionContext(prompt);
    if(epoch!==voiceEpoch)return null;
    const frame=context.frame;
    const d=await api('analyze',{frame,prompt,locale,max_tokens:256,
      interaction:true,history:context.care_session?[]:conversationHistory,time_zone:Intl.DateTimeFormat().resolvedOptions().timeZone,frame_age_ms:0,...context,...extra});
    if(epoch!==voiceEpoch){await cancelConversationWork(d.job);return null;}
    bubble('user',prompt);chatPending={prompt,node:bubble('assistant','…'),version:chatVersion,modelDirected:!!context.model_routing};
    chatJob=d.job;chatSpeech={job:d.job,offset:0,queue:[],done:false,started:-Infinity,locale,prompt};lastJob=d.job;jobStarted=start;phase='running';discardVoiceReply=false;
    if($('chatInput').value.trim()===prompt)$('chatInput').value='';
    chatStatus('Thinking locally…');return d.job;
  } finally {localBusy=false;}
}
async function sendChat(){
  const prompt=$('chatInput').value.trim();if(!prompt)return;
  if(typeof monitor!=='undefined'&&monitor.enabled){queueMonitorQuestion(prompt);return;}
  if(isBusy()||sessionCapture?.detector||micStarting){chatStatus('Finish the current recording or operation first.');return;}
  stopLoop();try{await submitChat(prompt);}catch(e){chatStatus(e.message);}
}
async function acceptNamedSpeech(result){
  const epoch=voiceEpoch,session=voiceSession;
  const {kind,transcript}=result;
  if(kind==='reminder_ack'){
    careUI.reminders=careUI.reminders.filter(r=>r.id!==result.reminder_id);renderReminders();return;
  }
  if(kind==='ignored')return;
  if(kind==='sleep'){await endDialogue();return;}
  if(kind==='help'){resetChatSpeech();renderSafety(await api('safety'));return;}
  if(kind==='safety'){
    const data=await api('safety');
    if(data.incident?.id!==result.incident_id||!data.incident.awaiting_response)return;
    setTurnLanguage(result);
    renderSafety(data);await submitSafetyReply(transcript,'spoken');return;
  }
  if(!['greeting','question'].includes(kind))return;
  const incident=(await api('safety')).incident;
  if(epoch!==voiceEpoch||session!==voiceSession||(incident&&incident.state!=='resolved'))return;
  resetChatSpeech();await stopConversationPlayback();
  if(epoch!==voiceEpoch||session!==voiceSession)return;
  setTurnLanguage(result);
  const alreadyTalking=openDialogue&&Date.now()/1000<listenUntil;
  openDialogue=!!result.conversation_open;
  listenUntil=result.listen_until||0;
  if(openDialogue)oneShotMic=false;
  Companion.attend?.();
  if(kind==='greeting'){
    Companion.acknowledge(true);
    const locale=responseLocale(),greeting={es:'Te escucho.',hi:'जी, मैं सुन रही हूँ।',fr:'Je vous écoute.'}[locale.split('_')[0]]||'I’m here.';
    chatStatus(greeting+' '+Companion.addressHint());
    if($('chatSpeak').checked)await speak(greeting,locale);
    return;
  }
  $('chatInput').value=transcript;
  if(!$('autoSend').checked)return;
  if(monitor.enabled)queueMonitorQuestion(transcript,true,!alreadyTalking);
  else await submitChat(transcript,{spoken:true,acknowledge:!alreadyTalking});
}
function observeConversation(s){if(s.job===chatJob&&chatPending){
  if(s.phase==='ready'&&s.result?.cloud_job){const p=chatPending;chatPending=null;chatJob=null;startCloudAnswer(s.result.cloud_job,p);return;}
  if(s.phase==='ready'&&s.result?.care)acceptCareResult(s.result.care);
  const route=s.result?.route;
  if(route){const source=chatPending.modelDirected?'Conversation model':'Manual override';const count=s.result?.metrics?.observation_count??s.result?.observation_count;
    $('routeStatus').textContent=route==='compare'?`${source} context: past observations${count==null?'':' · '+count+' descriptions'} + ${s.result?.metrics?(s.result.metrics.frame_count?'current image':'camera unavailable'):'requested current view'}`:route==='history'?`${source} context: past observations${count==null?'':' · '+count+' retrieved descriptions'}`:route==='current'?(s.result?.metrics?(s.result.metrics.frame_count?source+' context: '+s.result.metrics.frame_count+' current image · '+s.result.metrics.frame_width+' × '+s.result.metrics.frame_height:'Camera unavailable · no current image supplied'):source+' requested the current camera view'):source+' response: text only · no visual retrieval';}
  provideRequestedContext(s).catch(e=>chatStatus(e.message));
  if(s.job!==chatJob||!chatPending)return;if(s.result?.text!==undefined)chatPending.node.textContent=s.result.text;if(s.phase==='error'){$('routeStatus').textContent='The turn failed; no new answer was verified.';chatPending.node.textContent=s.result?.spoken_error?.text||('Unable to reply: '+s.error);chatPending=null;chatJob=null;chatStatus('Reply failed. You can retry.');}else if(s.phase==='ready'&&s.result?.text!==undefined){const p=chatPending;chatPending=null;chatJob=null;if(!s.result.metrics?.cancelled&&p.version===chatVersion){conversationHistory.push({role:'user',content:p.prompt},{role:'assistant',content:s.result.text.slice(0,2000)||'(No reply)'});while(conversationHistory.length>8||conversationHistory.reduce((n,t)=>n+t.content.length,0)>8000)conversationHistory.splice(0,2);chatStatus(conversationEnabled?(useNamedVoice()?Companion.addressHint():'Speak at any time to interrupt or ask another question.'):'Ready. Start audio conversation for another turn.');}else chatStatus('Reply stopped.');}}
if(s.job===asrJob&&s.job!==asrHandled){if(s.phase==='error'){voicePending=false;asrHandled=s.job;chatStatus(s.error+' Listening remains on.');}else if(s.phase==='ready'&&s.result?.transcript!==undefined){asrHandled=s.job;voicePending=false;if(s.result.cancelled||asrVersion!==chatVersion||asrEpoch!==voiceEpoch)return;
if(useNamedVoice()){
  if(voiceTiming){voiceTiming.asr=s.result.asr_seconds;showVoiceTiming();}
  acceptNamedSpeech(s.result).catch(e=>chatStatus(e.message));return;
}setTurnLanguage(s.result);if(voiceTiming){voiceTiming.asr=s.result.asr_seconds;showVoiceTiming();}$('chatInput').value=s.result.transcript;chatStatus(s.result.transcript?`Heard you · local transcription ${s.result.asr_seconds.toFixed(2)} s`:'No speech recognized. Try again.');if(s.result.transcript){
  if(typeof safetyUI!=='undefined'&&safetyUI.data?.incident&&safetyUI.data.incident.state!=='resolved'){
    submitSafetyReply(s.result.transcript,'spoken').catch(e=>chatStatus('Safety response failed: '+e.message+'. Please repeat your answer.'));
  }else if($('autoSend').checked)sendChat();
}}}
}
async function releaseMic(){clearTimeout(micTimer);micTimer=null;if(micNode){micNode.port.onmessage=null;micNode.disconnect();}if(micSource)micSource.disconnect();if(micStream)micStream.getTracks().forEach(t=>t.stop());sessionCapture=null;playbackActive=false;micStream=null;micNode=null;micSource=null;const context=micContext;micContext=null;if(context&&context.state!=='closed')await context.close();$('talk').textContent='Start audio conversation';$('talk').classList.remove('recording');$('micLevel').value=0;}
function encodeWav(samples){const b=new ArrayBuffer(44+samples.length*2),v=new DataView(b);const str=(o,s)=>{for(let i=0;i<s.length;i++)v.setUint8(o+i,s.charCodeAt(i));};str(0,'RIFF');v.setUint32(4,b.byteLength-8,true);str(8,'WAVE');str(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,16000,true);v.setUint32(28,32000,true);v.setUint16(32,2,true);v.setUint16(34,16,true);str(36,'data');v.setUint32(40,samples.length*2,true);for(let i=0;i<samples.length;i++)v.setInt16(44+i*2,Math.round(Math.max(-1,Math.min(1,samples[i]))*32767),true);const bytes=new Uint8Array(b);let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(binary);}
async function waitForVoiceWorker(epoch){
  const deadline=performance.now()+60000;
  while(epoch===voiceEpoch){
    const s=await api('status');phase=s.phase;
    if(!monitorBusy(s.phase))return;
    if(performance.now()>deadline)throw Error('Model is still busy. Please retry this turn.');
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw Error('Turn cancelled.');
}
function finishRecording(discard=false){
  if(discard){sessionClip=null;sessionClipContext=null;queuedUtterances.length=0;sessionCapture?.reset();return Promise.resolve();}
  if(finishPromise)return finishPromise;
  finishPromise=finishRecordingOnce().finally(()=>{
    finishPromise=null;
    if(!sessionClip&&queuedUtterances.length){const next=queuedUtterances.shift();sessionClip=next.clip;sessionClipContext=next.context;}
    if(sessionClip&&conversationEnabled)finishRecording();
  });return finishPromise;
}
async function finishRecordingOnce(){
  const samples=sessionClip,rate=micRate,epoch=voiceEpoch,version=chatVersion,incidentAtStart=sessionClipContext?.incident,endedAt=sessionClipContext?.endedAt,startedAt=sessionClipContext?.startedAt;sessionClip=null;sessionClipContext=null;
  if(queuedUtterances.length){const next=queuedUtterances.shift();sessionClip=next.clip;sessionClipContext=next.context;}
  if(!samples||!conversationEnabled)return;
  voicePending=true;
  let ownsWorker=false;
  voiceTiming={ended:performance.now(),pause:bounded('endPause',.5,2,.9),asr:null,firstText:null,firstSpeech:null};showVoiceTiming();
  try{
    chatStatus('Transcribing locally… You can speak again to interrupt.');
    if(interruptPromise)await interruptPromise;
    // Let older HTTP submissions settle before claiming the one GPU worker.
    while((localBusy||monitor.submitting)&&epoch===voiceEpoch)await new Promise(resolve=>setTimeout(resolve,50));
    if(epoch!==voiceEpoch||!conversationEnabled)return;
    localBusy=true;ownsWorker=true;
    let pcm=samples;
    if(rate!==16000){const offline=new OfflineAudioContext(1,Math.min(320000,Math.floor(samples.length*16000/rate)),16000);
      const src=offline.createBufferSource();src.buffer=offline.createBuffer(1,samples.length,rate);src.buffer.copyToChannel(samples,0);src.connect(offline.destination);src.start();pcm=(await offline.startRendering()).getChannelData(0);}
    await waitForVoiceWorker(epoch);if(epoch!==voiceEpoch||!conversationEnabled)return;
    // Let the poller consume the completed chat/review before ASR occupies the shared worker.
    if(useNamedVoice()){
      const deadline=performance.now()+3500;
      while((chatJob||safetyUI.reviewJob||monitor.job||(asrJob&&asrJob!==asrHandled))&&performance.now()<deadline){
        if(epoch!==voiceEpoch||!conversationEnabled)return;
        await new Promise(r=>setTimeout(r,40));
      }
    }
    const body={audio:encodeWav(pcm),language:$('inputLanguage').value,incident_id:incidentAtStart,ended_at:endedAt||Date.now()/1000};
    if(useNamedVoice()){body.voice_session=voiceSession;body.started_at=startedAt;}
    const deadline=performance.now()+15000;
    let d;
    while(!d){
      if(epoch!==voiceEpoch||!conversationEnabled)return;
      try{d=await api('transcribe',body);}
      catch(error){
        if(!useNamedVoice()||error.status!==409||performance.now()>=deadline)throw error;
        await new Promise(resolve=>setTimeout(resolve,100));await waitForVoiceWorker(epoch);
      }
    }
    if(epoch!==voiceEpoch||!conversationEnabled){await cancelConversationWork(d.job);return;}
    asrJob=d.job;asrVersion=version;asrEpoch=epoch;phase='transcribing';
  }catch(e){if(epoch===voiceEpoch){voicePending=false;chatStatus(e.message+' Listening remains on.');}}
  finally{if(ownsWorker)localBusy=false;}
}
async function startRecording(resume=false){
  if(!resume&&conversationEnabled){await stopAudioConversation();return;}
  if(micStream||micStarting)return;
  if(phase==='idle'){chatStatus('Load a model before starting audio conversation.');return;}
  if(monitor.stream){chatStatus('Stop the legacy continuous microphone mode first.');return;}
  if(phase==='loading'||phase==='maintenance'){chatStatus('Wait for model loading to finish.');return;}
  conversationEnabled=true;micStarting=true;const epoch=++voiceEpoch;
  try{
    if(!useNamedVoice())await api('stop-speech',{});
    resetChatSpeech();
    const device=$('microphone').value;
    const capture=await getAppMedia({video:false,audio:{...(device?{deviceId:{exact:device}}:{}),channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
    if(epoch!==voiceEpoch||!conversationEnabled){capture.getTracks().forEach(t=>t.stop());return;}
    micStream=capture;const track=micStream.getAudioTracks()[0];
    const devices=await appMediaDevices('audioinput');
    $('microphone').replaceChildren(...devices.map(d=>new Option(d.label||'Microphone',d.deviceId)));$('microphone').value=track.getSettings().deviceId||'reachy';
    micContext=new AudioContext();await micContext.resume();micRate=micContext.sampleRate;
    await micContext.audioWorklet.addModule('/mic-worklet.js');
    if(epoch!==voiceEpoch||!conversationEnabled){await releaseMic();return;}
    voiceSession=useNamedVoice()?crypto.randomUUID():null;
    sessionCapture=new MonitorCore.SessionTurns(micRate,{pause:bounded('endPause',.5,2,.9),threshold:bounded('vadThreshold',.003,.1,.018),bargeMultiplier:bounded('bargeThreshold',1,4,1.7),shortAddress:useNamedVoice()});
    micNode=new AudioWorkletNode(micContext,'mic-capture');micSource=micContext.createMediaStreamSource(micStream);
    micNode.port.onmessage=e=>handleSessionAudio(e.data);micSource.connect(micNode);micNode.connect(micContext.destination);
    track.onended=()=>{stopAudioConversation().catch(e=>chatStatus(e.message));};
    voicePending=false;chatStatus(useNamedVoice()?Companion.addressHint():'Listening continuously. Pause to send; speak during a reply to interrupt.');
  }catch(e){conversationEnabled=false;await releaseMic();chatStatus('Microphone: '+e.message);}
  finally{micStarting=false;renderAudioControl();}
}
action('sendChat',sendChat);action('talk',()=>startRecording());action('clearChat',async()=>{const job=currentConversationJob();clearVoiceInvitation();conversationEnabled=false;if(useNamedVoice())await Companion.stopFollowing?.();resetChatSpeech();chatVersion++;voiceEpoch++;voicePending=false;discardVoiceReply=true;if(typeof monitor!=='undefined'){monitor.pendingQuestion=null;renderTimeline();}await finishRecording(true);await releaseMic();await cancelConversationWork(job);if(chatJob)ignoredJobs.add(chatJob);if(lastJob)ignoredJobs.add(lastJob);$('result').textContent='';$('thumb').removeAttribute('src');$('thumb').style.display='none';lastText='';conversationHistory=[];chatPending=null;chatJob=null;asrJob=null;$('conversation').replaceChildren();$('chatInput').value='';chatStatus('Conversation cleared from this tab.');});
async function stopAudioConversation(){
  const job=currentConversationJob();
  clearVoiceInvitation();
  if(useNamedVoice())await Companion.stopFollowing?.();
  conversationEnabled=false;resetChatSpeech();voicePending=false;asrJob=null;asrHandled=null;voiceEpoch++;discardVoiceReply=true;
  monitor.pendingQuestion=null;stopLoop();await finishRecording(true);await releaseMic();await cancelConversationWork(job);
  chatJob=null;chatPending=null;$('stopChat').hidden=true;chatStatus('Audio conversation stopped. Video monitoring continues if enabled.');renderAudioControl();
}
action('stopChat',stopAudioConversation);
$('microphone').onchange=()=>{if(conversationEnabled)stopAudioConversation().then(()=>startRecording()).catch(e=>chatStatus(e.message));};
$('chatInput').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendChat();}};
window.addEventListener('pagehide',()=>{conversationEnabled=false;resetChatSpeech();chatVersion++;micStream?.getTracks().forEach(t=>t.stop());micContext?.close();sessionCapture?.reset();sessionClip=null;conversationHistory=[];});

function renderAudioControl(){
  const processing=voicePending||!!chatJob||!!(asrJob&&asrJob!==asrHandled)||!!monitor.pendingQuestion;
  $('talk').disabled=micStarting&&!conversationEnabled;
  $('talk').textContent=conversationEnabled?'Stop audio conversation':micStarting?'Opening microphone…':processing?'Processing your turn…':'Start audio conversation';
  $('talk').classList.toggle('recording',!!micStream);
  $('stopChat').hidden=true;
}
