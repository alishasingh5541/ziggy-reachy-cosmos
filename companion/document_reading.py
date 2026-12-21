"""Apple Vision OCR for reading exact text. Only the executable is cached."""
import hashlib
import io
import re
import json
import os
import subprocess
import tempfile
import threading
from pathlib import Path

BUILD_LOCK = threading.Lock()
SOURCE = Path(__file__).with_name('read_document.swift')


def executable():
    digest = hashlib.sha256(SOURCE.read_bytes()).hexdigest()[:20]
    folder = Path.home()/'Library/Caches/ZiggyCompanion'
    target = folder/('read-document-'+digest)
    with BUILD_LOCK:
        if not target.exists():
            folder.mkdir(parents=True, exist_ok=True, mode=0o700)
            with tempfile.TemporaryDirectory(dir=folder) as tmp:
                built=Path(tmp)/'reader'
                subprocess.run(['/usr/bin/swiftc','-O',str(SOURCE),'-o',str(built)],
                               check=True, timeout=60, stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
                os.replace(built,target)
    return target


def read(image, locale):
    buffer=io.BytesIO()
    image.save(buffer,format='PNG')
    try:
        result=subprocess.run([str(executable()),locale.replace('_','-')],input=buffer.getvalue(),
                              capture_output=True,check=True,timeout=40)
        return json.loads(result.stdout)
    except (OSError,subprocess.SubprocessError,ValueError):
        return None


def person_targets(image):
    """Local, anonymous face and torso locations. A detector failure supplies no motor target."""
    image.thumbnail((384, 384))
    buffer = io.BytesIO()
    image.save(buffer, format='JPEG')
    try:
        result = subprocess.run([str(executable()), '--person-targets'], input=buffer.getvalue(),
                                capture_output=True, check=True, timeout=2)
        return json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        return []


def single_face_center(image):
    """Normalized position from the upper left, only when one clear face is visible."""
    image.thumbnail((384, 384))
    buffer=io.BytesIO()
    image.save(buffer, format='JPEG')
    try:
        result=subprocess.run([str(executable()), '--speaker-position'], input=buffer.getvalue(),
                              capture_output=True, check=True, timeout=2)
        centers=json.loads(result.stdout)
        if len(centers)==1 and len(centers[0])==2 and all(0 <= v <= 1 for v in centers[0]):
            return centers[0]
    except (OSError, subprocess.SubprocessError, ValueError, TypeError):
        pass
    return None


def single_face_position(image):
    center = single_face_center(image)
    return center[0] if center else None


def response(status, lines, locale):
    prompts={
        'en':('I can read','Please show the whole page, including its edges.',
              'Hold the page still, a little closer to the camera. I couldn’t verify the lettering.'),
        'es':('Puedo leer','Muestra la página completa, incluidos los bordes.',
              'Acerca un poco la página y mantenla quieta. No pude verificar las letras.'),
        'hi':('मैं यह पढ़ पा रही हूँ','कृपया पन्ने के चारों किनारे दिखाएँ।',
              'पन्ना थोड़ा पास लाकर स्थिर रखें। अक्षर साफ़ नहीं पढ़ पाए।')}
    intro,edges,closer=prompts.get(locale.split('_')[0],prompts['en'])
    if not lines:
        return 'partial',closer
    clipped=any(min(r['x'],r['y'],1-r['right'],1-r['top'])<.025 for r in lines)
    # A well-formed OCR word can still be half a deadline cut off by the frame.
    if clipped or status=='partial':
        return 'partial',edges
    excerpt=' '.join(r['text'] for r in lines)
    if len(excerpt)>780:
        excerpt=excerpt[:780].rsplit(' ',1)[0]+'…'
    answer=intro+' “'+excerpt+'”'
    if re.search(r'\b(?:IRS|Internal Revenue Service)\b',excerpt,re.I):
        guide={'en':'You can ask your tax accountant to help you respond.',
               'es':'Puedes pedirle a tu asesor fiscal que te ayude a responder.',
               'hi':'जवाब देने में मदद के लिए आप अपने कर सलाहकार से बात कर सकते हैं।'}
        answer+=' '+guide.get(locale.split('_')[0],guide['en'])
    return 'readable',answer
