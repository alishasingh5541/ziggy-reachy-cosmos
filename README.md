# Ziggy · A winter room through Reachy’s eyes

Can a tabletop companion still see the floor beside a chair after someone moves a holiday parcel? This student-built demonstration combines a physical Reachy Mini Wireless, NVIDIA Cosmos-Reason1 and a small placement experiment in NVIDIA Warp and OpenUSD. The room below is fictional. You can reproduce the placement experiment without a robot, a model download or an NVIDIA GPU.

![Two floor plans from the same camera. A holiday parcel blocks the sight lines to two of three low markers. All three are visible when the parcel moves beside the wall.](assets/winter-coverage.png)

## Reproduce the camera-placement experiment

With Python 3.12 in a fresh environment, run:

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python winter_room.py
python -m unittest -v test_demo
```

The Warp kernel casts a line from one camera to each marker 23 cm above the floor. It tests the viewing angles, then finds the nearest intersecting box on each finite line. The two layouts use the same targets and assumed camera (1 m high, tipped down 12°, 70° × 46° field of view). Warp ran on the Mac CPU. Frame 1 of the OpenUSD scene places the parcel in the walkway. Frame 2 moves it beside the wall. Marker visibility is a geometric measurement. The real robot’s lens, people’s postures and fall detection need separate tests. [OpenUSD scene](assets/winter-room.usda) · [Computed results](assets/coverage.json) · [NVIDIA Warp](https://github.com/NVIDIA/warp) · [NVIDIA Omniverse libraries](https://developer.nvidia.com/omniverse)

## Try the physical observer on Apple silicon

The sample takes up to eight images at two samples per second and passes them in order to a local 4-bit conversion of **Cosmos-Reason1-7B**. It returns an observation, a proposed action and the inference time. An explicit floor-down or loss-of-support finding promotes a quiet response to a check-in. Malformed output appears as `unscored`. Model observations can be wrong. The full companion pairs Cosmos with a local **Gemma 4 12B** for conversation and handles the check-in dialogue. The public command exercises the observer and robot motion. It prints its result to your terminal.

On an Apple silicon Mac, install the optional observer packages in the environment. Download the model once, then pass the directory containing its `config.json`. Inference uses that local copy. Review the original and conversion model cards for the model terms. [Original NVIDIA model](https://huggingface.co/nvidia/Cosmos-Reason1-7B) · [Tested MLX conversion revision](https://huggingface.co/mlx-community/Cosmos-Reason1-7B-4bit/tree/9921dabe46e862b71f299cc6948fa78ae8a0261e)

```sh
python -m pip install -r requirements-observer.txt
hf download mlx-community/Cosmos-Reason1-7B-4bit \
  --revision 9921dabe46e862b71f299cc6948fa78ae8a0261e --local-dir .local/cosmos
python observe.py --weights .local/cosmos --video /path/to/your/clip.mp4
```

For a Reachy Mini Wireless, install Google Chrome and the optional camera packages below. A local Chromium session receives the robot’s WebRTC stream over the LAN. Use the robot's local hostname or wired address. The camera-only command uses the current posture. Adding `--demo-motion` wakes a resting robot, makes a listening gesture, samples the camera and returns the head to rest. The movement controller runs in a separate process so a camera or inference failure can still release the head. Close other robot apps before opting into motion. Camera images stay in memory. The sample runs locally and creates no video files. [Reachy Mini media architecture](https://huggingface.co/docs/reachy_mini/en/SDK/media-architecture)

```sh
python -m pip install -r requirements-camera.txt
python observe.py --weights .local/cosmos --reachy-host reachy-mini.local
python observe.py --weights .local/cosmos --reachy-host reachy-mini.local --demo-motion
```

## What happened on the bench

| Question | Observed result |
| --- | --- |
| Can the browser wake the physical robot? | Two fresh monitoring sessions started from rest. Live frames and a centered head were ready in 16.6 s with the motor service running and 8.5 s with it initially stopped. Both stops returned Reachy to rest and released the motors. Each starting condition was tested once. |
| Can the public command run on the physical robot? | The motion demo sampled 8 fresh frames from the real camera, returned a parsed Cosmos decision, and returned the head to rest. |
| Does it react to a conversational turn? | A prerecorded “Thank you” went through the browser microphone input and local speech recognition. The sensors registered both antennas moving during the reply. |
| Did the Cosmos configuration initiate check-ins on labeled falls? | 6 of 6 staged falls prompted a check-in. All 6 daily-activity clips also prompted one. Median clip start to the first check-in state across the six falls was 5.62 s. |
| Did relocating the parcel change the camera sight lines? | 1 of 3 markers visible before, 3 of 3 after. This was computed in the fictional scene. |

The replay used camera 0 of the UR Fall Detection Dataset, examples 01, 02, 03, 04, 05 and 20 in each class. The local exports placed RGB on the right and depth on the left. The full app reviewed only RGB in chronological windows of up to eight frames at 2 Hz, with two frames of overlap between full windows. The clock starts at clip playback and ends when the app opens a check-in. Audible playback and the actual instant of falling have different timestamps. This small, deliberately sensitive screen does not establish household reliability. The program above reviews one window per invocation. Add `--right-half` only for matching composite exports. [Per-clip results](assets/urfd-smoke.csv) · [UR Fall Detection Dataset](https://fenix.ur.edu.pl/mkepski/ds/uf.html)

## Project and tools

Ziggy grew from Alisha Singh’s prototype for a private assistive companion for her grandmother. Pollen Robotics and Hugging Face make Reachy Mini. NVIDIA supplies Cosmos and Warp. OpenAI Codex helped trace the browser startup sequence, implement the bounded robot movements, build the geometric check and run the replay. This repository contains the demonstration code, a fictional room, and measurements. [Earlier project on Medium](https://medium.com/@alisha5/building-a-private-on-device-ai-companion-for-my-grandmother-7c87b3267983) · [Meet Reachy Mini](https://huggingface.co/blog/reachy-mini) · [OpenUSD](https://openusd.org/release/index.html)
