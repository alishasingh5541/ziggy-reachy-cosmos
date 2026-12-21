'use strict';
// Chrome can stop painting a hidden video while its camera is still delivering frames.
// Keep one decoded frame. The preview and safety paths can read it synchronously.
class CameraFrameSource {
  constructor(track,onFrame){
    this.frame=null;this.arrived=0;this.count=0;
    if(typeof MediaStreamTrackProcessor!=='function')return;
    try{
      this.track=track.clone();
      this.reader=new MediaStreamTrackProcessor({track:this.track,maxBufferSize:1}).readable.getReader();
      this.read(this.reader,onFrame);
    }catch{this.close();}
  }
  async read(reader,onFrame){
    try{
      while(this.reader===reader){
        const {value,done}=await reader.read();if(done)break;
        if(this.reader!==reader){value.close();break;}
        this.frame?.close();this.frame=value;this.arrived=performance.now();this.count++;
        onFrame();
      }
    }catch{/* The freshness watchdog handles a stopped source. */}
    finally{reader.releaseLock();}
  }
  close(){
    const reader=this.reader;this.reader=null;reader?.cancel().catch(()=>{});
    this.track?.stop();this.track=null;this.frame?.close();this.frame=null;this.arrived=0;
  }
}
// Robot media comes straight over the cable; localhost only proxies signaling.
const ReachyDevice = (() => {
  let config, pc, socket, session, connecting, media, leases=[], timer, pendingIce=[], audioSink;
  let generation=0;
  let lastFrameAt=0, frames=0, startedAt=0, lastPresented=0, cameraFrames=null, videoStarted=0;
  const settings=fetch('/api/reachy/config').then(r=>r.json()).then(c=>config=c);
  const note=text=>{const e=document.getElementById('reachyStatus');if(e)e.textContent=text;};
  function close(reason){
    generation++;
    releaseVideo();
    clearInterval(timer);timer=null;
    if(socket?.readyState===WebSocket.OPEN&&session)socket.send(JSON.stringify({type:'endSession',sessionId:session}));
    if(socket)socket.onclose=null;
    if(pc)pc.onconnectionstatechange=null;
    socket?.close();pc?.close();socket=null;pc=null;media=null;session=null;pendingIce=[];
    if(audioSink){audioSink.pause();audioSink.srcObject=null;audioSink=null;}
    for(const track of leases){track.stop();track.dispatchEvent(new Event('ended'));}
    leases=[];if(reason)note(reason);
  }
  const send=message=>socket.send(JSON.stringify(message));
  function allowed(candidate){
    // Accept only the robot's wired host candidate. No Wi-Fi or cloud relay.
    const fields=(candidate||'').replace(/^a=/,'').trim().split(/\s+/);
    return fields[4]===config.host&&fields[7]==='host';
  }
  async function connect(){
    if(media&&pc?.connectionState==='connected')return;
    if(connecting)return connecting;
    connecting=new Promise((resolve,reject)=>{
      close();media=new MediaStream();frames=0;lastPresented=0;lastFrameAt=0;startedAt=performance.now();
      const mine=generation;
      pc=new RTCPeerConnection({iceServers:[]});
      const timeout=setTimeout(()=>fail(Error('Reachy camera connection timed out. Check Ethernet and power.')),15000);
      let settled=false;
      function fail(error){if(!settled){settled=true;clearTimeout(timeout);reject(error);}if(mine===generation)close(error.message);}
      function ready(){if(!settled&&pc?.connectionState==='connected'&&media.getVideoTracks().length&&media.getAudioTracks().length){
        // Chrome needs a playing media sink to clock remote audio into Web Audio.
        // Muted: the room microphone must never feed the Mac's loudspeakers.
        audioSink=new Audio();audioSink.muted=true;audioSink.srcObject=new MediaStream(media.getAudioTracks());
        audioSink.play().then(()=>{settled=true;clearTimeout(timeout);resolve();note('Reachy connected over Ethernet · camera and microphone ready');}).catch(fail);
      }}
      pc.ontrack=e=>{media.addTrack(e.track);ready();};
      pc.onicecandidate=e=>{if(e.candidate&&session)send({type:'peer',sessionId:session,ice:e.candidate.toJSON()});};
      pc.onconnectionstatechange=()=>{
        if(pc?.connectionState==='connected')ready();
        else if(['failed','closed','disconnected'].includes(pc?.connectionState))fail(Error('Reachy disconnected. Monitoring stopped; reconnect to continue.'));
      };
      socket=new WebSocket(`${location.protocol==='https:'?'wss':'ws'}://${location.host}/api/reachy/signaling`);
      socket.onerror=()=>fail(Error('Cannot reach Reachy over Ethernet.'));
      socket.onclose=()=>{if(pc)fail(Error('Reachy connection closed.'));};
      let messages=Promise.resolve();
      socket.onmessage=e=>{messages=messages.then(async()=>{
        if(mine!==generation)return;
        const m=JSON.parse(e.data);
        if(m.type==='welcome'){send({type:'setPeerStatus',roles:['listener'],meta:{name:'Ziggy-local'}});send({type:'list'});}
        else if(m.type==='list'){
          const producer=m.producers?.find(p=>p.meta?.name==='reachymini');
          if(!producer)throw Error('Reachy camera producer is unavailable.');
          send({type:'startSession',peerId:producer.id});
        }else if(m.type==='sessionStarted'){session=m.sessionId;}
        else if(m.type==='peer'){
          session=m.sessionId||session;
          if(m.sdp){
            const sdp={...m.sdp,sdp:m.sdp.sdp.split('\r\n').filter(line=>!line.startsWith('a=candidate:')||allowed(line)).join('\r\n')};
            await pc.setRemoteDescription(sdp);
            for(const ice of pendingIce)await pc.addIceCandidate(ice);pendingIce=[];
            const answer=await pc.createAnswer();await pc.setLocalDescription(answer);
            send({type:'peer',sessionId:session,sdp:{type:answer.type,sdp:answer.sdp}});
          }
          if(m.ice&&allowed(m.ice.candidate)){
            if(pc.remoteDescription)await pc.addIceCandidate(m.ice);else pendingIce.push(m.ice);
          }
        }else if(m.type==='error'||m.type==='sessionRejected'||m.type==='endSession')throw Error(m.details||m.reason||'Reachy session ended');
      }).catch(fail);};
    }).finally(()=>connecting=null);
    await connecting;
    timer=setInterval(()=>{
      leases=leases.filter(t=>t.readyState==='live');
      if(!leases.length){close('Reachy stopped.');return;}
      if(leases.some(t=>t.kind==='video')&&videoStarted&&performance.now()-Math.max(lastFrameAt,cameraFrames?.arrived||0,videoStarted)>3000)
        close('Reachy video stopped arriving. Check the Ethernet connection.');
    },1000);
  }
  // The monitoring tab owns this connection. Closing the tab also releases the head.
  let posture=null, currentView="front", headAngles={yaw:0,pitch:0};
  function headStatus(text){
    const field=document.getElementById('reachyHeadStatus');
    if(field)field.textContent=text;
  }
  async function raiseForMonitoring(onLost, monitorSession=false){
    await settings;
    if(!config.enabled)return;
    if(posture)throw Error('A head movement is already in progress.');
    headStatus('Raising and centering head…');
    const monitorId=monitorSession?crypto.randomUUID():null;
    const url=new URL('/api/reachy/monitor-head',location.href);
    url.protocol=location.protocol==='https:'?'wss:':'ws:';
    if(monitorId)url.searchParams.set('monitor_id',monitorId);
    const ws=new WebSocket(url);
    let resolveReady,rejectReady,resolveDone;
    const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
    const done=new Promise(resolve=>{resolveDone=resolve;});
    const session={ws,done,monitorId,stopping:false,ready:false,pending:null};
    posture=session;
    let upright=false,finished=false;
    function finish(error){
      if(finished)return;
      finished=true;
      clearTimeout(timer);
      if(posture===session)posture=null;
      currentView='front';
      if(session.pending){session.pending.reject(Error(error||'Head motion stopped.'));session.pending=null;}
      headStatus(error||'Head at rest · motors off');
      if(!upright)rejectReady(Error(error||'Monitoring start was cancelled.'));
      resolveDone(error);
      if(error&&upright&&!session.stopping)onLost(error);
    }
    const timer=setTimeout(()=>{ws.close();finish('Reachy did not confirm its viewing position.');},75000);
    ws.onopen=()=>{if(session.stopping)ws.send('stop');};
    ws.onmessage=event=>{
      const message=JSON.parse(event.data);
      if(message.event==='setup_changed'){
        window.dispatchEvent(new CustomEvent('reachy-view-warning',{detail:'Reachy’s tilt changed. Check the camera view, then confirm its position.'}));
        return;
      }
      if(message.event==='follow_centered'||message.event==='follow_centering'){
        if(session.stopping)return;
        currentView=message.event==='follow_centered'?'front':'moving';
        if(currentView==='front')headAngles={yaw:0,pitch:0};
        if(currentView==='front')headStatus('Head upright and centered');
        return;
      }
      if(message.event){
        const task=session.pending;
        if(!task)return;
        if(message.event==='at_view'){
          currentView=message.view==='nod'?'moving':message.view;
          Promise.resolve().then(()=>task.capture?.(message)).then(value=>{task.value=value;})
            .catch(error=>{task.error=error;}).finally(()=>{
              if(session.pending===task&&!session.stopping&&ws.readyState===WebSocket.OPEN){
                currentView='moving';ws.send('seen');
              }
            });
        }else if(message.event==='done'||message.event==='declined'){
          currentView=message.view||(message.event==='declined'||task.command.startsWith('speech_beat/')||['cue','recheck','listen_cue','reply_cue','happy_cue'].includes(task.command)?task.previousView:'front');session.pending=null;
          if(Number.isFinite(message.yaw))headAngles={yaw:message.yaw,pitch:message.pitch||0};
          else if(currentView==='front')headAngles={yaw:0,pitch:0};
          if(message.yaw!==undefined&&!session.stopping)headStatus('Following speaker · '+Math.round(Math.abs(message.yaw))+'° '+(message.yaw<0?'right':'left')+' · '+Math.round(Math.abs(message.pitch||0))+'° '+(message.pitch<0?'up':'down'));
          if(message.event==='declined'||task.error)task.reject(task.error||Error(message.detail));
          else task.resolve(task.value??message);
        }
        return;
      }
      if(message.state==='upright'){
        session.ready=true;headAngles={yaw:0,pitch:0};
        upright=true;clearTimeout(timer);if(!session.stopping)headStatus('Head upright and centered');resolveReady();
      }else{
        finish(message.error||null);
      }
    };
    ws.onclose=()=>finish('Reachy head connection closed before position was confirmed.');
    ws.onerror=()=>ws.close();
    return ready;
  }
  function headAction(command,capture){
    const session=posture;
    if(!session?.ready||session.stopping||session.pending)return Promise.reject(Error('Head is busy or resting.'));
    const previousView=currentView;
    if(!['cue','recheck'].includes(command)&&!command.startsWith('speech_beat/'))currentView='moving';
    return new Promise((resolve,reject)=>{
      session.pending={command,previousView,capture,resolve,reject};
      try{session.ws.send(command);}
      catch(error){session.pending=null;currentView='front';reject(error);}
    });
  }
  async function restAfterMonitoring(){
    const session=posture;
    if(!session)return;
    if(!session.stopping){
      session.stopping=true;headStatus('Lowering head to rest…');
      if(session.ws.readyState===WebSocket.OPEN)session.ws.send('stop');
    }
    const timeout=setTimeout(()=>session.ws.close(),30000);
    try{
      const error=await session.done;
      if(error)throw Error(error);
    }finally{clearTimeout(timeout);}
  }
  async function getMedia(constraints){
    await settings;if(!config.enabled)return navigator.mediaDevices.getUserMedia(constraints);
    await connect();const tracks=[];
    for(const kind of ['video','audio'])if(constraints[kind]){
      const original=media.getTracks().find(t=>t.kind===kind&&t.readyState==='live');
      if(!original)throw Error('Reachy '+kind+' is unavailable');
      const track=original.clone();tracks.push(track);leases.push(track);
    }
    return new MediaStream(tracks);
  }
  async function devices(kind){
    await settings;return config.enabled?[{kind,label:'Reachy Mini · Ethernet',deviceId:'reachy'}]:
      (await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind===kind);
  }
  function watchVideo(video){
    const callback=(now,meta)=>{
      if(video.srcObject?.getVideoTracks().some(t=>leases.includes(t))){
        lastFrameAt=now;frames+=Math.max(1,meta.presentedFrames-lastPresented);lastPresented=meta.presentedFrames;
      }
      video.requestVideoFrameCallback(callback);
    };
    if(video.requestVideoFrameCallback)video.requestVideoFrameCallback(callback);
  }
  function releaseVideo(){
    cameraFrames?.close();cameraFrames=null;videoStarted=0;lastFrameAt=0;
  }
  function trackVideo(track){
    releaseVideo();
    if(!leases.includes(track))return;
    videoStarted=performance.now();
    cameraFrames=new CameraFrameSource(track,()=>captureHiddenCameraFrame(false));
  }
  function cameraImage(video){
    if(cameraFrames?.frame&&(document.hidden||performance.now()-lastFrameAt>1000))
      return performance.now()-cameraFrames.arrived<1000?cameraFrames.frame:null;
    return video;
  }
  async function stats(){
    if(!pc)return {connected:false};
    const values=await pc.getStats(),result={connected:pc.connectionState==='connected',frames,
      displayedFps:frames/((performance.now()-startedAt)/1000),lastFrameAgeMs:lastFrameAt?performance.now()-lastFrameAt:null};
    for(const row of values.values()){
      if(row.type==='inbound-rtp'&&row.kind==='video')result.video=row;
      if(row.type==='inbound-rtp'&&row.kind==='audio')result.audio=row;
      if(row.type==='transport'&&row.selectedCandidatePairId){const pair=values.get(row.selectedCandidatePairId);result.route={pair,local:values.get(pair.localCandidateId),remote:values.get(pair.remoteCandidateId)};}
    }return result;
  }
  async function testMicrophone(){
    const button=document.getElementById('reachyMicTest');button.disabled=true;
    let input,context;
    try{
      note('Microphone test: speak near Reachy for five seconds.');
      input=await getMedia({audio:true,video:false});context=new AudioContext();await context.resume();
      const source=context.createMediaStreamSource(input),analyser=context.createAnalyser(),mute=context.createGain();
      analyser.fftSize=2048;mute.gain.value=0;source.connect(analyser);analyser.connect(mute);mute.connect(context.destination);
      const data=new Float32Array(analyser.fftSize);let peak=0,sum=0,count=0;
      const start=performance.now();
      while(performance.now()-start<5000){
        analyser.getFloatTimeDomainData(data);for(const value of data){peak=Math.max(peak,Math.abs(value));sum+=value*value;count++;}
        await new Promise(r=>setTimeout(r,40));
      }
      const result={peak,rms:Math.sqrt(sum/Math.max(1,count)),seconds:5};
      note(peak<.0001?'Microphone test: no usable signal. Reachy has not demonstrated that it can hear replies.':
        `Microphone signal received · peak ${(peak*100).toFixed(2)}%. Start audio conversation to check speech recognition.`);
      return result;
    }catch(e){note('Microphone test failed: '+e.message);throw e;}
    finally{input?.getTracks().forEach(t=>t.stop());await context?.close();button.disabled=false;}
  }
  document.addEventListener('DOMContentLoaded',async()=>{
    await settings;if(!config.enabled)return;
    const panel=document.createElement('section');panel.className='card';
    panel.innerHTML='<h2 id="reachyHeading">Ziggy · Reachy Mini</h2><p id="reachyStatus" role="status">Reachy camera and microphone over local Ethernet.</p><p id="reachyHeadStatus" class="note" role="status"></p><div class="controls"><button id="reachyPreview">Preview Reachy camera</button><button id="reachyMicTest" class="secondary">Test Reachy microphone</button></div>';
    document.querySelector('main').prepend(panel);
    document.getElementById('reachyPreview').onclick=()=>{
      if(typeof monitor!=='undefined'&&monitor.enabled){note('Reachy camera is already monitoring.');return;}
      startCamera('reachy');
    };
    document.getElementById('reachyMicTest').onclick=()=>testMicrophone().catch(()=>{});
    watchVideo(document.getElementById('video'));
  });
  window.addEventListener('pagehide',()=>{if(posture){posture.stopping=true;posture.ws.close();}close();});
  return {get headAngles(){return headAngles;},get frameAge(){const at=Math.max(lastFrameAt,cameraFrames?.arrived||0);return at?performance.now()-at:Infinity;},getMedia,devices,stats,settings,testMicrophone,raiseForMonitoring,restAfterMonitoring,headAction,
    trackVideo,releaseVideo,cameraImage,get cameraFrameSource(){return cameraFrames;},
    get enabled(){return !!config?.enabled;},get view(){return currentView;},
    get monitorId(){return posture?.ready&&!posture.stopping?posture.monitorId:null;},
    get headReady(){return !!posture?.ready&&!posture.stopping;},get headBusy(){return !!posture?.pending;}};
})();
async function getAppMedia(constraints){return ReachyDevice.getMedia(constraints);}
async function appMediaDevices(kind){return ReachyDevice.devices(kind);}
