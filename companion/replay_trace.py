"""Local benchmark tracing; inactive unless the test launcher supplies a directory."""
import base64, hashlib, json, os, sys, time
from pathlib import Path

def save_review(frames, trace):
    directory=os.environ.get('VLM_BENCHMARK_REVIEW_DIR')
    if not directory or not frames:return
    try:
        base=Path(directory); images=base/'frames'; images.mkdir(parents=True,exist_ok=True)
        samples=[]
        for frame in frames:
            data=base64.b64decode(frame.frame.split(',',1)[1],validate=True)
            key=hashlib.sha256(data).hexdigest(); dst=images/(key+'.jpg')
            if not dst.exists():dst.write_bytes(data)
            samples.append(dict(at=frame.captured_at,jpeg='frames/'+dst.name,sha256=key))
        with (base/'reviews.jsonl').open('a') as f:
            f.write(json.dumps(dict(recorded_at=time.time(),samples=samples,trace=trace),ensure_ascii=False)+'\n')
    except Exception as exc:
        # A reporting failure must not change the safety decision.
        print('Benchmark review trace failed:',type(exc).__name__,file=sys.stderr,flush=True)
