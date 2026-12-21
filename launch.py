"""Run the four-use-case Reachy Mini companion on this Mac."""
import argparse
import os
import socket
import sys
from ipaddress import IPv4Address
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RUNTIME = ROOT / 'companion'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--robot', required=True, help='IPv4 address of your Reachy Mini Wireless')
    parser.add_argument('--port',type=int,default=8877)
    parser.add_argument('--gemma-observer',action='store_true',help='Use the original Gemma 12B pair')
    args=parser.parse_args()
    address=IPv4Address(args.robot)
    if address.is_loopback or not (address.is_private or address.is_link_local):
        parser.error('Supply the robot’s address on your local network.')
    with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as route:
        route.connect((str(address),8000))
        local_ip=route.getsockname()[0]
    sys.path.insert(0,str(RUNTIME))
    os.umask(0o077)
    os.environ.update(ZIGGY_REACHY_HOST=str(address),ZIGGY_ETHERNET_IP=local_ip,
                      VLM_PORT=str(args.port),VLM_AUTOLOAD_DEFAULTS='1',
                      ZIGGY_COSMOS_DEMO='0' if args.gemma_observer else '1',
                      HF_HUB_OFFLINE='1',HF_HUB_DISABLE_TELEMETRY='1')
    os.environ.setdefault('HF_HOME',str(ROOT/'.local/huggingface'))
    os.environ.setdefault('ZIGGY_DATA_DIR',str(ROOT/'.local/resident'))
    import uvicorn
    print(f'Open http://127.0.0.1:{args.port}/record-room',flush=True)
    uvicorn.run('app:app',host='127.0.0.1',port=args.port,access_log=False)


if __name__=='__main__':
    main()
