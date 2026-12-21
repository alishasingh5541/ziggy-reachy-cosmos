'use strict';
// Room actions share the existing camera, single inference worker, and exclusively owned head.
const Companion = (() => {
  let prefs=null, active=null, reserveUntil=0, direction=null, fixed=null, fixedVideo=null, fixedFrames=null, fixedLastFrame=0, ownsAudio=false, lastGesture=-Infinity;
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const incident=()=>safetyUI.data?.incident;
  const inCheckIn=()=>!!incident()&&incident().state!=='resolved';
  const status=text=>{const e=$('roomTaskStatus');if(e)e.textContent=text;};
  const warning=text=>{const e=$('viewWarning');if(e)e.textContent=text;};
  const addressHint=()=>openDialogue&&Date.now()/1000<listenUntil?'Conversation is open. Keep talking, or say “go to sleep”. After two quiet minutes I’ll wait for my name.':Date.now()/1000<listenUntil?'Listening for your question. You can speak without the name.':
    `Say “Hi ${prefs?.name||'Ziggy'}” to start a conversation. You can also say the name and question together.`;
  function updateAddressHint(){
    const element=$('addressHint'),hint=addressHint();
    if(element&&element.textContent!==hint)element.textContent=hint;
    if($('endDialogue'))$('endDialogue').hidden=!openDialogue;
    if($('askOnce'))$('askOnce').hidden=openDialogue;
  }
  window.addEventListener('reachy-view-warning',e=>warning(e.detail));

  let followUntil=0, lastVoice=-Infinity, followTimer=null, followWork=null, followEpoch=0;
  let temporaryFollowHead=false, followMoved=false, firstDirection=null, utteranceAttended=false, followStop=null;
  let gestureTimer=null, pendingGesture=null, gestureWork=null;
  const personTrack=new MonitorCore.PersonTrack();
  let calibration=null, handoff=null, floorTarget=null, floorTargetId=null;
  const dialogueActive=()=>openDialogue&&Date.now()/1000<listenUntil;
  function trackingActive(){return !!(prefs?.walk_follow&&monitor.enabled)||!!(prefs?.face_speaker&&conversationEnabled&&(dialogueActive()||performance.now()<followUntil));}
  function hearStart(){
    utteranceAttended=false;firstDirection=null;
    if(dialogueActive()&&!playbackActive&&!inCheckIn()&&performance.now()-lastGesture>4500)gesture('listen_cue');
    if(!prefs?.face_speaker||playbackActive||inCheckIn())return;
    lastVoice=performance.now();utteranceAttended=trackingActive();
    direction=api('reachy/direction').catch(()=>null);
    firstDirection=direction;
  }
  function hearLevel(level){
    if(!prefs?.face_speaker||playbackActive||!sessionCapture?.detector||level<sessionCapture.threshold)return;
    lastVoice=performance.now();
    if(utteranceAttended)followUntil=Math.max(followUntil,lastVoice+4000);
  }
  async function speakerSide(){
    const value=await direction;
    return value&&Date.now()/1000-value.at<15&&['left','right'].includes(value.view)?value.view:null;
  }
  function attend(){
    if(!prefs?.face_speaker||!conversationEnabled||inCheckIn())return;
    followUntil=performance.now()+12000;
    const epoch=followEpoch;
    const resume=()=>{
      if(epoch===followEpoch&&conversationEnabled&&!inCheckIn()&&!followWork&&!followTimer)tickFollow();
    };
    if(followStop)followStop.then(resume,()=>{});
    else resume();
  }
  function stopFollowing(resting=false,keepTrack=false){
    clearTimeout(gestureTimer);gestureTimer=null;pendingGesture=null;
    if(followStop)return followStop;
    followUntil=0;lastVoice=-Infinity;utteranceAttended=false;firstDirection=null;followEpoch++;
    if(!keepTrack&&(resting||!monitor.enabled))personTrack.reset();
    clearTimeout(followTimer);followTimer=null;
    followStop=(async()=>{
      if(followWork)await followWork;
      if(gestureWork)await gestureWork;
      if(temporaryFollowHead){temporaryFollowHead=false;await ReachyDevice.restAfterMonitoring();}
      else if(!resting&&followMoved&&ReachyDevice.headReady&&!ReachyDevice.headBusy){
        await ReachyDevice.headAction('follow_center').catch(e=>warning(e.message));
      }
      followMoved=false;
    })().finally(()=>{followStop=null;});
    return followStop;
  }
  function ensureFollowing(){
    if(!trackingActive()||inCheckIn()||active||handoff||monitor.starting||monitor.stopping||
       followStop||followWork||followTimer)return;
    tickFollow();
  }
  async function followSpeaker(epoch){
    const allowed=()=>epoch===followEpoch&&trackingActive()&&!active&&!inCheckIn()&&!handoff&&!monitor.starting&&!monitor.stopping;
    if(!allowed())return;
    const first=firstDirection;firstDirection=null;
    const social=prefs.face_speaker&&conversationEnabled&&(dialogueActive()||performance.now()<followUntil);
    const voiced=social&&!playbackActive&&(!!first||performance.now()-lastVoice<1500);
    if(!stream&&!voiced)return;
    if(!ReachyDevice.headReady&&!monitor.enabled&&social){
      await ReachyDevice.raiseForMonitoring(()=>stopFollowing().catch(e=>warning(e.message)));
      temporaryFollowHead=true;
    }
    if(!allowed()||!ReachyDevice.headReady||ReachyDevice.headBusy)return;
    const at=Date.now(),pose={...ReachyDevice.headAngles};
    const sound=async()=>{
      if(!voiced)return null;
      const onset=first?await first:null;
      return onset&&at/1000-onset.at<2?onset:api('reachy/direction').catch(()=>null);
    };
    const sight=async()=>{
      if(!stream)return [];
      try{return (await api('companion/person-targets',{frame:jpeg($('video'),384).frame})).people||[];}
      catch{return [];}
    };
    const [bearing,people]=await Promise.all([sound(),sight()]);
    if(!allowed()||ReachyDevice.headBusy||Date.now()-at>1500||ReachyDevice.headAngles.yaw!==pose.yaw)return;
    const target=personTrack.observe(people,pose,at,calibration,social);
    // Losing a face or hearing a bystander once should not pull us away from the resident.
    const audio=!target&&!people.length&&!personTrack.observedSince(at,3000)&&voiced?bearing?.offset:null;
    if(!target&&!Number.isFinite(audio))return;
    const yaw=target?target.yaw:audio, pitch=target?target.pitch:0;
    const step=Math.abs(yaw)<5?0:Math.max(-12,Math.min(12,Math.round(yaw)));
    const tilt=Math.abs(pitch)<3?0:Math.max(-5,Math.min(5,Math.round(pitch)));
    if(!step&&!tilt&&!followMoved)return;
    const result=await ReachyDevice.headAction('follow/'+step+'/'+tilt+'/'+(fixedVideo?'fixed':'room'));
    followMoved=Math.abs(result.yaw)>3||Math.abs(result.pitch||0)>2;
  }
  function tickFollow(){
    followTimer=null;
    if(!trackingActive()||inCheckIn()){
      stopFollowing().catch(e=>warning(e.message));return;
    }
    const epoch=followEpoch;
    followWork=followSpeaker(epoch).catch(e=>{
      if(epoch!==followEpoch)return;
      if(!ReachyDevice.headReady&&!monitor.enabled){followUntil=0;followEpoch++;}
      if(!inCheckIn()&&!e.message.includes('paused'))warning(e.message);
    }).finally(()=>{
      followWork=null;
      if(epoch===followEpoch)followTimer=setTimeout(tickFollow,320);
    });
  }
  function cancel(){
    const old=active;
    if(old){old.cancelled=true;api('companion/cancel',{identity:old.id}).catch(()=>{});}
  }
  function check(task){
    const expired=task.incidentId&&(!inCheckIn()||incident()?.id!==task.incidentId);
    if(task.cancelled||expired||(inCheckIn()&&task.kind!=='floor'))throw Error('Room task stopped. Safety has priority.');
  }
  function jpeg(video,edge=1024){
    const image=ReachyDevice.cameraImage(video);
    const width=image?.videoWidth||image?.displayWidth,height=image?.videoHeight||image?.displayHeight;
    if(!width||!height||image.readyState<2)throw Error('A live camera view is required.');
    const scale=Math.min(1,edge/Math.max(width,height));
    const c=document.createElement('canvas');
    c.width=Math.round(width*scale);c.height=Math.round(height*scale);
    c.getContext('2d').drawImage(image,0,0,c.width,c.height);
    return {frame:c.toDataURL('image/jpeg',.82),captured_at:Date.now()/1000};
  }
  async function freshFrame(edge){
    const video=$('video'),position=()=>ReachyDevice.cameraFrameSource?.frame?ReachyDevice.cameraFrameSource.count:video.currentTime;
    const before=position();
    const deadline=performance.now()+750;
    while(position()===before&&performance.now()<deadline)await delay(25);
    if(position()===before)throw Error('The camera did not deliver a fresh frame.');
    return jpeg(video,edge);
  }
  async function inspect(task,view,shot){
    check(task);
    const body={identity:task.id, task:task.kind, subject:task.subject, locale:task.locale, view,...shot};
    const end=performance.now()+22000;

    try{
      while(performance.now()<end){
        check(task);
        reserveUntil=performance.now()+350;
        const r=await fetch('/api/companion/inspect',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        if(r.status===409){await delay(170);continue;}
        const value=await r.json();
        if(!r.ok)throw Error(typeof value.detail==='string'?value.detail:'The visual request failed.');
        check(task);return value;
      }
      throw Error('The vision model is busy. Please try again.');
    }finally{reserveUntil=0;}
  }
  async function glance(task,action){
    check(task);
    const previous=jpeg($('video'),640);
    const command=action==='floor'?(task.kind==='floor'?'floor/'+(floorTarget??0):'table'):action;
    const shot=await ReachyDevice.headAction(command,()=>freshFrame(task.kind==='document'?1280:960));
    check(task);
    if(!shot?.frame)throw Error('Could not capture that view.');
    const now=await freshFrame(640);
    // No frames are saved. A moved person is not enough to establish camera motion.
    const alignment=await api('companion/alignment',{before:previous.frame,after:now.frame});
    if(alignment.status==='shifted')warning('The returning camera view shifted. Check the room view and confirm its position.');
    task.alignment=alignment;
    return shot;
  }
  async function run(kind,subject='',locale='en_US',requestedView='front',incidentId=null,prompt=''){
    if(active){status('A room task is in progress. Use Stop room task to end it.');return;}
    if(inCheckIn()&&kind!=='floor'){status('A safety check-in is active.');return;}
    const task={id:crypto.randomUUID(),kind,subject:subject.trim(),locale,incidentId,prompt,cancelled:false};
    active=task;
    let temporaryHead=false,openedCamera=false;
    try{
      await stopFollowing();
      if(monitor.starting||monitor.stopping)throw Error('Wait for the monitoring head movement to finish.');
      status('Checking the camera view…');$('roomCancel').disabled=false;
      if(!ReachyDevice.headReady){
        await ReachyDevice.raiseForMonitoring(reason=>{cancel();warning(reason);});
        temporaryHead=true;
      }
      check(task);
      if(!stream){await startCamera('reachy');openedCamera=!!stream;}
      if(!stream)throw Error('Reachy camera is unavailable.');
      check(task);
      let view='front',shot;
      if(kind==='floor'){
        view='floor';shot=await glance(task,'floor');
      }else if(kind==='document'){
        const side=prefs.face_speaker?await speakerSide():null;
        if(side){view='speaker';shot=await glance(task,'speaker_'+side);}
      }else{throw Error('Unknown room action.');}
      const result=await inspect(task,view,shot||await freshFrame(kind==='document'?1280:1024));
      const text=result.text;
      check(task);status(text);bubble('assistant',text);
      if(!incidentId&&task.prompt){
        conversationHistory.push({role:'user',content:task.prompt},{role:'assistant',content:text});
        while(conversationHistory.length>8)conversationHistory.splice(0,2);
      }
      if($('chatSpeak').checked&&!inCheckIn()&&!incidentId){await speak(text,locale);spokenReplyStarted();}
      return text;
    }catch(e){status(e.message);return null;}
    finally{
      try{if(temporaryHead)await ReachyDevice.restAfterMonitoring();}
      catch(e){warning(e.message);}
      if(openedCamera&&!monitor.enabled)stopCamera();
      $('roomCancel').disabled=true;active=null;
      if(dialogueActive())attend();
    }
  }
  function gesture(kind){
    if(!prefs?.gestures||inCheckIn()||!conversationEnabled)return;
    if(pendingGesture?.kind===kind)return;
    pendingGesture={kind,until:performance.now()+4000};
    if(gestureTimer)return;
    function tryGesture(){
      gestureTimer=null;
      if(!pendingGesture||!conversationEnabled||inCheckIn()||!prefs.gestures||performance.now()>pendingGesture.until){
        pendingGesture=null;return;
      }
      if(active||!ReachyDevice.headReady||ReachyDevice.headBusy||performance.now()-lastGesture<1400){
        gestureTimer=setTimeout(tryGesture,180);return;
      }
      const command=pendingGesture.kind;pendingGesture=null;lastGesture=performance.now();
      gestureWork=ReachyDevice.headAction(command).catch(()=>{}).finally(()=>{gestureWork=null;});
    }
    tryGesture();
  }
  let lastBeat=-Infinity, beatSide='left';
  function speechMotion(records){
    const voice=records.at(-1),now=performance.now();
    if(!prefs?.gestures||active||inCheckIn()||!ReachyDevice.headReady||ReachyDevice.headBusy||
       voice?.state!=='playing'||!voice.articulating||voice.purpose!=='conversation'||
       now-Math.max(lastBeat,lastGesture)<1400)return;
    lastBeat=now;beatSide=beatSide==='left'?'right':'left';
    gestureWork=ReachyDevice.headAction('speech_beat/'+voice.id+'/'+beatSide)
      .catch(e=>{if(!e.message.includes('paused'))warning(e.message);})
      .finally(()=>{gestureWork=null;});
  }
  function acknowledge(wake=false){if(wake)gesture('listen_cue');}
  function spokenReplyStarted(prompt=''){
    const social=/^(?:(?:oh|well)[, ]+)?(?:thank(?:s| you)(?: so much)?|muchas gracias|gracias|merci|धन्यवाद|शुक्रिया)[!. ,।]*$/iu;
    gesture(social.test(prompt.trim())?'happy_cue':'reply_cue');
  }
  async function spokenCue(locale){
    if(!prefs?.spoken_cue||!$('chatSpeak').checked||inCheckIn())return;
    const line={es:'Te escucho.',hi:'मैं सुन रही हूँ।'}[locale.split('_')[0]]||'I’m listening.';
    await speak(line,locale);
  }
  async function route(prompt,locale,spoken){
    if(!ReachyDevice.enabled||careUI.session)return false;
    const epoch=voiceEpoch;
    const previous=conversationHistory.findLast(turn=>turn.role==='user');
    const {task,subject,view}=await api('companion/intent',{text:prompt,previous_question:previous?.content.slice(0,300)||''});
    if(epoch!==voiceEpoch||inCheckIn())return true;
    if(task==='chat'){
      if(spoken)attend();
      return false;
    }
    bubble('user',prompt);$('chatInput').value='';run(task,subject,locale,view,null,prompt);
    return true;
  }
  let floorIncident=null;
  function safetyUpdate(data){
    const i=data.incident;
    if(active?.incidentId&&(!i||i.id!==active.incidentId||i.state==='resolved')&&!active.cancelled)cancel();
    if(!i||i.state==='resolved'){floorIncident=null;floorTarget=null;floorTargetId=null;return;}
    if(floorTargetId!==i.id){floorTargetId=i.id;floorTarget=personTrack.floorBearing(Number.isFinite(i.end)?i.end*1000:Date.now());}
    if(listenUntil){listenUntil=0;openDialogue=false;dialogueSpeechId=null;}
    if(followUntil||followTimer||followWork)stopFollowing().catch(e=>warning(e.message));
    if(active&&active.kind!=='floor'&&!active.cancelled)cancel();
    // A supplemental view follows delivery; the check-in and its timeout run independently.
    if(prefs?.floor_followup&&monitor.enabled&&i.awaiting_response&&i.deadline&&i.attempt===1&&!active&&
       /fall|down/i.test(i.hazard||'')&&floorIncident!==i.id&&ReachyDevice.headReady&&!ReachyDevice.headBusy){
      floorIncident=i.id;run('floor','','en_US','floor',i.id);
    }
  }
  async function beginListening(){
    ensureFollowing();
    if(prefs?.listen_with_video&&oneShotMic){oneShotMic=false;ownsAudio=true;}
    if(prefs?.listen_with_video&&!conversationEnabled){
      await startRecording(true);
      ownsAudio=conversationEnabled;
      if(ownsAudio)monitorMessage('Video monitoring is on. '+addressHint());
    }
  }
  async function endListening(){
    await stopFollowing(true);
    if(ownsAudio){ownsAudio=false;if(conversationEnabled)await stopAudioConversation();}
  }
  function beforeReminder(){
    if(prefs?.gestures&&ReachyDevice.headReady&&!ReachyDevice.headBusy&&!inCheckIn())
      ReachyDevice.headAction('cue').catch(()=>{});
  }
  function robotFramesFresh(){
    return ReachyDevice.headReady&&ReachyDevice.frameAge<1000&&stream?.active&&
      stream.getVideoTracks().some(t=>t.readyState==='live');
  }
  async function switchToReachy(reason, startup=false){
    if(handoff)return handoff;
    const epoch=monitor.epoch;
    const owner=()=>epoch===monitor.epoch&&!monitor.stopping&&(startup||monitor.enabled);
    const work=async()=>{
      if(!prefs?.camera_fallback)throw Error(reason+' Select Reachy camera and restart monitoring.');
      warning(reason+' Checking the Reachy camera.');
      const end=performance.now()+9000;
      await stopFollowing(true,true);
      while(owner()&&(ReachyDevice.headBusy||!robotFramesFresh())&&performance.now()<end)await delay(80);
      if(!owner())return;
      if(ReachyDevice.headBusy||!robotFramesFresh())throw Error(reason+' No verified Reachy view is available.');
      // Complete the switch before optional recentering. An open incident keeps its owner and timeout.
      releaseFixed();monitor.lastGrey=null;
      if($('fixedCamera'))$('fixedCamera').disabled=true;
      if($('listFixedCameras'))$('listFixedCameras').disabled=true;
      warning(reason+' Safety monitoring is using Reachy.');
      if(!inCheckIn()&&ReachyDevice.view!=='front')
        await ReachyDevice.headAction('follow_center').catch(e=>warning('Using Reachy. '+e.message));
    };
    handoff=work().finally(()=>{handoff=null;});
    return handoff;
  }
  function lostFixed(reason){
    if(handoff||!monitor.enabled||monitor.stopping)return;
    switchToReachy(reason).catch(e=>{
      if(!monitor.enabled||monitor.stopping)return;
      stopMonitoring().finally(()=>warning(e.message));
    });
  }
  async function safetyCamera(){
    const id=$('fixedCamera')?.value;
    if($('listFixedCameras'))$('listFixedCameras').disabled=true;
    if(!id){if($('fixedCamera'))$('fixedCamera').disabled=true;return;}
    let media,v;
    try{
      media=await navigator.mediaDevices.getUserMedia({audio:false,video:{deviceId:{exact:id},width:{ideal:1280},height:{ideal:720}}});
      v=document.createElement('video');v.muted=true;v.playsInline=true;v.srcObject=media;
      await v.play();
    }catch(error){
      media?.getTracks().forEach(t=>t.stop());
      const advice=error.name==='NotAllowedError'?'Allow camera access in your browser and retry.':'Check that it is connected and available.';
      await switchToReachy('The selected fixed safety camera could not open. '+advice,true);
      return;
    }
    fixed=media;fixedVideo=v;fixedLastFrame=performance.now();
    fixedFrames=new CameraFrameSource(media.getVideoTracks()[0],()=>captureHiddenCameraFrame(true));
    function frameArrived(){
      if(v!==fixedVideo)return;
      fixedLastFrame=performance.now();
      v.requestVideoFrameCallback(frameArrived);
    }
    if(v.requestVideoFrameCallback)v.requestVideoFrameCallback(frameArrived);
    media.getVideoTracks()[0].onended=()=>{if(v===fixedVideo)lostFixed('The fixed safety camera disconnected.');};
    $('fixedCamera').disabled=true;
  }
  function safetyView(){
    if(handoff)return null;
    if(fixedVideo?.requestVideoFrameCallback&&performance.now()-Math.max(fixedLastFrame,fixedFrames?.arrived||0)>3000){
      lostFixed('The fixed safety camera stopped delivering frames.');
      return null;
    }
    if(fixedFrames?.frame&&(document.hidden||performance.now()-fixedLastFrame>1000))
      return performance.now()-fixedFrames.arrived<1000?fixedFrames.frame:null;
    return fixedVideo||$('video');
  }
  function releaseFixed(){
    fixedFrames?.close();fixedFrames=null;
    if(fixed)for(const t of fixed.getTracks()){t.onended=null;t.stop();}
    if(fixedVideo){fixedVideo.pause();fixedVideo.srcObject=null;}
    fixed=null;fixedVideo=null;if($('fixedCamera'))$('fixedCamera').disabled=false;
    if($('listFixedCameras'))$('listFixedCameras').disabled=false;
  }
  async function listCameras(){
    const list=$('fixedCamera');
    const devices=(await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='videoinput'&&d.deviceId);
    if(monitor.starting||monitor.enabled||monitor.stopping||list.disabled)return;
    const saved=list.value;
    list.replaceChildren(new Option('Reachy camera',''),...devices.map((d,i)=>new Option(d.label||`Mac camera ${i+1}`,d.deviceId)));
    if(saved&&!devices.some(d=>d.deviceId===saved))list.add(new Option('Selected fixed camera unavailable',saved));
    list.value=saved;
  }
  async function authorizeFixedCamera(){
    const message=$('robotConfigStatus');
    try{
      await listCameras();
      if($('fixedCamera').options.length===1){
        message.textContent='Allow camera access in Chrome to see cameras connected to the Mac.';
        const permission=navigator.mediaDevices.getUserMedia({video:true,audio:false}).then(async preview=>{
          preview.getTracks().forEach(track=>track.stop());
          await listCameras();
        });
        await Promise.race([permission,delay(7000)]);
        if($('fixedCamera').options.length===1)return;
      }
      message.textContent=$('fixedCamera').options.length>1?'Choose the fixed safety camera and save settings.':'No additional camera was found.';
    }catch(e){message.textContent='Camera access: '+e.message;}
  }
  function bindVolume(device){
    const slider=$(device+'Level'),label=$(device+'Percent'),path='companion/volume/'+device;
    let revision=0,pending=Promise.resolve(),writes=0;
    function show(value){
      slider.value=value;label.textContent=value+'%';slider.setAttribute('aria-valuetext',value+' percent');
    }
    async function refresh(){
      if(writes)return;
      const version=++revision;
      try{
        const result=await api(path);
        if(version===revision){show(result.volume);slider.disabled=false;}
      }catch(e){if(version===revision){label.textContent='Unavailable';slider.disabled=true;}}
    }
    slider.oninput=()=>{revision++;show(slider.value);};
    slider.onchange=()=>{
      const volume=Number(slider.value),version=++revision;writes++;
      pending=pending.then(async()=>{
        try{
          const applied=await api(path,{volume});
          if(version===revision){show(applied.volume);$('volumeMessage').textContent='';}
        }catch(e){$('volumeMessage').textContent=e.message;label.textContent='Read current levels to retry';}
        finally{writes--;}
      });
    };
    return refresh;
  }
  async function initialize(){
    if(!(await ReachyDevice.settings).enabled)return;
    prefs=await api('companion/preferences');
    const panel=$('reachyStatus').closest('section');
    panel.insertAdjacentHTML('beforeend',`
      <div class="controls"><button type="button" id="askOnce">Ask one question without the name</button><button id="endDialogue" class="secondary" type="button" hidden>End conversation</button></div>
      <p id="addressHint" role="status"></p><p id="viewWarning" role="status"></p>
      <fieldset class="speakerLevels"><legend>Speaker volume</legend>
        <label for="reachyLevel">Reachy <output id="reachyPercent" for="reachyLevel"></output></label>
        <input type="range" id="reachyLevel" min="0" max="100" step="1" disabled>
        <label for="macLevel">Mac Studio <output id="macPercent" for="macLevel"></output></label>
        <input type="range" id="macLevel" min="0" max="100" step="1" disabled>
        <small>Changes the device volume. Choose the speaker for replies in Companion settings.</small>
        <button type="button" class="secondary" id="refreshVolume">Read current levels</button>
        <span id="volumeMessage" role="status"></span>
      </fieldset>
      <div class="controls">
      <button id="roomRun" type="button">Read this letter</button><button id="roomCancel" class="secondary" disabled>Stop room task</button></div>
      <p id="roomTaskStatus" role="status"></p>
      <details><summary>Companion settings</summary>
      <div class="controls"><label>Companion name <input id="robotName" maxlength="32" required></label>
      <label>Spoken replies <select id="robotSpeaker"><option value="reachy">Reachy speaker</option><option value="mac">Mac Studio speaker</option></select></label>
      <label>Safety camera <select id="fixedCamera"><option value="">Reachy camera</option></select></label><button id="listFixedCameras" type="button" class="secondary">Find attached cameras</button></div>
      <label><input type="checkbox" id="robotListen"> Listen for my companion’s name when I start video monitoring</label>
      <label><input type="checkbox" id="robotGestures"> Gentle head and antenna gestures</label>
      <label><input type="checkbox" id="robotCue"> Spoken acknowledgment for addressed questions</label>
      <label><input type="checkbox" id="robotFace"> Follow the speaker during an addressed conversation</label>
      <label><input type="checkbox" id="robotWalk"> Follow a person walking during monitoring, including in silence</label>
      <label><input type="checkbox" id="robotFallback"> Use Reachy if the selected fixed safety camera disconnects</label>
      <label><input type="checkbox" id="robotFloor"> Take an additional floor view after a fall check-in is delivered</label>
      <div class="controls"><button id="robotSave">Save settings</button><button id="roomRecheck" class="secondary">Confirm current room view</button>
      </div>
      <p id="robotConfigStatus" role="status"></p></details>`);
    const fields={listen_with_video:'robotListen',gestures:'robotGestures',spoken_cue:'robotCue',face_speaker:'robotFace',walk_follow:'robotWalk',camera_fallback:'robotFallback',floor_followup:'robotFloor'};
    function render(){
      $('reachyHeading').textContent=prefs.name+' · Reachy Mini';
      $('robotName').value=prefs.name;$('robotSpeaker').value=prefs.speaker;
      for(const [key,id] of Object.entries(fields))$(id).checked=prefs[key];
      updateAddressHint();
      $('chatStatus').textContent=conversationEnabled?addressHint():'Start audio conversation to listen, or ask one question above.';
    }
    render();
    api('reachy/calibration').then(value=>{calibration=value;}).catch(()=>{});
    $('endDialogue').onclick=()=>endDialogue().catch(e=>warning(e.message));
    $('askOnce').onclick=async()=>{
      $('askOnce').disabled=true;
      try{await askOnce();updateAddressHint();}
      catch(e){warning(e.message);}
      finally{$('askOnce').disabled=false;}
    };
    const refreshers=['reachy','mac'].map(bindVolume);
    const refreshVolumes=()=>Promise.all(refreshers.map(refresh=>refresh()));
    $('refreshVolume').onclick=refreshVolumes;
    window.addEventListener('focus',refreshVolumes);refreshVolumes();
    $('listFixedCameras').onclick=authorizeFixedCamera;
    const savedCamera=localStorage.getItem('ziggy.fixedCamera');
    if(savedCamera){$('fixedCamera').add(new Option('Saved fixed camera',savedCamera));$('fixedCamera').value=savedCamera;}
    listCameras().catch(()=>{});
    $('autoSpeak').checked=false;$('autoSpeak').disabled=true;
    $('robotSave').onclick=async()=>{
      try{
        const input={name:$('robotName').value,speaker:$('robotSpeaker').value};
        for(const [key,id] of Object.entries(fields))input[key]=$(id).checked;
        const renamed=prefs.name!==input.name;
        prefs=await api('companion/preferences',input);
        if(renamed||(!prefs.face_speaker&&!prefs.walk_follow))await stopFollowing();
        if(renamed){listenUntil=0;openDialogue=false;dialogueSpeechId=null;}
        localStorage.setItem('ziggy.fixedCamera',$('fixedCamera').value);render();
        $('robotConfigStatus').textContent='Settings saved on this Mac.';
      }catch(e){$('robotConfigStatus').textContent=e.message;}
    };
    $('roomRun').onclick=()=>run('document','',responseLocale());
    $('roomCancel').onclick=()=>{cancel();status('Stopping room task and returning to the monitoring view…');};
    $('roomRecheck').onclick=async()=>{try{const r=await ReachyDevice.headAction('recheck');warning(r.imu?'Room view confirmed.':'Room view confirmed; tilt sensor unavailable.');}catch(e){warning(e.message);}};
  }
  document.addEventListener('DOMContentLoaded',()=>initialize().catch(e=>{const el=$('reachyStatus');if(el)el.textContent=e.message;}));
  return {run,route,ensureFollowing,speechMotion,spokenCue,spokenReplyStarted,acknowledge,cancel,safetyUpdate,beforeReminder,hearStart,hearLevel,attend,stopFollowing,addressHint,updateAddressHint,safetyCamera,safetyView,releaseFixed,beginListening,endListening,
    get fixedVideo(){return fixedVideo;},get fixedFrameSource(){return fixedFrames;},get waiting(){return performance.now()<reserveUntil;},get busy(){return !!active;}};
})();
