'use strict';
const careUI={session:null,profile:null,cloud:null,reminders:[],busy:false};
function renderCare(profile){
  careUI.profile=profile;
  if($('careLanguage'))$('careLanguage').value=profile.reminder_locale||'en_US';
  $('careLocation').value=profile.location||'';
  $('careName').value=profile.name||'';$('careWake').value=profile.wake||'';
  $('careSleep').value=profile.sleep||'';$('careZone').value=profile.time_zone;
  $('careReminders').value=profile.reminders.map(r=>`${r.label} | ${r.at}`).join('\n');
  $('careStatus').textContent=profile.name?`Local profile: ${profile.name}. ${profile.reminders.length} daily reminder(s).`:'Optional. Your profile stays on this Mac.';
}
function acceptCareResult(result){
  if(result.draft){renderCare(result.draft);$('careStatus').textContent='Draft only — say yes at the final readback, or review and save below.';}
  if(result.profile)renderCare(result.profile);
  if(result.done){careUI.session=null;$('careCancel').hidden=true;}
}
action('careStart',async()=>{
  if(isBusy())throw Error('Wait for the current turn, then start setup.');
  const r=await api('care/start',{time_zone:Intl.DateTimeFormat().resolvedOptions().timeZone});
  careUI.session=r.session;$('careCancel').hidden=false;
  bubble('assistant',r.text);$('careStatus').textContent='Setup in progress. Say your companion’s name once, then answer each question. You can also type in Conversation.';
  if(!conversationEnabled)await startRecording();
  if($('chatSpeak').checked)await speak(r.text,'en_US');
});
action('careCancel',async()=>{
  const job=currentConversationJob();
  careUI.session=null;$('careCancel').hidden=true;
  chatVersion++;voiceEpoch++;resetChatSpeech();chatJob=null;chatPending=null;
  await cancelConversationWork(job);renderCare((await api('care')).profile);
});
action('careSave',async()=>{
  const reminders=$('careReminders').value.split('\n').filter(l=>l.trim()).map(line=>{
    const match=line.match(/^(.+)\|\s*((?:[01]\d|2[0-3]):[0-5]\d)\s*$/);
    if(!match)throw Error('Use one reminder per line: name | HH:MM (24-hour time).');
    return {label:match[1].trim(),at:match[2]};
  });
  const profile={name:$('careName').value.trim(),location:$('careLocation').value.trim(),wake:$('careWake').value,sleep:$('careSleep').value,
    time_zone:$('careZone').value.trim(),reminder_locale:$('careLanguage')?.value||'en_US',reminders};
  if(!$('careConfirm').checked)throw Error('Confirm the displayed profile and reminder times before saving.');
  const saved=await api('care/save',{profile,confirmed:true});
  careUI.session=null;$('careCancel').hidden=true;renderCare(saved.profile);$('careConfirm').checked=false;
});
action('careDelete',async()=>{
  if(!confirm('Delete the saved local profile and all its reminders?'))return;
  careUI.session=null;careUI.reminders=[];$('careCancel').hidden=true;
  renderCare((await api('care/delete',{})).profile);renderReminders();
});
function renderReminders(){
  const box=$('careDue');box.replaceChildren();
  for(const r of careUI.reminders){
    const row=document.createElement('div');row.className='bubble assistant';
    const text=document.createElement('p');text.textContent=r.text;row.append(text);
    const button=document.createElement('button');button.className='secondary';button.textContent='Dismiss reminder';
    button.onclick=async()=>{try{await api('care/dismiss',{identity:r.id});careUI.reminders=careUI.reminders.filter(x=>x.id!==r.id);renderReminders();}catch(e){$('careStatus').textContent=e.message;}};
    row.append(button);box.append(row);
  }
}
async function pollCare(){
  if(careUI.busy)return;careUI.busy=true;
  try{
    const r=await api('care/reminders',{});careUI.reminders.push(...r.reminders);renderReminders();
    const active=safetyUI.data?.incident&&safetyUI.data.incident.state!=='resolved';
    if(!active&&!careUI.session&&!voicePending&&!isMicActive()&&!chatJob&&!chatSpeech&&!playbackActive){
      const next=careUI.reminders.find(x=>!x.spoken);
      if(next){if(typeof Companion!=='undefined')Companion.beforeReminder();await speak(next.text,next.locale||'en_US','reminder',null,next.id);next.spoken=true;}
    }
  }catch(e){$('careStatus').textContent='Reminders: '+e.message;}
  finally{careUI.busy=false;}
}
function startCloudAnswer(identity,pending){
  const request={identity,pending,version:chatVersion,epoch:voiceEpoch};
  careUI.cloud=request;pending.node.textContent='Checking Gemini…';
  resetChatSpeech();chatStatus('Gemini is answering. Local monitoring continues.');
  async function check(){
    if(careUI.cloud!==request||request.version!==chatVersion||request.epoch!==voiceEpoch)return;
    try{
      const result=await api('gemini/answer/'+identity);
      if(careUI.cloud!==request||request.version!==chatVersion||request.epoch!==voiceEpoch)return;
      if(result.state==='running'){setTimeout(check,400);return;}
      careUI.cloud=null;pending.node.textContent=(result.provider?'Gemini · ':'')+result.text;
      for(const source of result.sources||[]){
        const link=document.createElement('a');link.href=source.url;link.textContent=source.title;
        link.target='_blank';link.rel='noopener noreferrer';pending.node.append(document.createElement('br'),link);
      }
      conversationHistory.push({role:'user',content:pending.prompt},{role:'assistant',content:result.text.slice(0,2000)});
      while(conversationHistory.length>8||conversationHistory.reduce((n,t)=>n+t.content.length,0)>8000)conversationHistory.splice(0,2);
      $('routeStatus').textContent=result.provider?`Gemini cloud answer · ${result.seconds}s · public lookup`:'Gemini unavailable';
      if(result.state==='ready'&&$('chatSpeak').checked&&!voicePending&&!chatJob&&!(safetyUI.data?.incident&&safetyUI.data.incident.state!=='resolved')){
        await speak(result.text,responseLocale(result.text));
        if(useNamedVoice())Companion.spokenReplyStarted(pending.prompt);
      }
    }catch(e){pending.node.textContent='Cloud reply unavailable. Local monitoring continues.';careUI.cloud=null;}
  }
  check();
}
$('geminiEnabled').onchange=async()=>{
  if(!$('geminiEnabled').checked&&careUI.cloud){careUI.cloud.pending.node.textContent='Cloud reply cancelled.';careUI.cloud=null;}
  try{const s=await api('gemini',{enabled:$('geminiEnabled').checked});$('geminiEnabled').checked=s.enabled;}
  catch(e){$('geminiEnabled').checked=false;$('geminiStatus').textContent=e.message;}
};
async function initializeCare(){
  try{renderCare((await api('care')).profile);const s=await api('gemini');$('geminiEnabled').checked=s.enabled;
    $('geminiStatus').textContent=`${s.model} · up to ${s.daily_limit} requests/day. API charges may apply. Public lookups can include your saved city for weather and events. Camera, audio and other profile details stay on this Mac.`;}
  catch(e){$('careStatus').textContent=e.message;}
}
initializeCare();setInterval(pollCare,5000);
