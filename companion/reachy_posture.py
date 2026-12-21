"""Bounded local movements for Reachy Mini Wireless on the Ziggy checkout."""
import math
import time

# Neutral and supported sleep positions, in metres and radians.
NEUTRAL = dict(x=0., y=0., z=0., roll=0., pitch=0., yaw=0.)
REST = dict(x=-.021, y=.001, z=-.044, roll=-.00110, pitch=.42563, yaw=-.00439)
AWAKE_ANTENNAS = [-.1745, .1745]
REST_ANTENNAS = [-3.05, 3.05]
CENTER_TOLERANCE = math.radians(.75)
PITCH_TOLERANCE = math.radians(.65)


class AntennaPositionUnconfirmed(ValueError):
    """The optional gesture missed its measured position."""


class SpeakerYawDrift(ValueError):
    """The supported head settled away from its verified tracking pose."""

def within_tolerance(measured, target, tolerance):
    return isinstance(measured, (int, float)) and math.isfinite(measured) and abs(measured-target) <= tolerance


class MonitoringHead:
    def __init__(self, request):
        self.request = request
        self.owns_motors = False
        self.target = None
        self.home = NEUTRAL.copy()
        self.follow_yaw = None
        self.follow_pitch = 0.0

    def state(self):
        return self.request('/api/state/full?with_target_head_pose=true')

    def available(self):
        return self.request('/api/apps/current-app-status') is None and not self.request('/api/move/running')

    def move(self, pose, antennas, duration):
        self.request('/api/move/goto', dict(head_pose=pose, body_yaw=0., antennas=antennas,
                                            duration=duration, interpolation='minjerk'))
        self.target = pose.copy()
        time.sleep(duration + .25)
        deadline = time.monotonic() + 2
        while self.request('/api/move/running'):
            if time.monotonic() >= deadline:
                raise RuntimeError('Reachy did not finish its movement.')
            time.sleep(.1)
        return self.state()

    def raise_head(self):
        deadline = time.monotonic() + 25
        start_requested = False
        while True:
            status = self.request('/api/daemon/status')
            if status['state'] == 'running' and (status.get('backend_status') or {}).get('ready'):
                break
            if status['state'] == 'error' or time.monotonic() >= deadline:
                raise RuntimeError('Reachy’s motor service did not become ready. Check the robot dashboard.')
            if status['state'] in ('stopped', 'not_initialized') and not start_requested:
                self.request('/api/daemon/start?wake_up=false', {})
                start_requested = True
            time.sleep(.25)
        lock = self.request('/api/daemon/robot-app-lock-status')
        if lock.get('state') != 'free' or not self.available():
            raise RuntimeError('Another controller is using Reachy. Stop it before starting monitoring.')
        state = self.state()
        mode = state['control_mode']
        pose = state['head_pose']
        resting = pose['z'] < -.025 and pose['pitch'] > math.radians(14)
        if mode not in ('disabled', 'enabled') and not (mode == 'gravity_compensation' and resting):
            raise RuntimeError('Reachy is already under motor control. Stop the other controller and retry.')
        self.owns_motors = True
        self.target = None
        if mode != 'enabled':
            self.request('/api/motors/set_mode/enabled', {})
        if resting:
            self.request('/api/move/play/wake_up', {})
            deadline = time.monotonic()+12
            # The firmware queues its wake animation before reporting the first movement.
            time.sleep(.2)
            while self.request('/api/move/running') or self.state()['head_pose']['z'] < -.025:
                if time.monotonic() >= deadline:
                    raise RuntimeError('Reachy did not finish waking. Check that the head can move freely.')
                time.sleep(.15)
        return self.center(raising=True)

    def center(self, raising=False):
        if not self.owns_motors or self.state()['control_mode'] != 'enabled' or not self.available():
            raise RuntimeError('Reachy is unavailable for centering.')
        # A direct return to zero varies with the direction of approach on this unit.
        # Approach from one side and correct using actual yaw and pitch.
        target = self.home.copy()
        approach = dict(NEUTRAL, pitch=math.radians(5), yaw=math.radians(12))
        for attempt in range(4):
            self.move(approach, AWAKE_ANTENNAS, 3.2 if raising and attempt == 0 else 1.1)
            state = self.move(target, AWAKE_ANTENNAS, 1.25)
            pose = state['head_pose']
            if state['control_mode'] != 'enabled':
                raise RuntimeError('Head motors were disabled during centering.')
            if not all(isinstance(pose.get(axis), (int, float)) and math.isfinite(pose[axis]) for axis in ('yaw','pitch')):
                raise RuntimeError('Reachy could not read its centering position.')
            if (abs(pose['yaw']) <= CENTER_TOLERANCE and abs(pose['pitch']) <= PITCH_TOLERANCE
                    and self.upright(pose)):
                self.home = target.copy()
                self.follow_yaw = None
                self.follow_pitch = 0.0
                return pose
            for axis in ('pitch', 'yaw'):
                target[axis] = max(-math.radians(8), min(math.radians(8), target[axis] - pose[axis]))
        raise RuntimeError('Reachy could not verify its upright, centered position.')

    @staticmethod
    def upright(pose):
        return abs(pose['pitch']) < math.radians(6) and abs(pose['roll']) < math.radians(6) and abs(pose['z']) < .012

    def check(self):
        state = self.state()
        pose = state['head_pose']
        supported = self.tracking_pose(pose, self.follow_pitch) if self.follow_yaw is not None else self.upright(pose)
        if state['control_mode'] != 'enabled' or not supported:
            raise RuntimeError('Reachy lost its upright monitoring position.')
        yaw = pose.get('yaw')
        if not isinstance(yaw, (int, float)) or not math.isfinite(yaw):
            raise RuntimeError('Reachy could not verify its monitoring position.')
        if not within_tolerance(yaw, self.follow_yaw or 0, math.radians(4)):
            if self.follow_yaw is not None:
                raise SpeakerYawDrift('Reachy shifted during speaker tracking.')
            raise RuntimeError('Reachy lost its centered monitoring position.')

    def center_after_follow(self):
        """Use the calibrated forward target for short speaker turns."""
        state = self.state()
        if not self.owns_motors or state['control_mode'] != 'enabled' or not self.available():
            raise RuntimeError('Reachy is unavailable for centering.')
        expected = state.get('target_head_pose')
        if self.target and expected and not all(within_tolerance(expected.get(k), v, .004) for k, v in self.target.items()):
            raise RuntimeError('Another controller took over the head.')
        target = self.home.copy()
        for attempt in range(2):
            state = self.move(target, AWAKE_ANTENNAS, .55)
            pose = state['head_pose']
            if (state['control_mode'] != 'enabled' or abs(pose['roll']) >= math.radians(6)
                    or abs(pose['z']) >= .012 or abs(pose['pitch']) >= math.radians(16)):
                raise RuntimeError('Reachy lost head support while returning to the room view.')
            if not all(isinstance(pose.get(axis), (int, float)) and math.isfinite(pose[axis]) for axis in ('yaw', 'pitch')):
                raise RuntimeError('Reachy could not read its forward position.')
            if abs(pose['yaw']) <= math.radians(2.5) and abs(pose['pitch']) <= math.radians(3):
                self.follow_yaw = None
                self.follow_pitch = 0.0
                return pose
            # Backlash depends on the direction of the return. Trim the target
            # once from feedback before invoking the longer startup alignment.
            for axis in ('yaw', 'pitch'):
                target[axis] = max(-math.radians(8), min(math.radians(8), target[axis] - pose[axis]))
        return self.center()

    @staticmethod
    def tracking_pose(pose, pitch):
        return (within_tolerance(pose.get('pitch'), pitch, math.radians(5))
                and abs(pose['pitch']) < math.radians(16)
                and abs(pose['roll']) < math.radians(6) and abs(pose['z']) < .012)

    def follow(self, offset, limit, pitch_step=0):
        """Follow in two axes from the measured pose, within the camera's monitoring envelope."""
        if not self.owns_motors or not self.available():
            raise RuntimeError('Reachy is unavailable for speaker tracking.')
        self.check()
        pose = self.state()['head_pose']
        current = {k:math.degrees(pose[k]) for k in ('yaw','pitch')}
        pitch_limit = 8 if limit <= 18 else 12
        goal = {'yaw':max(-limit, min(limit, current['yaw'] + max(-12, min(12, offset)))),
                'pitch':max(-pitch_limit, min(pitch_limit, current['pitch'] + max(-5, min(5, pitch_step))))}
        if any(abs(goal[k]-current[k]) >= 2 for k in goal):
            target = {k:math.radians(v) for k,v in goal.items()}
            # Start at the last actuator command and move by the measured error.
            # A small listening tilt can leave the physical pitch a few degrees
            # from zero even after the neutral command has been restored.
            cmd = (self.target or self.home).copy()
            for axis in target:
                cmd[axis] += target[axis] - (pose[axis] if self.target else 0)
            for attempt in range(3):
                for axis, bound in [('yaw',28),('pitch',14)]:
                    cmd[axis] = max(-math.radians(bound), min(math.radians(bound), cmd[axis]))
                state = self.move(cmd, AWAKE_ANTENNAS, .45)
                pose = state['head_pose']
                if state['control_mode'] != 'enabled' or abs(pose['roll']) >= math.radians(6) or abs(pose['z']) >= .012:
                    raise RuntimeError('Reachy lost head support during speaker tracking.')
                if not all(isinstance(pose.get(k), (int,float)) and math.isfinite(pose[k]) for k in target):
                    raise RuntimeError('Reachy could not read the speaker-following position.')
                inside_limits = (abs(pose['yaw']) <= math.radians(limit+.75)
                                 and abs(pose['pitch']) <= math.radians(pitch_limit+.65))
                if (inside_limits and within_tolerance(pose['pitch'],target['pitch'],math.radians(4))
                        and within_tolerance(pose['yaw'],target['yaw'],math.radians(4))):
                    self.follow_yaw = pose['yaw']
                    self.follow_pitch = pose['pitch']
                    break
                for axis in target:
                    cmd[axis] += target[axis]-pose[axis]
                    bound = pitch_limit if axis=='pitch' else limit
                    if abs(pose[axis])>math.radians(bound):
                        cmd[axis] -= math.copysign(math.radians(1.5),pose[axis])
            else:
                raise ValueError('Reachy could not confirm the speaker-following position.')
        return round(math.degrees(pose['yaw']),2)

    def expression(self, listening, cheerful=False, interrupted=None):
        """A short listening tilt or speaking nod, relative to the current camera direction."""
        self.check()
        if not self.owns_motors or not self.target or not self.available():
            raise ValueError('Head gesture unavailable.')
        base = self.target.copy()
        pose = base.copy()
        pose['roll'] = math.radians(4 if listening or cheerful else -2)
        pose['pitch'] = max(-math.radians(14), min(math.radians(14), base['pitch'] + math.radians(-2 if listening else 4)))
        raised = [-.82,.50] if cheerful else ([-.68,.68] if listening else [-.50,.35])
        first = self.move(pose, raised, .30)
        if first['control_mode'] != 'enabled':
            raise RuntimeError('Reachy lost head support during its gesture.')
        if cheerful and not (interrupted and interrupted()):
            wave = dict(pose,roll=math.radians(-3))
            second = self.move(wave, [-.40,.80], .30)
            if second['control_mode'] != 'enabled':
                raise RuntimeError('Reachy lost head support during its gesture.')
        restored = self.move(base, AWAKE_ANTENNAS, .35)
        if restored['control_mode'] != 'enabled' or not self.tracking_pose(restored['head_pose'], self.follow_pitch):
            raise RuntimeError('Reachy could not return to its speaking posture.')
        if not all(within_tolerance(a,b,.22) for a,b in zip(first.get('antennas_position',[]),raised)) or len(first.get('antennas_position',[]))!=2:
            raise AntennaPositionUnconfirmed('Reachy could not confirm its antenna gesture.')

    def glance(self, view, interrupted, floor_yaw=0):
        # Both axes are verified before an image can be attributed to this view.
        targets = {'left': {'yaw':18}, 'right': {'yaw':-18}, 'nod': {'pitch':6},
                   'floor': {'pitch':13, 'yaw':max(-22, min(22, floor_yaw))}}[view]
        goals = {axis:math.radians(degrees) for axis,degrees in targets.items()}
        command = self.home.copy()
        for axis,goal in goals.items():
            command[axis] += goal
        antennas = [-.42,.42] if view=='nod' else AWAKE_ANTENNAS
        for attempt in range(2):
            if interrupted():
                raise InterruptedError('A safety check-in has priority.')
            state = self.move(command, antennas, .65 if view=='nod' else 1.1)
            measured = state['head_pose']
            if state['control_mode'] != 'enabled':
                raise RuntimeError('Head support was lost during movement.')
            if not all(isinstance(measured.get(a),(float,int)) and math.isfinite(measured[a]) for a in goals):
                raise RuntimeError('Reachy could not read its position.')
            errors = {a:g-measured[a] for a,g in goals.items()}
            if max(map(abs,errors.values())) <= math.radians(2 if view=='nod' else 3):
                break
            for axis,error in errors.items():
                command[axis] = max(-math.radians(28),min(math.radians(28),command[axis]+error))
        if max(map(abs,errors.values())) > math.radians(3 if view=='nod' else 5):
            raise ValueError('That view could not be reached accurately.')
        return {k:round(math.degrees(measured[k]),2) for k in ('pitch','yaw')}

    def antenna_cue(self, side=None):
        # An antenna-only move leaves the room camera pointed in the monitoring direction.
        if not self.owns_motors or self.target is None:
            raise RuntimeError('Reachy must be upright to signal with its antennas.')
        # Without a head target the daemon adopts the measured pose, silently changing
        # the owner's target and causing the later rest operation to refuse control.
        pose = self.target.copy()
        verified = True
        peak = {'left':[-.57,.31], 'right':[-.32,.58]}.get(side,[-.60,.60])
        for position in (peak, AWAKE_ANTENNAS):
            state = self.move(pose, position, .20 if side else .35)
            measured = state['antennas_position']
            if len(measured) != 2 or not all(within_tolerance(a,b,.18) for a,b in zip(measured,position)):
                verified = False
        if not verified:
            raise AntennaPositionUnconfirmed('Reachy could not confirm the antenna gesture.')
        return state['antennas_position']

    def rest(self):
        if not self.owns_motors:
            return
        state = self.state()
        if state['control_mode'] == 'disabled':
            self.owns_motors = False
            return
        target = state.get('target_head_pose')
        if (state['control_mode'] != 'enabled' or self.request('/api/apps/current-app-status') is not None
                or (self.target and target and not all(within_tolerance(target.get(k), v, .004) for k, v in self.target.items()))):
            self.owns_motors = False
            raise RuntimeError('Another controller took over the head.')
        if self.request('/api/move/running'):
            raise RuntimeError('A movement is still in progress. Reachy could not return to rest.')
        state = self.move(REST, REST_ANTENNAS, 3.5)
        pose = state['head_pose']
        antennas = state['antennas_position']
        if (not within_tolerance(pose.get('z'), REST['z'], .008)
                or not within_tolerance(pose.get('pitch'), REST['pitch'], math.radians(8))
                or len(antennas) != 2 or not all(within_tolerance(a,b,.16) for a,b in zip(antennas, REST_ANTENNAS))):
            raise RuntimeError('Rest position was not confirmed. Head support remains on.')
        self.request('/api/motors/set_mode/disabled', {})
        if self.state()['control_mode'] != 'disabled':
            raise RuntimeError('Reachy could not confirm its motors are off.')
        self.owns_motors = False

def gravity(imu):
    if not imu:return None
    vector = imu.get('accelerometer')
    if not vector or len(vector)!=3 or not all(math.isfinite(x) for x in vector):return None
    length = math.sqrt(sum(x*x for x in vector))
    if not 7.5 <= length <= 12:return None
    return tuple(x/length for x in vector)


def tilt_degrees(reference, current):
    if not reference or not current:return None
    dot = max(-1., min(1., sum(a*b for a,b in zip(reference, current))))
    return math.degrees(math.acos(dot))
