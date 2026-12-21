'use strict';
const safetyUI={data:null,lastPoll:0,lastReview:0,busy:false,delivery:null,replyJob:null,replyLocale:'en_US',audioError:null,submitting:false,reviewJob:null,handledReview:null,reviewBatch:null};
function renderSafety(data){
  $('datasetRag').checked=false;$('datasetRag').disabled=true;
  $('datasetRagStatus').textContent='The selected video observer monitors safety. Conversation can use its observations.';
  safetyUI.data=data;const i=data.incident,active=i&&i.state!=='resolved';
  if(typeof Companion!=='undefined')Companion.safetyUpdate(data);
  const color=active?(i.state==='alert'?'#b42318':'#945900'):(data.enabled&&data.health==='active'?'#176344':data.enabled&&data.health==='video review delayed'?'#945900':'#53616a');
  $('safetyStatus').style.background=color;
  $('safetyStatus').textContent=active?(i.state==='alert'?'RED · EMERGENCY CALL SIMULATION':'AMBER · Checking in'):(data.enabled?'Safety · '+data.health:'Safety monitoring off');
  $('safetyDetail').textContent=active?`${i.reason}. ${i.evidence} Event ${new Date(i.end*1000).toLocaleTimeString()}. Monitoring: ${data.health}. No external contact notified.`:i?i.reason+'. No external contact notified.':'Sampled video review; events can be missed. No external notifications.';
  for(const id of ['safetyOkay','safetyHelp','safetyAcknowledge'])$(id).disabled=!active;
  if(!active&&data.last_assessment)$('safetyDetail').textContent+=' Latest review: '+data.last_assessment.evidence;
  if(data.last_assessment?.observed_through){
    const age=Math.max(0,Date.now()/1000-data.last_assessment.observed_through);
    $('safetyDetail').textContent+=` Last reviewed frame: ${age.toFixed(1)} seconds ago.`;
  }
  $('safetyDetail').textContent+=` Unreviewed footage: ${monitor.reviewQueue.lag(monitorNow()).toFixed(1)} s; retained frames: ${monitor.reviewQueue.items.length}.`;
  if(monitor.reviewQueue.fault){$('safetyStatus').textContent='Safety coverage fault';$('safetyStatus').style.background='#b42318';$('safetyDetail').textContent+=' '+monitor.reviewQueue.fault;}
  if(data.storage_error)$('safetyDetail').textContent+=' Incident log could not be saved.';
  $('safetyAudio').textContent=safetyUI.audioError||(conversationEnabled?'Audio conversation is on; answer the check-in normally.':'To answer aloud, start audio conversation. You can always use the safety response buttons.');
}
async function safetyAction(action){
  const i=safetyUI.data?.incident;if(!i)return;
  const data=await api('safety/action',{incident_id:i.id,action});renderSafety(data);
  if(action==='okay'||action==='acknowledge'){safetyUI.delivery=null;await api('stop-speech',{announcement_id:i.announcement_id});}
}
action('safetyOkay',()=>safetyAction('okay'));
action('safetyHelp',()=>safetyAction('help'));
action('safetyAcknowledge',()=>safetyAction('acknowledge'));
action('safetySimulate',async()=>{
  const status=await api('status');
  if(!safetyCompatible(status))return;
  renderSafety(await api('safety/simulate',{}));
});
function safetyCompatible(s){
  if(s.safety_protocol===9&&Array.isArray(s.speech_records))return true;
  $('safetyStatus').style.background='#b42318';
  $('safetyStatus').textContent='Safety unavailable · restart app';
  $('safetyDetail').textContent='The running Python server is older than this page. Stop it with Control-C, run launch.command again, then refresh this page and reload the models.';
  $('safetyAudio').textContent='Check-ins cannot be verified until the server is restarted.';
  return false;
}
async function confirmSafetyReply(locale,aloud){
  const phrases={en:'Thanks for letting me know.',es:'Gracias por avisarme.',hi:'बताने के लिए धन्यवाद।',fr:'Merci de me l’avoir dit.'};
  const phrase=phrases[locale.split('_')[0]];
  const text=phrase||phrases.en;
  bubble('assistant',text);
  // Once a reply closes the incident, a new check-in has priority over this courtesy message.
  if(aloud){
    try{await speak(text,phrase?locale:'en_US');}
    catch(e){$('voiceStatus').textContent='Safety response recorded. Confirmation audio: '+e.message;}
  }
}
async function submitSafetyReply(prompt,source="typed"){
  const i=safetyUI.data?.incident;
  if(!i||i.state==='resolved')return false;
  safetyUI.submitting=true;
  try{
    const duringProfile=typeof careUI!=='undefined'&&!!careUI.session,locale=responseLocale(prompt);
    const d=await api('safety/reply',{incident_id:i.id,text:prompt,source,during_profile:duringProfile});
    if(d.deferred){
      chatStatus('Profile setup is paused. Tell me if you are okay or need help, or use a safety button.');return true;
    }
    await api('stop-speech',{announcement_id:i.announcement_id});safetyUI.delivery=null;
    bubble('user',prompt);$('chatInput').value='';
    if(d.completed){
      safetyUI.replyJob=null;safetyUI.audioError=null;renderSafety(d.safety);
      if(d.safety.incident?.state==='resolved')await confirmSafetyReply(locale,true);
      chatStatus('Safety response recorded.');
    }else{safetyUI.replyJob=d.job;safetyUI.replyLocale=locale;phase='running';chatStatus('Interpreting your safety response…');}
    return true;
  }finally{safetyUI.submitting=false;}
}
async function observeSafety(s){
  if(!safetyCompatible(s))return false;
  if(safetyUI.submitting)return true;
  if(safetyUI.busy)return false;
  safetyUI.busy=true;
  try{
    const now=performance.now();
    // Always consume job completion before another scheduler can overwrite status.
    safetyUI.lastPoll=now;
    let data=await api('safety');
    const enabled=monitor.enabled&&$('safetyEnabled').checked;
    const reachy=typeof ReachyDevice!=='undefined' && (await ReachyDevice.settings)?.enabled;
    const owner=reachy?ReachyDevice.monitorId:null;
    if(data.enabled!==enabled&&(!reachy||(owner&&monitor.enabled))){
      data=await api('safety/enabled',owner?{enabled,monitor_id:owner}:{enabled});
    }
    renderSafety(data);
    if(s.job===safetyUI.reviewJob&&['ready','error'].includes(s.phase)){
      if(s.result?.safety_trace?.status==='ok'&&safetyUI.reviewBatch?.epoch===monitor.epoch)
        monitor.reviewQueue.commit(safetyUI.reviewBatch.end);
      safetyUI.reviewBatch=null;
      safetyUI.reviewJob=null;
      safetyUI.lastReview=now;
      if(s.result?.safety_trace?.status==='ok'&&safetyUI.handledReview!==s.job){
        safetyUI.handledReview=s.job;
        const trace=s.result.safety_trace;
        $('latestObservation').textContent=trace.observation;
        $('observationStatus').textContent='Analyzed through '+new Date(trace.frame_times.at(-1)*1000).toLocaleTimeString();
        eventRecord('visual',trace.observation,trace.frame_times.at(-1));
        if(!trace.history_saved)$('historyStatus').textContent='Visual history could not be saved.';
      }
    }
    if(safetyUI.replyJob&&safetyUI.replyJob===s.job&&['ready','error'].includes(s.phase)){
      safetyUI.replyJob=null;
      if(s.phase==='error')chatStatus('I could not understand the safety response. Please say I am okay, or I need help.');
      else if(data.incident?.state==='resolved')
        await confirmSafetyReply(safetyUI.replyLocale,$('chatSpeak').checked&&!voicePending);
    }
    const i=data.incident,delivery=safetyUI.delivery;
    if(delivery&&i?.id===delivery.id&&i.announcement_id===delivery.announcement){
      const playback=(s.speech_records||[]).find(row=>row.id===delivery.speechId);
      if(playback?.state==='completed'){
        const updated=await api('safety/action',{incident_id:delivery.id,action:'delivered',announcement_id:delivery.announcement});
        safetyUI.delivery=null;safetyUI.audioError=null;renderSafety(updated);
        return true; // Never replay the stale announcement from this poll.
      }
      if(playback&&['interrupted','failed'].includes(playback.state)){
        safetyUI.delivery=null;
        safetyUI.audioError=playback.state==='failed'?'Safety voice playback failed; use the response buttons.':'Check-in interrupted; waiting for your response.';
        safetyUI.delivery={...delivery,failed:true};
      }
    }else if(delivery)safetyUI.delivery=null;
    const firstZiggyCheck=typeof useNamedVoice==='function'&&useNamedVoice()&&i?.attempt===1;
    if(i&&i.state!=='resolved'&&i.announcement&&!safetyUI.delivery&&(firstZiggyCheck||(!voicePending&&!isMicActive()))&&!safetyUI.replyJob){
      // Safety speech takes priority over queued assistant speech, even while GPU work continues.
      resetChatSpeech();discardVoiceReply=true;
      const attempt={id:i.id,announcement:i.announcement_id,started:now};
      safetyUI.delivery=attempt;
      try{
        const sent=await speak(i.announcement,'en_US','safety',{incident_id:i.id,announcement_id:i.announcement_id});
        if(safetyUI.delivery===attempt){attempt.speechId=sent.speech_id;safetyUI.audioError=null;}
      }catch(e){attempt.failed=true;safetyUI.audioError='Check-in audio failed. Use the response buttons. '+e.message;}
    }
    // Reserve an overdue safety slot at the next idle GPU boundary, even during speech capture.
    // Active GPU jobs finish; safety reply interpretation remains highest priority.
    const overdue=now-safetyUI.lastReview>=8000;
    if(!enabled||safetyUI.replyJob||localBusy||monitorBusy(s.phase)||!s.model||now-safetyUI.lastReview<250)return false;
    if(!overdue&&(monitor.pendingQuestion||voicePending||isMicActive()||chatJob||(typeof Companion!=='undefined'&&Companion.waiting)))return false;
    const chosen=monitor.reviewQueue.next();
    if(chosen.length<2)return false;
    if(monitorNow()-chosen[0].timestamp>119){monitor.reviewQueue.fault='Review backlog exceeds 120 seconds; coverage has stopped. Restart monitoring after investigating throughput.';return false;}
    const epoch=monitor.epoch;
    const submitted=await api('safety/review',{frames:chosen.map(f=>({frame:f.frame,captured_at:f.timestamp,camera_view:f.camera_view||'front'}))});
    safetyUI.reviewJob=submitted.job;
    safetyUI.reviewBatch={epoch,end:chosen.at(-1).timestamp};
    safetyUI.lastReview=now;phase='running';return true;
  }catch(e){$('safetyStatus').textContent='Safety unavailable';$('safetyStatus').style.background='#53616a';$('safetyDetail').textContent=e.message;return false;}
  finally{safetyUI.busy=false;}
}
