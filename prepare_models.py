"""Fetch public model weights once. No resident data or device is used."""
import json
import os
from pathlib import Path

ROOT=Path(__file__).resolve().parent
os.environ.setdefault('HF_HOME',str(ROOT/'.local/huggingface'))
os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY','1')
from huggingface_hub import snapshot_download


def main():
    runtime=ROOT/'companion'
    specs=json.loads((runtime/'models.json').read_text())
    for key,spec in specs.items():
        print('Downloading',spec['repo'],flush=True)
        snapshot_download(spec['repo'],revision=spec['revision'],local_dir=ROOT/'.local/models'/key,
                          allow_patterns=['*.json','*.safetensors','*.txt','*.model','*.jinja','*.tiktoken'])
    asr=json.loads((runtime/'asr-model.json').read_text())
    snapshot_download(asr['repo'],revision=asr['revision'],
                      allow_patterns=['config.json','weights.npz','weights.safetensors'])


if __name__=='__main__':
    main()
