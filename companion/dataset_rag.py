"""Bounded, local lexical retrieval of provenance-bearing development examples."""
import json
import math
import hashlib
import re
from pathlib import Path

DEFAULT_PATH=Path(__file__).with_name('dataset_examples.json')

def terms(text):
    text=text.lower()
    for pattern,replacement in [(r'\b(fell|fallen|falling|falls|collapse|collapses|collapsed)\b','fall'),
                                (r'\b(sitting|seated|sits)\b','sit'),(r'\b(lying|lies|lay|laid)\b','lie'),
                                (r'\b(flames?|burning|burns?)\b','fire'),(r'\b(bending|bends|bent)\b','bend')]:
        text=re.sub(pattern,replacement,text)
    stop=set('a an the is are was were of on in to and then with at for from person people frames sampled visible initially no not'.split())
    return set(re.findall(r'[a-z]{3,}',text))-stop

class DatasetRAG:
    def __init__(self,path=DEFAULT_PATH):
        self.path=Path(path)
        self.error=None
        try:
            if not self.path.is_file():
                self.error=None; self.version=0; self.digest=None; self.cards=[]; self.words=[]; self.idf={}
                return
            raw=self.path.read_bytes()
            catalog=json.loads(raw);self.version=catalog['version'];self.digest=hashlib.sha256(raw).hexdigest()
            self.cards=catalog['examples']
            if not self.cards or any(c['split']!='development' or not c['reference_only'] or not isinstance(c['positive'],bool) for c in self.cards):
                raise ValueError('Only designated development references are allowed')
            if len(self.cards)>500:raise ValueError('Reference catalogue too large')
            for c in self.cards:
                if not c['source'] or not c['id'] or not c['description'] or len(c['description'])>1200:raise ValueError('Invalid reference')
            self.words=[terms(c['description']+' '+c['target']) for c in self.cards]
            self.idf={w:math.log(1+len(self.cards)/(1+sum(w in d for d in self.words))) for w in set().union(*self.words)}
        except (OSError,ValueError,KeyError,TypeError):
            self.version=None;self.digest=None;self.cards=[];self.words=[];self.error='Dataset reference file unavailable or invalid'

    def retrieve(self,observation,limit=4):
        query=terms(observation)
        scored=[]
        for card,words in zip(self.cards,self.words):
            score=sum(self.idf[w] for w in query&words)
            if score>0:scored.append((score,card))
        if not scored:return []
        # Relevant hazard family with both label outcomes; no rule controls the safety decision.
        scored.sort(key=lambda x:(-x[0],x[1]['id']))
        target=scored[0][1]['target'];selected=[]
        for positive in (True,False):
            selected.extend(c for _,c in scored if c['target']==target and c['positive']==positive)
            # At most two per label, including the closest counterexample if lexical overlap is absent.
            group=[c for c in selected if c['positive']==positive][:2]
            if not group:group=[c for c in self.cards if c['target']==target and c['positive']==positive][:1]
            selected=[c for c in selected if c['positive']!=positive]+group
        return [{k:c[k] for k in ('id','source','target','positive','description','description_review')} for c in selected[:max(0,min(limit,4))]]
