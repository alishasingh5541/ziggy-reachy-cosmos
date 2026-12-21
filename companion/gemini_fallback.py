"""Text-only optional cloud fallback, on a separate worker from Metal inference."""
import json
import os
import re
import secrets
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

MODEL = 'gemini-3.5-flash-lite'
MARKER = '[[NEEDS_CLOUD]]'
PUBLIC_GATE = '''Decide whether this question may be sent to a public cloud assistant.
Output 1 ONLY for a self-contained public factual question with no personal information.
Output 0 for private information, names of private people, health/medication, safety,
camera/room observations, care profiles, requests about the user, or ambiguous references
such as it/that/there. No dialogue or saved observations can be sent. Default to 0.
Choose one digit, 0 or 1.'''


def eligible(question, route='text'):
    if route != 'text' or len(question) > 1000:
        return False
    return not re.search(r'\b(my|mine|our|medication|medicine|dose|prescription|symptom|patient|fall|fallen|camera|room|profile|schedule|remind|password|secret|key|email|address|phone|birthday|diagnos\w*)\b|[\w.+-]+@[\w.-]+|\b\d{5,}\b', question, re.I)


def local_public_lookup(question, saved_city, today):
    """Build a public search from a standalone weather or local-events question."""
    text = ' '.join(question.strip(' .?!¿¡।').replace('’', "'").split())
    text = re.sub(r'^(?:ok(?:ay)?|so|hey)[, ]+', '', text, flags=re.I)
    text = re.sub(r"^(?:(?:can|could|would) you (?:please )?(?:tell me|check|look up|give me)|tell me|please check|give me)\s+", '', text, flags=re.I)
    text = re.sub(r'[, ]+please$', '', text, flags=re.I)
    # Only a complete, recognized question is rewritten. Never forward surrounding speech.
    if re.fullmatch(r'आज (?:मैं )?कहाँ जा सकत[ाी] ह[ूूँं]+', text):
        text = 'local events nearby today'
    elif re.fullmatch(r'(?:a ?d[oó]nde puedo ir hoy|qu[eé] eventos hay cerca hoy)', text, re.I):
        text = 'local events nearby today'
    nearby = r"\b(?:around (?:me|here)|near (?:me|here)|nearby|locally|here|outside|where (?:I am|I live|I am located)|(?:in|at|for) (?:my|our|the) (?:current |saved |local )?(?:location|area|city|town|neighbou?rhood))\b"
    public = re.sub(nearby, ' nearby ', text, flags=re.I)
    if not eligible(public):
        return None
    periods = r"\b(?:right now|today|tonight|tomorrow|yesterday|(?:this|next) (?:morning|afternoon|evening|weekend|week)|(?:on )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b"
    when = re.findall(periods, public, flags=re.I)
    topic = ' '.join(re.sub(periods, ' ', public, flags=re.I).split()).strip(' ,')
    place_word = r"[^\W\d_]+(?:[.'’-][^\W\d_]+)*\.?"
    named = re.search(rf"\s+(?:in|for|near|around)\s+(?:the city of\s+)?({place_word}(?:,? +{place_word}){{0,6}})$", topic, re.I)
    city = ''
    if named:
        city = named[1].strip(' ,.')
        # Do not interpret a private reference or a second request as a place name.
        if re.search(r"\b(?:me|my|our|this|that|these|those|there|his|her|their|and then|tell|show|who|where|when|while|because|with|is|was|am|are|office|home|house|kitchen|bedroom|backyard|front yard|morning|afternoon|evening)\b", city, re.I):
            return None
        topic = topic[:named.start()]
    topic = ' '.join(re.sub(r'\bnearby\b', ' ', topic, flags=re.I).split())
    weather = re.fullmatch(
        r"(?:(?:what(?:'s| is| will be)|how(?:'s| is)|what will) )?(?:the |a )?"
        r"(?:(?:current|local) )?(?:weather forecast|weather|forecast|temperature)(?: (?:going to be |be )?like)?"
        r"|(?:will it|is it (?:going to|likely to)) (rain|snow)|is it (raining|snowing|sunny|cloudy|windy)", topic, re.I)
    events = re.fullmatch(
        r"what(?:'s| is) (?:going on|happening|on)|(?:what |are there |are there any |any |show me )?"
        r"(?:local |public |upcoming )?(?:news|events|activities|things to do)(?: are (?:happening|on|there))?", topic, re.I)
    if weather:
        subject = 'Weather forecast'
        if weather.lastindex:
            subject += ' including ' + weather[weather.lastindex]
    elif events:
        if not (city or when or re.search(r'events|activities|news|things to do', topic, re.I)):
            return None
        subject = 'Local news' if re.search(r'\bnews\b', topic, re.I) else 'Public local events and activities'
    else:
        return None
    city = city or saved_city
    if not city:
        return ''
    period = ' '.join(when) or 'today'
    return f'{subject} in {city} for {period}. Current local date: {today}.'


def needs_fallback(question, answer):
    """Inability or explicit current facts; public/private classification is separate."""
    if re.search(r'\b(?:camera|current image|visual evidence|room|profile|medication)\b',answer,re.I):
        return False
    return (MARKER in answer or bool(re.search(
        r"\b(?:i|we) (?:cannot|can't|do not|don't|am unable to) (?:access|know|have|provide|verify|confirm)|\b(?:no access to|beyond my knowledge|information is unavailable)\b",
        answer, re.I)) or bool(re.search(r'\b(latest|current|today|news|weather|forecast|stock price)\b',question,re.I)))


class GeminiFallback:
    def __init__(self, folder, transport=None):
        self.folder = Path(folder)
        self.config_path = self.folder / 'gemini-config.json'
        self.usage_path = self.folder / 'gemini-usage.json'
        self.transport = transport or self._request
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='gemini')
        self.lock = threading.RLock()
        self.jobs = {}

    def config(self):
        try:
            cfg = json.loads(self.config_path.read_text())
        except (OSError, ValueError):
            return {}
        return cfg

    def status(self):
        cfg = self.config()
        ready = bool(cfg.get('enabled') and cfg.get('api_key') and cfg.get('paid_usage_authorized'))
        return {'enabled': ready, 'model': MODEL, 'paid_usage_authorized': bool(cfg.get('paid_usage_authorized')),
                'daily_limit': 50, 'privacy': 'Public question text and, for local lookups, the city. Video, audio, history and other profile fields stay local.'}

    def toggle(self, enabled):
        with self.lock:
            cfg = self.config()
            if enabled and not (cfg.get('api_key') and cfg.get('paid_usage_authorized')):
                raise ValueError('Configure a local key and authorized billing first.')
            cfg['enabled'] = enabled
            self._save(self.config_path, cfg)
        return self.status()

    def _save(self, path, data):
        self.folder.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix('.tmp')
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            json.dump(data, f)
        os.chmod(tmp, 0o600)
        tmp.replace(path)

    def submit(self, question, route='text'):
        with self.lock:
            if not eligible(question, route) or not self.status()['enabled']:
                return None
            if any(j['state'] == 'running' for j in self.jobs.values()):
                return None  # No growing queue or automatic retries.
            day = time.strftime('%Y-%m-%d', time.gmtime())
            try:
                usage = json.loads(self.usage_path.read_text())
            except FileNotFoundError:
                usage = {}
            count = usage.get('requests', 0) if usage.get('day') == day else 0
            if count >= 50:
                return None
            # Reserve before network I/O, including failed calls. This is a request
            # cap, not a promised dollar cap or a replacement for provider billing.
            self._save(self.usage_path, {'day': day, 'requests': count + 1})
            self.jobs = {k:v for k,v in self.jobs.items() if time.time()-v['at'] < 600}
            identity = secrets.token_hex(16)
            self.jobs[identity] = {'state': 'running', 'at': time.time()}
            self.pool.submit(self._run, identity, question)
            return identity

    def _request(self, payload, key):
        request = urllib.request.Request(
            f'https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent',
            data=json.dumps(payload).encode(),
            headers={'Content-Type': 'application/json', 'x-goog-api-key': key}, method='POST')
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.load(response)

    def _run(self, identity, question):
        start = time.perf_counter()
        try:
            cfg = self.config()
            if not self.status()['enabled']:
                raise ValueError('Disabled')
            payload = {'systemInstruction': {'parts': [{'text':
                'Answer the public factual question briefly. Do not claim access to the user, their camera, room, profile or devices. '
                'Use search for time-sensitive facts. Do not pretend to know current facts without supporting search results.'}]},
                'contents': [{'role': 'user', 'parts': [{'text': question}]}],
                'generationConfig': {'maxOutputTokens': 512, 'temperature': 0.2},
                'tools': [{'google_search': {}}]}
            result = self.transport(payload, cfg['api_key'])
            candidate = (result.get('candidates') or [{}])[0]
            text = ''.join(p.get('text', '') for p in candidate.get('content', {}).get('parts', []) if not p.get('thought'))
            if not text.strip():
                raise ValueError('Empty response')
            sources = []
            for chunk in candidate.get('groundingMetadata', {}).get('groundingChunks', []):
                web = chunk.get('web', {})
                if web.get('uri', '').startswith('https://'):
                    sources.append({'title': web.get('title', 'Source'), 'url': web['uri']})
            job = {'state': 'ready', 'text': text[:6000], 'provider': 'Gemini', 'model': MODEL,
                   'sources': sources[:8], 'usage': result.get('usageMetadata', {}),
                   'seconds': round(time.perf_counter()-start, 3), 'at': time.time()}
        except Exception:
            # Exception text can contain credentials, URLs or provider payloads.
            job = {'state': 'error', 'text': 'Gemini is unavailable right now. Local monitoring continues.', 'at': time.time()}
        with self.lock:
            self.jobs[identity] = job

    def get(self, identity):
        with self.lock:
            job = self.jobs.get(identity)
            if not job or time.time() - job['at'] > 600:
                return {'state': 'error', 'text': 'This cloud answer expired.'}
            return dict(job)
