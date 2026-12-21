"""Receive Reachy’s LAN video in Chromium. Only signaling crosses the Python websocket."""
import asyncio
import base64
from contextlib import suppress
import io
import json
from pathlib import Path
import socket

from PIL import Image


async def capture(host, count, hz):
    from playwright.async_api import async_playwright
    from websockets.asyncio.client import connect
    loop = asyncio.get_running_loop()
    robot_ip = (await loop.getaddrinfo(host, 8443, family=socket.AF_INET, type=socket.SOCK_STREAM))[0][4][0]
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as route:
        route.connect((robot_ip, 8443))
        local_ip = route.getsockname()[0]

    async def candidate(line):
        fields = line.split()
        if len(fields) < 8 or fields[7] != 'host':
            return None
        if fields[4].endswith('.local'):
            try:
                entries = await asyncio.wait_for(loop.getaddrinfo(fields[4], None, family=socket.AF_INET), 2)
            except (OSError, TimeoutError):
                return None
            if local_ip not in {e[4][0] for e in entries}:
                return None
            fields[4] = local_ip
        return ' '.join(fields) if fields[4] == local_ip else None

    async with async_playwright() as pw, connect(f'ws://{robot_ip}:8443', proxy=None, open_timeout=6) as remote:
        browser = await pw.chromium.launch(channel='chrome', headless=True)
        try:
            page = await browser.new_page()
            # A local browser origin enables WebRTC. This inline page opens no HTTP server.
            await page.route('http://127.0.0.1/', lambda route:route.fulfill(content_type='text/html', body='<video muted autoplay playsinline></video>'))
            await page.goto('http://127.0.0.1/')

            async def send(message):
                if 'ice' in message:
                    line = await candidate(message['ice']['candidate'])
                    if not line:
                        return
                    message['ice']['candidate'] = line
                if 'sdp' in message:
                    filtered = []
                    for line in message['sdp']['sdp'].split('\r\n'):
                        if line.startswith('a=candidate:'):
                            line = await candidate(line[2:])
                            if line is None:
                                continue
                            line = 'a=' + line
                        filtered.append(line)
                    message['sdp']['sdp'] = '\r\n'.join(filtered)
                await remote.send(json.dumps(message))

            await page.expose_function('sendSignal', send)
            await page.add_script_tag(path=str(Path(__file__).with_name('reachy_receiver.js')))
            await page.evaluate('ip=>openReceiver(ip)', robot_ip)

            async def incoming():
                async for message in remote:
                    await page.evaluate('m=>receiveSignal(m)', json.loads(message))
                raise ConnectionError('Reachy closed the camera connection.')

            signal_task = asyncio.create_task(incoming())
            frames_task = asyncio.create_task(page.evaluate('args=>sampleVideo(...args)', [count, hz]))
            try:
                done, _ = await asyncio.wait((signal_task, frames_task), timeout=30, return_when=asyncio.FIRST_COMPLETED)
                if signal_task in done:
                    signal_task.result()
                if frames_task not in done:
                    raise TimeoutError('Reachy did not deliver fresh camera frames. Check power and the wired connection.')
                encoded = frames_task.result()
                return [(item['at'], Image.open(io.BytesIO(base64.b64decode(item['jpeg'].split(',',1)[1]))).convert('RGB'))
                        for item in encoded]
            finally:
                for task in (signal_task,frames_task):
                    task.cancel()
                await asyncio.gather(signal_task,frames_task,return_exceptions=True)
                with suppress(Exception):
                    await page.evaluate('()=>closeReceiver()')
        finally:
            await browser.close()
