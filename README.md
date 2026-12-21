# Ziggy · A private, on-device assistive companion

Ziggy is Alisha Singh’s student-built assistive companion for older adults and people who are blind or have low vision. In the original prototype, a camera stayed in the room so a resident could ask a question from a chair, read a letter, or receive a check-in after a fall. This version puts a Reachy Mini Wireless in the same role. Its camera and microphones supply the inputs, and its speaker, head and antennas let the companion respond. The Mac runs the models locally. [Original Medium article and demonstrations](https://medium.com/@alisha5/building-a-private-on-device-ai-companion-for-my-grandmother-7c87b3267983)

| What a resident can do | How to try it |
| --- | --- |
| Ask a question in their language | Start video monitoring and audio conversation. Say “Hi Ziggy,” then ask in Hindi, “आज कहाँ जा सकती हूँ?” (“Where could I go today?”). Local conversation works offline. Current outings require a public listing. Set a city in the local profile and enable the optional lookup to request one. |
| Read a physical letter | Hold up a sample letter and choose **Read this letter**. Reachy can face the speaker. The app reads locally verified text and asks for a better view when the page is clipped. With a legible IRS notice, it can read the printed June 15 deadline and suggest speaking to a tax accountant. Use a fictional notice when giving a demonstration. |
| Receive a safety check-in | Start video monitoring with safety enabled. Reachy can quietly follow a visible walker. A suspected fall opens a spoken check-in. “I’m okay” can close it. Asking for help raises a local simulated alert. When a direct check-in goes unanswered, there is a second prompt and then a simulated alert. Reachy can look toward the last reliable position after delivering the first check-in. **Simulate possible fall** exercises the response without anyone falling. |
| Hear and acknowledge a scheduled reminder | Under **Your profile and reminders**, set the time zone, select **Español**, enter a resident-chosen label such as “medicación de la tarde” and the time `20:00`, then confirm and save. Keep the app open. With audio conversation enabled, “Recibido” shortly after the spoken reminder acknowledges receipt. The resident chooses the schedule. |

## Run the companion

The desktop runtime uses Python 3.12, Apple silicon with Metal, the macOS Swift compiler and a Chromium browser. The reference Mac Studio had 64 GB unified memory and a 40-core GPU. Install the macOS voices for the languages you want to hear. Connect the Reachy Mini Wireless to the Mac on a local network where its daemon is reachable. The launcher takes the robot’s IPv4 address and selects the corresponding local interface. No account sign-in is required for local operation.

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements-companion.txt
python prepare_models.py
python launch.py --robot ROBOT_IPV4_ADDRESS
```

Replace `ROBOT_IPV4_ADDRESS` with your robot’s actual local IPv4 address. Open the address the launcher prints, normally [the local companion](http://127.0.0.1:8877/record-room). The first download fetches pinned public Cosmos, Gemma and Whisper weights. Subsequent launches use the local files. If another robot app owns the motors, release its control before starting monitoring. Stop video monitoring to return Reachy to rest. [NVIDIA Cosmos model card](https://huggingface.co/nvidia/Cosmos-Reason1-7B) · [Gemma conversion](https://huggingface.co/mlx-community/gemma-4-12B-it-4bit) · [Reachy Mini Wireless](https://huggingface.co/docs/reachy_mini/platforms/reachy_mini/get_started)

The default demo uses **NVIDIA Cosmos-Reason1-7B (4-bit)** for observation and **Gemma 4 12B (4-bit)** for conversation. The `--gemma-observer` option selects the article’s Gemma 12B configuration for both roles. Whisper transcribes speech locally. The Mac synthesizes speech for the selected output. A local controller owns follow-up questions, timeouts and simulated alerts. The prototype does not contact an emergency service.

Camera frames, audio, letter text and the care profile stay local. For weather or current events, `python configure_lookup.py` lets you explicitly enable Gemini using your own API project and quota. Only a public query and, where relevant, a city are eligible. Medical, financial and tax decisions are outside the companion’s role. A reminder records the resident’s chosen wording and an acknowledgment records receipt.

## How head movement supports the four interactions

A local vision pass finds face and torso positions without storing identities. Reachy can follow quietly while monitoring, approximate eye contact in an addressed conversation, and use its antennas during speech. The safety model reviews chronological frames independently of the wake phrase. The secondary floor view uses a recent position from Reachy’s camera at the time of the triggering frames. With an ambiguous position or evidence from a separately placed camera, Reachy looks down in front. If a selected auxiliary camera fails, the app can hand safety monitoring to a verified live Reachy view.

The optional NVIDIA Warp/OpenUSD example explores one design question within the fall use case. What floor area stays visible when the camera turns toward a resident? It holds the room and three low markers constant. The two camera poses gain visibility on one side and lose it on the other. I ran the Warp visibility kernel on the Mac’s CPU and exported the fictional room as an OpenUSD stage. The companion runs model inference on Metal. [Scene](assets/fall-room.usda) · [Computed visibility](assets/coverage.json) · [NVIDIA Warp](https://github.com/NVIDIA/warp)

![Top-down diagram of the same room. With the camera facing forward, floor locations A and B are visible. With the camera turned toward the resident, B and C are visible.](assets/fall-coverage.png)

```sh
python -m unittest -v test_app_flows
python -m pip install -r requirements.txt
python fall_visibility.py
python -m unittest -v test_demo
```

## Evaluation

I used 12 camera-recorded UR Fall Detection Dataset (URFD) clips, six staged falls and six ordinary activities. Every clip ran once with the head centered and once with following enabled for each model pair. Each pair saw the same actions. Camera 0 clips 01–05 and 20 were used in each class. The side-by-side source files contain depth on the left and RGB on the right. [UR Fall Detection Dataset and terms](https://fenix.ur.edu.pl/mkepski/ds/uf.html)

| Observer | Head | Fall clips with a check-in | Ordinary clips with a check-in | Median to check-in | Median to playback command |
| --- | --- | ---: | ---: | ---: | ---: |
| Cosmos Reason1 7B | Fixed | 6/6 | 6/6 | 3.05 s | 3.89 s |
| Cosmos Reason1 7B | Following | 6/6 | 6/6 | 4.22 s | 5.08 s |
| Gemma 4 12B | Fixed | 6/6 | 2/6 | 6.15 s | 7.25 s |
| Gemma 4 12B | Following | 6/6 | 1/6 | 5.81 s | 6.78 s |

Both configurations use Gemma 4 12B for conversation. Cosmos opened a check-in on all six ordinary activities in each mode. The Gemma observer opened two with the head fixed and one with following. On this sample, Gemma with following delivered the best balance for the home companion. Cosmos started its check-ins sooner and interrupted ordinary activity more often. These twelve clips can expose unwanted check-ins. They are too few to establish how often a resident’s fall would be missed at home. [Results for each clip and head mode](assets/paired-falls.csv)

The Mac replayed the RGB view in real time. Reachy’s physical yaw and pitch shifted a 72% crop of each recording, so turning the head changed what the observer saw. The browser sampled the replay at roughly eight frames per second and sent chronological safety frames at about two per second. A new check-in on a fall clip counted as a detection. The same action on an ordinary clip counted as an unwanted check-in. Latency starts at the beginning of the clip. The two endpoints are the first observation of an open check-in and Reachy’s acknowledgment of the playback command. The speakers were muted. This procedure measures a repeatable camera turn; it cannot reproduce live optics, depth-dependent parallax or walking out of the original frame.

To repeat the paired test, use the filenames above from URFD and open a separate local app with its own empty data directory. Stop any other app that is currently controlling the physical head. Keep the same camera position and administrative settings across runs.

```sh
python -m pip install -r evaluation/requirements.txt
ZIGGY_DATA_DIR="$(mktemp -d)" python launch.py --robot ROBOT_IPV4_ADDRESS --port 8878
```

From a second terminal using the same Python environment, run the command below. The script mutes Reachy during evaluation, writes an output row after each trial, returns the head to rest, and restores the test preferences and previous volume. Use a fresh output path for each model configuration. To reproduce the Gemma observer comparison, start a fresh test app with `--gemma-observer`.

```sh
python evaluation/compare_moving_head.py --url http://127.0.0.1:8878 \
  --urfd /path/to/urfd --output cosmos-paired.json
```

The physical integration check started a letter-reading request from rest, verified that Reachy raised its head before opening the camera, and returned it to rest afterwards. During a check-in, dropping a test auxiliary camera feed preserved the incident and its response deadline when the real Reachy feed took over. With a controlled 15° target and evidence from Reachy’s own camera, the measured floor look was 15.0° toward the target and 13.3° down. Both antennas alternated six times during a spoken reply on each output route. Nobody had to fall for the hardware check.

The four application acceptance checks cover addressed Hindi speech, an IRS notice with a deadline, the three responses to a fall check-in, and a Spanish reminder. Nine additional camera and tracking regressions run with `node --test evaluation/test_camera_frames.cjs evaluation/test_walking.cjs`. The app also answered a Hindi arithmetic question through local inference and read the June 15 deadline from a fictional letter through local OCR.

## Credits

Alisha Singh designed and built the companion. Pollen Robotics and Hugging Face make Reachy Mini. NVIDIA supplies Cosmos and Warp. OpenAI Codex assisted with implementation, regression testing and the camera-visibility study. Model weights and video datasets remain subject to their respective terms.
