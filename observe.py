"""Sample a local movie or a Reachy Mini camera and run one local Cosmos observation."""
import argparse
from contextlib import contextmanager
import ipaddress
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from urllib.request import Request, urlopen

from PIL import Image


@contextmanager
def demonstration_motion(host):
    from reachy_posture import MonitoringHead
    def request(path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = Request(f'http://{host}:8000' + path, data=data, headers={'Content-Type':'application/json'})
        with urlopen(req, timeout=5) as response:
            return json.load(response)
    if request('/api/daemon/robot-app-lock-status').get('state') != 'free':
        raise RuntimeError('The robot is in use. Close its current app first.')
    if request('/api/daemon/status')['state'] == 'running' and request('/api/state/full')['control_mode'] != 'disabled':
        raise RuntimeError('Start this motion demo with Reachy resting and its motors disabled.')
    head = MonitoringHead(request)
    try:
        head.raise_head()
        head.expression(listening=True)
        yield head
    finally:
        head.rest()


def camera_frames(host, count, hz):
    import asyncio
    from reachy_camera import capture
    return asyncio.run(capture(host, count, hz))


def video_frames(path, count, hz, start, right_half):
    import cv2
    movie = cv2.VideoCapture(str(path))
    frames = []
    try:
        fps = movie.get(cv2.CAP_PROP_FPS)
        if not movie.isOpened() or not (fps > 0):
            raise ValueError('The video could not be opened.')
        for i in range(count):
            index = round((start + i / hz) * fps)
            movie.set(cv2.CAP_PROP_POS_FRAMES, index)
            ok, bgr = movie.read()
            if not ok:
                break
            if right_half:
                bgr = bgr[:, bgr.shape[1] // 2:]
            frames.append((index / fps, Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))))
    finally:
        movie.release()
    if len(frames) < 2:
        raise ValueError('The selected video interval contains fewer than two readable samples.')
    return frames


def parse_observation(text):
    text = text.strip()
    if text.startswith('```') and text.endswith('```'):
        text = text.partition('\n')[2][:-3].strip()
    text = re.sub(r'"(?:\\.|[^"\\])*"|\b(?:True|False)\b',
                  lambda m: {'True':'true', 'False':'false'}.get(m[0], m[0]), text)
    try:
        value = json.loads(text)
    except json.JSONDecodeError:
        return None
    if (not isinstance(value, dict) or value.get('action') not in
            ('monitor','soft','check_in','alert','view_uncertain') or
            not isinstance(value.get('person_down'), bool) or
            not isinstance(value.get('loss_of_support'), bool) or
            not isinstance(value.get('observation'), str) or not value['observation'].strip()):
        return None
    result = {key:value[key] for key in ('action','person_down','loss_of_support','observation')}
    if (result['person_down'] or result['loss_of_support']) and result['action'] in ('monitor','soft','view_uncertain'):
        result['action'] = 'check_in'
    return result


def observe(samples, directory):
    os.environ['HF_HUB_OFFLINE'] = '1'
    os.environ['HF_HUB_DISABLE_TELEMETRY'] = '1'
    from mlx_vlm import load, stream_generate
    from mlx_vlm.prompt_utils import apply_chat_template
    model, processor = load(str(directory), trust_remote_code=False)
    times = [at for at, image in samples]
    frames = [image for at, image in samples]
    for image in frames:
        image.thumbnail((960, 960))
    policy = Path(__file__).with_name('observer_prompt.txt').read_text()
    context = {'frames':[{'frame':i+1,'captured_at':round(at-times[0],3)} for i,at in enumerate(times)],
               'acknowledged_incident':None, 'response':None}
    messages = [{'role':'system','content':'You are a careful visual safety observer.'},
                {'role':'user','content':policy + '\n' + json.dumps(context)}]
    prompt = apply_chat_template(processor, model.config, messages, num_images=len(frames), enable_thinking=False)
    started = time.perf_counter()
    text = ''.join(piece.text for piece in stream_generate(model, processor, prompt, image=frames,
                                                           temperature=0.0, max_tokens=256))
    elapsed = round(time.perf_counter() - started, 2)
    decision = parse_observation(text)
    if decision is None:
        return {'status':'unscored','reason':'Invalid observer output','samples':len(frames),'inference_seconds':elapsed}
    return {'status':'parsed',**decision,'samples':len(frames),'inference_seconds':elapsed}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    source = p.add_mutually_exclusive_group(required=True)
    source.add_argument('--video', type=Path)
    source.add_argument('--reachy-host', help='Reachy Mini Wireless hostname on your local network')
    p.add_argument('--demo-motion', action='store_true', help='Wake a resting Reachy, make a listening gesture and return to rest')
    p.add_argument('--weights', type=Path, required=True, help='Local MLX Cosmos-Reason1-7B-4bit model directory')
    p.add_argument('--start', type=float, default=0, help='Start time in seconds in a video')
    p.add_argument('--right-half', action='store_true', help='Select RGB in a depth-left / RGB-right composite video')
    args = p.parse_args()
    if not (args.weights / 'config.json').is_file():
        p.error('Provide a local model directory containing config.json.')
    if args.start < 0 or (args.reachy_host and (args.start or args.right_half)):
        p.error('--start and --right-half apply only to video files. Start must be nonnegative.')
    if args.demo_motion and not args.reachy_host:
        p.error('--demo-motion requires --reachy-host.')
    if args.reachy_host:
        local_name = re.fullmatch(r'[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.local', args.reachy_host)
        try:
            private_ip = ipaddress.IPv4Address(args.reachy_host).is_private
        except ValueError:
            private_ip = False
        if not (local_name or private_ip):
            p.error('Use a .local robot hostname or a private IPv4 address.')
    if args.demo_motion:
        # Keep native camera/ML libraries out of the process responsible for returning the head to rest.
        worker = [sys.executable, str(Path(__file__).resolve()), '--reachy-host', args.reachy_host,
                  '--weights', str(args.weights.resolve())]
        with demonstration_motion(args.reachy_host):
            return subprocess.run(worker, timeout=90).returncode
    frames = (camera_frames(args.reachy_host, 8, 2) if args.reachy_host else
              video_frames(args.video, 8, 2, args.start, args.right_half))
    result = observe(frames, args.weights)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result['status'] == 'parsed' else 2


if __name__ == '__main__':
    sys.exit(main())
