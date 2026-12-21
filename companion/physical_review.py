"""Canary recall experiment: immediate check-in; alert confirmation unchanged."""
import json,math,re,time
from pathlib import Path
from PIL import Image,ImageDraw
from safety import SafetyDecision
from model_runtime import stream_tokens
POLICY=Path(__file__).with_name('physical-policy.txt').read_text()
_pending=None
_pending_frames={}

def pending_frames():
 return list(_pending_frames.values()) if _pending else []

def review(engine,images,times,cancel,source_frames=None):
 global _pending,_pending_frames
 now=time.perf_counter();prior=_pending;_pending=None;_pending_frames={}
 combined={t:im for t,im in zip(times,images)}
 confirmation=bool(prior and min(times)-max(prior)<12)
 if confirmation:combined={**prior,**combined}
 selected=sorted(combined)
 if len(selected)>10:selected=[selected[round(i*(len(selected)-1)/9)] for i in range(10)]
 cols=min(5,len(selected));board=Image.new('RGB',(cols*320,math.ceil(len(selected)/cols)*320),'white');draw=ImageDraw.Draw(board)
 for k,t in enumerate(selected):
  im=combined[t].copy();im.thumbnail((315,285));x=k%cols*320;y=k//cols*320;board.paste(im,(x,y));draw.text((x+4,y+290),f'FRAME {k+1} / {t-selected[0]:.3f} seconds',fill='black')
 msg=f'This contact sheet has {len(selected)} chronological frames. Read left to right, then top to bottom. Frame 1 is START; frame {len(selected)} is END. Do not reverse time. Inspect actual body movement and supporting surfaces. Only these samples are available. Return action JSON.'
 def generate(messages,ims):
  out=''
  for chunk in stream_tokens(engine,messages,ims,240):
   if cancel.is_set():raise RuntimeError('Physical review cancelled')
   out+=chunk.text
  return out
 raw=generate([{'role':'system','content':POLICY},{'role':'user','content':msg}],[board]);meta=dict(raw=raw,confirmation=confirmation,selected_times=selected)
 clean=lambda s:re.sub(r'^```(?:json)?\s*|\s*```$','',s.strip())
 try:decision=SafetyDecision.model_validate_json(clean(raw))
 except ValueError:
  action=json.loads(clean(raw))['action']
  instruction='Repair JSON formatting only. Keep action exactly '+action+'. Preserve evidence. concern must be a short NONEMPTY name (1 to 80 characters, use ordinary activity when appropriate); check_in must be NONEMPTY (use Are you okay? if unused) or omit it for monitor/view_uncertain. Do not change the safety conclusion. Return JSON only.'
  repaired=generate([{'role':'system','content':instruction},{'role':'user','content':raw}],[]);meta['repair_raw']=repaired;decision=SafetyDecision.model_validate_json(clean(repaired))
  if decision.action!=action:raise ValueError('Format repair changed action')
 meta['proposed_action']=decision.action
 if decision.action == 'alert' and not confirmation:
  _pending={t:combined[t].copy() for t in selected}
  _pending_frames={f.captured_at:f for f in (source_frames or []) if f.captured_at in selected}
  decision=SafetyDecision(action='monitor',concern='Temporal verification pending',evidence='A possible event is awaiting the next chronological review batch.')
  meta['pending']=True
 if decision.action in {'check_in','alert'}:
  decision=decision.model_copy(update={'check_in':'Are you okay? Do you need help?'})
  meta['spoken_prompt_normalized']=True
 meta['elapsed_ms']=round((time.perf_counter()-now)*1000,1)
 return decision,meta
