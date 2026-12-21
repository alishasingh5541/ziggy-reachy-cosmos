"""Paired replay with physical head feedback. This uses recorded RGB footage, not a live fall."""
import argparse
import base64
import json
import math
import time
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

import cv2
from playwright.sync_api import sync_playwright

SETUP = r"""async ({frames,dt,duration,k}) => {
  const pictures=await Promise.all(frames.map(src=>new Promise((resolve,reject)=>{
    const image=new Image();image.onload=()=>resolve(image);image.onerror=reject;image.src=src;
  })));
  const canvas=document.createElement('canvas'), ctx=canvas.getContext('2d');
  const w=pictures[0].width,h=pictures[0].height;
  canvas.width=w;canvas.height=h;
  const r=window.paired={start:null,done:false,pose:null,origin:null,count:0,positions:[],duration};
  let reading=false, lastRead=0, lastFrame=-1;
  const capture=captureMonitorFrame;
  captureMonitorFrame=function(){if(r.start!==null&&!r.done)capture();};
  const robotMedia=getAppMedia;
  getAppMedia=async constraints=>constraints.video?canvas.captureStream(16):robotMedia(constraints);
  const draw=()=>{
    let now=performance.now();
    if(!reading&&now-lastRead>90){
      reading=true;lastRead=now;
      fetch('/__paired_pose').then(res=>res.json()).then(p=>{
        r.pose=p;if(r.start!==null&&!r.done)r.positions.push([Date.now()-r.start,p.yaw,p.pitch]);
      }).finally(()=>{reading=false;});
    }
    if(monitor.enabled&&r.start===null&&r.pose){
      r.origin={...r.pose};r.start=Date.now();
    }
    const elapsed=r.start===null?0:(Date.now()-r.start)/1000;
    if(elapsed>=duration)r.done=true;
    const idx=Math.min(pictures.length-1,Math.floor(elapsed/dt));
    const yaw=((r.pose?.yaw||0)-(r.origin?.yaw||0))*Math.PI/180;
    const pitch=((r.pose?.pitch||0)-(r.origin?.pitch||0))*Math.PI/180;
    const cw=w*.72,ch=h*.72;
    ctx.fillStyle='#777';ctx.fillRect(0,0,w,h);
    if(r.start!==null){
      const x=(w-cw)/2-Math.tan(yaw)*k.fx*cw, y=(h-ch)/2+Math.tan(pitch)*k.fy*ch;
      ctx.drawImage(pictures[idx],-x*w/cw,-y*h/ch,w*w/cw,h*h/ch);
      if(idx!==lastFrame){r.count++;lastFrame=idx;}
    }
  };
  draw();r.timer=setInterval(draw,50);
  $('monitorMode').value='video';$('fixedCamera').value='';$('safetyEnabled').checked=true;
}"""

def json_call(url, body=None, timeout=10):
    data = json.dumps(body).encode() if body is not None else None
    with urlopen(Request(url,data=data,headers={'Content-Type':'application/json'}),timeout=timeout) as f:
        return json.load(f)


def load_clip(path):
    cap=cv2.VideoCapture(str(path))
    try:
        fps=cap.get(cv2.CAP_PROP_FPS); n=int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        if not cap.isOpened() or fps<=0 or n<2: raise ValueError(f'Cannot read {path.name}')
        stride=max(1,round(fps/8)); frames=[]
        for i in range(0,n,stride):
            cap.set(cv2.CAP_PROP_POS_FRAMES,i); ok,img=cap.read()
            if not ok: raise ValueError(f'Missing frame {i} in {path.name}')
            rgb=img[:,img.shape[1]//2:]
            ok,jpg=cv2.imencode('.jpg',rgb,[cv2.IMWRITE_JPEG_QUALITY,88])
            if not ok: raise ValueError('JPEG encode failed')
            frames.append('data:image/jpeg;base64,'+base64.b64encode(jpg).decode())
        return frames,stride/fps,n/fps
    finally:
        cap.release()


def run(args):
    if urlsplit(args.url).hostname not in ('127.0.0.1','localhost'):
        raise ValueError('Use a loopback test app')
    def api(path,body=None): return json_call(args.url+'/api/'+path,body)
    robot=api('reachy/config')
    safety=api('safety')
    if not robot['enabled'] or not robot['isolated_data'] or safety['enabled'] or (safety.get('incident') or {}).get('state') not in (None,'resolved'):
        raise RuntimeError('Use an idle Reachy app with an isolated data directory.')
    model=api('status')['models']
    def pose():
        s=json_call('http://'+robot['host']+':8000/api/state/full')
        return {k:math.degrees(s['head_pose'][k]) for k in ('yaw','pitch')}
    if json_call('http://'+robot['host']+':8000/api/state/full').get('control_mode')=='enabled':
        raise RuntimeError('The physical head is already in use.')
    k=api('reachy/calibration')
    if not k or not (0<k['cx']<1 and 0<k['cy']<1):raise RuntimeError('Missing normalized camera calibration.')
    prefs=api('companion/preferences');volume=api('companion/volume/reachy')['volume']
    def acknowledge():
        i=api('safety').get('incident') or {}
        if i.get('state') not in (None,'resolved'):
            api('safety/action',{'action':'acknowledge','incident_id':i['id']})
    rows=[]
    if args.output.exists():
        previous=json.loads(args.output.read_text())
        if previous.get('models')!=model:
            raise ValueError('This result file belongs to a different model configuration.')
        rows=previous['rows']
    def save():
        staging=args.output.with_suffix('.tmp')
        staging.write_text(json.dumps(dict(models=model,method='physical-head feedback controlling crop of recorded RGB; real-time app, muted output',rows=rows),indent=2)+'\n')
        staging.replace(args.output)
    try:
        api('companion/volume/reachy',{'volume':0})
        with sync_playwright() as pw:
            browser=pw.chromium.launch(channel='chrome',headless=True,args=['--autoplay-policy=no-user-gesture-required','--disable-background-timer-throttling'])
            try:
                clips=[(kind,num) for num in args.ids for kind in ('fall','adl')]
                for ci,(kind,num) in enumerate(clips):
                    name=f'{kind}-{num:02}-cam0.mp4'
                    frames,dt,duration=load_clip(args.urfd/name)
                    for mode in (('fixed','tracking') if (ci//2+ci%2)%2==0 else ('tracking','fixed')):
                        if any(r['file']==name and r['mode']==mode for r in rows):continue
                        acknowledge()
                        api('companion/preferences',dict(prefs,walk_follow=mode=='tracking',face_speaker=False,
                            gestures=False,listen_with_video=False,floor_followup=False,speaker='reachy'))
                        page=browser.new_page()
                        try:
                            page.route('**/__paired_pose',lambda route:route.fulfill(json=pose()))
                            page.goto(args.url+'/record-room')
                            page.wait_for_function("()=>phase==='ready'&&!!$('robotWalk')&&!$('videoToggle').disabled")
                            page.evaluate(SETUP,dict(frames=frames,dt=dt,duration=duration,k=k))
                            prior=(api('safety').get('incident') or {}).get('id')
                            page.locator('#videoToggle').click()
                            page.wait_for_function('()=>window.paired.start!==null&&monitor.enabled',timeout=90000)
                            start=page.evaluate('()=>paired.start')/1000
                            incident_at=None; delivered_at=None; playback_at=None; healthy=False
                            while time.time()-start<duration+30:
                                page.wait_for_timeout(110)
                                status=api('safety');i=status.get('incident') or {}
                                if i.get('id') and i['id']!=prior and i.get('state')!='resolved':
                                    if incident_at is None:incident_at=time.time()-start
                                    if i.get('deadline') and delivered_at is None:delivered_at=time.time()-start
                                    if playback_at is None:
                                        records=api('status').get('speech_records',[])
                                        hits=[s['robot_playback_at'] for s in records if s.get('purpose')=='safety' and
                                              s.get('announcement_id')==i['announcement_id'] and s.get('robot_playback_at',0)>=start]
                                        if hits:playback_at=min(hits)-start
                                stop=page.evaluate("""()=>({done:paired.done,job:!!safetyUI.reviewJob,
                                  fresh:monitor.reviewQueue.next().length, fault:monitor.reviewQueue.fault,
                                  through:monitor.reviewQueue.through,started:paired.start})""")
                                if stop['fault']:raise RuntimeError(stop['fault'])
                                if stop['done'] and not stop['job'] and stop['fresh']<2 and stop['through'] and stop['through']>=start:
                                    if incident_at is not None and playback_at is None and time.time()-start<incident_at+8:continue
                                    healthy=status['health']!='assessment failed';break
                            if not healthy:raise RuntimeError('Incomplete review of '+name+' '+mode)
                            obs=page.evaluate('()=>({positions:paired.positions,count:monitor.captureCount,through:monitor.reviewQueue.through,sourceCount:paired.count})')
                            angles=obs.pop('positions');origin=page.evaluate('()=>paired.origin')
                            excursion=max((abs(x[1]-origin['yaw']) for x in angles),default=0)
                            r=dict(file=name,mode=mode,fall=kind=='fall',duration_s=round(duration,3),
                                check_in=incident_at is not None,first_check_s=round(incident_at,3) if incident_at is not None else None,
                                robot_playback_s=round(playback_at,3) if playback_at is not None else None,
                                delivery_confirmed_s=round(delivered_at,3) if delivered_at is not None else None,
                                max_yaw_change_deg=round(excursion,2),pose_samples=len(angles),source_frames=obs['sourceCount'],
                                last_reviewed_clip_s=round(obs['through']-start,3))
                        finally:
                            try: page.evaluate('()=>stopMonitoring()')
                            finally: page.close()
                        rows.append(r);save();print(json.dumps(r),flush=True)
            finally:browser.close()
    finally:
        acknowledge()
        api('companion/preferences',prefs)
        api('companion/volume/reachy',{'volume':volume})


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--urfd',type=Path,required=True)
    p.add_argument('--output',type=Path,required=True)
    p.add_argument('--url',default='http://127.0.0.1:18767')
    p.add_argument('--ids',nargs='+',type=int,default=[1,2,3,4,5,20])
    run(p.parse_args())
