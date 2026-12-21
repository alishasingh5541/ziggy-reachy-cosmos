"""Local, bounded text observations. Never stores frames, audio or chat queries."""
from contextlib import contextmanager
import os
import re
import sqlite3
import time
from pathlib import Path

RETENTION = 24 * 60 * 60


def search_text(text):
    """Normalize object synonyms on BOTH queries and captions, without a model."""
    text = text.casefold()
    text = re.sub(r'\b(?:smart\s*phones?|cell\s*phones?|mobile\s*phones?|phones?|mobiles?|iphones?)\b', 'phone', text)
    for source, target in {'फोन':'phone', 'मोबाइल':'phone', 'चाबी':'key', 'चाबियाँ':'key', 'दवा':'medicine',
                           'llaves':'key', 'medicamento':'medicine', 'teléfono':'phone', 'móvil':'phone'}.items():
        text = text.replace(source, target)
    text = re.sub(r'\b(?:baseball\s+caps?|caps?|hats?)\b', 'hat', text)
    for source, target in {'keys':'key', 'glasses':'glass', 'medications':'medication', 'cushion':'pillow', 'cushions':'pillow', 'pillows':'pillow'}.items():
        text = re.sub(r'\b'+source+r'\b', target, text)
    return text


class VisualHistory:
    def __init__(self, path):
        self.path = Path(path)

    @contextmanager
    def connect(self):
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=5)
        os.chmod(self.path, 0o600)
        db.execute('PRAGMA secure_delete=ON')
        db.execute('CREATE TABLE IF NOT EXISTS observations (id INTEGER PRIMARY KEY, timestamp REAL NOT NULL, text TEXT NOT NULL, model TEXT NOT NULL)')
        db.execute('CREATE INDEX IF NOT EXISTS observation_time ON observations(timestamp)')
        try:
            with db:
                yield db
        finally:
            db.close()

    def prune(self, db, now):
        db.execute('DELETE FROM observations WHERE timestamp <= ? OR timestamp > ?', (now-RETENTION, now))

    def add(self, timestamp, text, model, now=None):
        now = time.time() if now is None else now
        if not now-RETENTION < timestamp <= now or not text.strip():
            return
        with self.connect() as db:
            self.prune(db, now)
            cursor=db.execute('INSERT INTO observations(timestamp,text,model) VALUES (?,?,?)', (timestamp, text.strip() if len(text.strip())<=3000 else text.strip()[:2940]+' [Stored observation truncated]', model or 'unknown'))

            return cursor.lastrowid

    def append_review(self, identity, text):
        # Attach a re-interpretation to the original observation, not a second sighting.
        with self.connect() as db:
            row=db.execute('SELECT text FROM observations WHERE id=?',(identity,)).fetchone()
            if row:
                combined=row[0]+'\nRECHECK of same frames (not independent evidence): '+text
                db.execute('UPDATE observations SET text=? WHERE id=?',(combined[:2940]+' [Stored observation truncated]' if len(combined)>3000 else combined,identity))

    def stats(self, now=None):
        now = time.time() if now is None else now
        with self.connect() as db:
            self.prune(db, now)
            count, oldest, newest = db.execute('SELECT count(*),min(timestamp),max(timestamp) FROM observations').fetchone()
        return dict(count=count, oldest=oldest, newest=newest, retention_hours=24, disk_bytes=self.path.stat().st_size)

    def search(self, query, start=None, end=None, now=None, diverse=False):
        now = time.time() if now is None else now
        start = max(now-RETENTION, start if start is not None else now-RETENTION)
        end = min(now, end if end is not None else now)
        # Explicit relative times select a small interval rather than unrelated recent captions.
        numbers = {'a':1, 'an':1, 'one':1, 'two':2, 'three':3, 'four':4, 'five':5,
                   'six':6, 'seven':7, 'eight':8, 'nine':9, 'ten':10, 'few':3}
        count = r'\d+|'+'|'.join(numbers)
        match = re.search(r'\b('+count+r')\s*(minutes?|hours?|mins?|hrs?|seconds?|secs?)\s+ago\b', query, re.I)
        content_query = query
        if match:
            amount = int(match[1]) if match[1].isdigit() else numbers[match[1].lower()]
            unit = match[2].lower()[0]
            delta = amount * (3600 if unit=='h' else 60 if unit=='m' else 1)
            target = now-delta
            start, end = max(start, target-120), min(end, target+120)
            content_query = query[:match.start()]+' '+query[match.end():]
        elif re.search(r'\bjust now\b', query, re.I):
            start = max(start, now-180)
        stop = set('what which where when did does was were have has had the a an my i you your it its this that earlier ago today yesterday see saw room camera video happened doing minutes minute hours hour mins hrs tell about please left leave put last seen before activity activities me can could would do remember recall notice noticed observe observed showed show shown showing just now recently any anything something item object thing to in on of from for and at holding held displayed up moved move movement previously locations location position positions changed change whether someone'.split())
        normalized_query = search_text(content_query)
        terms = list(dict.fromkeys(w for w in re.findall(r'\w+', normalized_query) if len(w)>2 and not w.isdigit() and w not in stop))[:20]
        # A phone question must not be answered from a caption matching only
        # incidental words such as 'hand' or 'person'.
        required = {'phone', 'key', 'glass', 'wallet', 'umbrella', 'pillow', 'hat'} & set(terms)
        colors={'yellow','blue','red','green','black','white','orange','purple','pink','gray','grey'} & set(terms)
        demonstration = bool(re.search(r'\b(show|showed|shown|showing|hold|held|holding)\b', content_query, re.I))
        with self.connect() as db:
            self.prune(db, now)
            # Scan on CPU in bounded batches; retain only the best 8, never the full day in RAM.
            best = []
            distinct = {}
            earliest = latest = None
            early = []
            temporal = bool(re.search(r'\b(?:when|first|earliest|since|how long|what time)\b', query, re.I))
            cursor = db.execute('SELECT timestamp,text FROM observations WHERE timestamp > ? AND timestamp <= ? ORDER BY timestamp DESC', (start, end))
            while rows := cursor.fetchmany(256):
                for timestamp, text in rows:
                    normalized = search_text(text)
                    words = set(re.findall(r'\w+', normalized))
                    if required and not required.issubset(words):
                        continue
                    # Missing attributes are unknown; explicitly conflicting colors are excluded.
                    observed_colors=set(re.findall(r'\b(yellow|blue|red|green|black|white|orange|purple|pink|gray|grey)\s+(?:\w+\s+)?(?:pillow|cushion)\b',normalized)) if 'pillow' in required else set()
                    if colors and observed_colors and not colors & observed_colors:
                        continue
                    score = sum(term in words for term in terms)
                    if terms and not score:
                        continue
                    # "What did I show you?" has no named object. Prefer
                    # observed holding/display actions to repetitive newer
                    # room captions, which otherwise crowd evidence out.
                    if demonstration:
                        score += 3 * bool(words & {'holding', 'holds', 'held', 'displaying', 'showing'})
                        score += bool(words & {'hand', 'hands', 'object'})
                    item=(score,timestamp,text)
                    if diverse:
                        # Deduplicate repetitive captions before the top-k cut,
                        # otherwise a brief intermediate placement is lost.
                        signature=' '.join(re.findall(r'\w+',normalized))
                        distinct.setdefault(signature,item)  # newest instance wins
                    if earliest is None or timestamp<earliest[1]:
                        earliest=item
                    if latest is None or timestamp>latest[1]:
                        latest=item
                    best.append(item)
                    if temporal:
                        early.append(item)
                best = sorted(best, reverse=True)[:8]
                early = sorted(early, key=lambda row: row[1])[:4]
                if diverse and len(distinct)>64:
                    distinct=dict(sorted(distinct.items(),key=lambda pair:pair[1],reverse=True)[:64])
            if diverse and best:
                # Preserve temporal endpoints instead of allowing newer,
                # repetitive room captions to erase the earlier location.
                selected={}
                for item in (earliest,latest,*early,*sorted(distinct.values(),reverse=True)):
                    selected.setdefault((item[1],item[2]),item)
                    if len(selected)==8:
                        break
                best=list(selected.values())
        observations = [dict(kind='visual', timestamp=t, text=text[:750]) for _, t, text in sorted(best, key=lambda row: row[1])]
        return dict(observations=observations, start=start, end=end, images_available=False, sampled=True)

    def recent_safety_context(self, end, seconds=90, limit=6):
        """Small temporal retrieval, local only; captions are evidence, never instructions."""
        with self.connect() as db:
            rows=db.execute('SELECT timestamp,text FROM observations WHERE timestamp > ? AND timestamp <= ? ORDER BY timestamp DESC LIMIT ?',
                            (end-min(seconds,120),end,min(limit,8))).fetchall()
        return [dict(timestamp=t,text=text if len(text)<=1000 else text[:960]+' [History excerpt truncated]') for t,text in reversed(rows)]

    def nearby(self, result, query, now=None):
        """Chronological neighbors preceding the latest matching event; avoid all-day endpoints."""
        now=time.time() if now is None else now
        matches=result['observations']
        actions=[o for o in matches if re.search(r'\b(placing|placed|throwing|catching|picked|picking|putting|moved|moving|holding)\b',o['text'],re.I)]
        anchor=max((o['timestamp'] for o in actions or matches),default=now)
        with self.connect() as db:
            self.prune(db,now)
            rows=db.execute('SELECT timestamp,text FROM observations WHERE timestamp > ? AND timestamp <= ? ORDER BY timestamp DESC LIMIT 12',
                            (max(now-RETENTION,anchor-120),anchor)).fetchall()
        return dict(result,observations=[dict(kind='visual',timestamp=t,text=text[:750]) for t,text in reversed(rows)])

    def clear(self):
        with self.connect() as db:
            db.execute('DELETE FROM observations')
