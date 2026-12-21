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

A local vision pass finds face and torso positions without storing identities. Reachy can follow quietly while monitoring, approximate eye contact in an addressed conversation, and use its antennas during speech. The safety model reviews chronological frames independently of the wake phrase. The secondary floor view uses a recent position associated with the triggering time. If a selected auxiliary camera fails, the app can hand safety monitoring to a verified live Reachy view.

The optional NVIDIA Warp/OpenUSD example explores one design question within the fall use case. What floor area stays visible when the camera turns toward a resident? It holds the room and three low markers constant. The two camera poses gain visibility on one side and lose it on the other. The measurements describe lines of sight in a fictional room. [Scene](assets/fall-room.usda) · [Computed visibility](assets/coverage.json) · [NVIDIA Warp](https://github.com/NVIDIA/warp)

![Top-down diagram of the same room. With the camera facing forward, floor locations A and B are visible. With the camera turned toward the resident, B and C are visible.](assets/fall-coverage.png)

```sh
python -m unittest -v test_app_flows
python -m pip install -r requirements.txt
python fall_visibility.py
python -m unittest -v test_demo
```

## Evaluation

The hardware evaluation pairs each camera-recorded staged fall with both head configurations. The moving rig uses measured Reachy yaw and pitch to change the crop of the recording. This changes the pixels received by the real observer while keeping the resident’s action repeatable. Timing begins at clip playback and ends when the incident controller opens a check-in. The original URFD files are available from the dataset authors. [UR Fall Detection Dataset](https://fenix.ur.edu.pl/mkepski/ds/uf.html)

## Credits

Alisha Singh designed and built the companion. Pollen Robotics and Hugging Face make Reachy Mini. NVIDIA supplies Cosmos and Warp. OpenAI Codex assisted with implementation, regression testing and the camera-visibility study. Model weights and video datasets remain subject to their respective terms.
