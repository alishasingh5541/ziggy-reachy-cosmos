"""Opt in to Gemini for public-information questions, using this user's local key."""
import getpass
import json
import os
from pathlib import Path


def main():
    root=Path(os.environ.get('ZIGGY_DATA_DIR',Path(__file__).resolve().parent/'.local/resident'))
    root.mkdir(parents=True,exist_ok=True,mode=0o700)
    if input('Enable public-information lookup using your own Google project and quota? [y/N] ').lower()!='y':
        return
    key=getpass.getpass('Gemini API key: ').strip()
    if not key:raise SystemExit('No key supplied.')
    config=root/'gemini-config.json'
    stage=root/'gemini-config.tmp'
    with os.fdopen(os.open(stage,os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600),'w') as f:
        json.dump(dict(api_key=key,enabled=True,paid_usage_authorized=True),f)
    os.replace(stage,config)
    print('Public-information lookup enabled for this local profile.')


if __name__=='__main__':
    main()
