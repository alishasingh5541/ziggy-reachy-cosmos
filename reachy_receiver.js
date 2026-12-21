'use strict';
let pc, session, robot, queued = [];
const video = document.querySelector('video');
function openReceiver(ip) {
  robot = ip;
  pc = new RTCPeerConnection({iceServers: []});
  pc.onicecandidate = ({candidate}) => {
    if (session && candidate) sendSignal({type:'peer', sessionId:session, ice:candidate.toJSON()}).catch(()=>{});
  };
  pc.ontrack = ({track}) => {
    if (track.kind === 'video') {
      video.srcObject = new MediaStream([track]);
      video.play().catch(()=>{});
    }
  };
}
function wired(line) {
  const fields = line.replace(/^a=/,'').trim().split(/\s+/);
  return fields[4] === robot && fields[7] === 'host';
}
async function receiveSignal(m) {
  if (m.type === 'welcome') {
    await sendSignal({type:'setPeerStatus', roles:['listener'], meta:{name:'Ziggy-camera-demo'}});
    await sendSignal({type:'list'});
  } else if (m.type === 'list') {
    const source = m.producers?.find(p=>p.meta?.name==='reachymini');
    if (!source) throw Error('Reachy has no live camera producer.');
    await sendSignal({type:'startSession',peerId:source.id});
  } else if (m.type === 'sessionStarted') {
    session = m.sessionId;
  } else if (m.type === 'peer') {
    session = m.sessionId || session;
    if (m.sdp) {
      const sdp = m.sdp.sdp.split('\r\n').filter(l=>!l.startsWith('a=candidate:')||wired(l)).join('\r\n');
      await pc.setRemoteDescription({...m.sdp,sdp});
      for (const ice of queued) await pc.addIceCandidate(ice);
      queued = [];
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await sendSignal({type:'peer',sessionId:session,sdp:{type:answer.type,sdp:answer.sdp}});
    }
    if (m.ice && wired(m.ice.candidate)) {
      if (pc.remoteDescription) await pc.addIceCandidate(m.ice);
      else queued.push(m.ice);
    }
  } else if (['error','sessionRejected','endSession'].includes(m.type)) {
    throw Error('Reachy ended or declined the media session.');
  }
}
async function sampleVideo(count,hz) {
  const samples = [], canvas = document.createElement('canvas');
  let first;
  while (samples.length < count) {
    const arrived = await new Promise(done=>video.requestVideoFrameCallback(done));
    first ??= arrived;
    const scale = Math.min(1,960 / Math.max(video.videoWidth,video.videoHeight));
    canvas.width = Math.round(video.videoWidth*scale);
    canvas.height = Math.round(video.videoHeight*scale);
    canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
    samples.push({at:(arrived-first)/1000, jpeg:canvas.toDataURL('image/jpeg',.86)});
    if (samples.length < count) {
      const wait = Math.max(0, first + samples.length*1000/hz - performance.now());
      await new Promise(done=>setTimeout(done,wait));
    }
  }
  return samples;
}
async function closeReceiver() {
  pc?.close();
  video.srcObject?.getTracks().forEach(t=>t.stop());
  if (session) await sendSignal({type:'endSession',sessionId:session});
}
