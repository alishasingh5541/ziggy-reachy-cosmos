"""Explicit opt-in, bounded local diagnostic sessions. No network or raw audio."""
import json,time,threading,uuid,os
from pathlib import Path
class Recorder:
    def __init__(self,root,clock=time.time,limit=256*1024*1024):
        self.root=Path(root);self.clock=clock;self.limit=limit;self.lock=threading.RLock()
        self.session=None;self.until=0;self.size=0;self.reason='off';self.path=None
    def status(self):
        with self.lock:
            if self.session and self.clock()>=self.until:self.session=None;self.reason='five-minute limit reached'
            return dict(active=self.session is not None,session=self.session,bytes=self.size,limit_bytes=self.limit,seconds_left=max(0,round(self.until-self.clock())) if self.session else 0,reason=self.reason)
    def start(self):
        with self.lock:
            if self.status()['active']:return self.status()
            name=time.strftime('%Y%m%d-%H%M%S')+'-'+uuid.uuid4().hex[:8]
            self.root.mkdir(parents=True,exist_ok=True);self.root.chmod(0o700)
            self.path=self.root/(name+'.jsonl');self.path.touch(mode=0o600)
            self.session=name;self.until=self.clock()+300;self.size=0;self.reason='recording'
            return self.status()
    def stop(self):
        with self.lock:self.session=None;self.reason='stopped';return self.status()
    def event(self,kind,data,session=None):
        with self.lock:
            if not self.status()['active'] or (session is not None and session!=self.session):return False
            try:
                encoded=(json.dumps({'time':self.clock(),'kind':kind,**data},ensure_ascii=False)+'\n').encode()
                if self.size+len(encoded)>self.limit:
                    self.session=None;self.reason='size limit reached';return False
                with self.path.open('ab') as f:f.write(encoded)
                self.size+=len(encoded);return True
            except (OSError,TypeError,ValueError):
                self.session=None;self.reason='recording failed';return False
