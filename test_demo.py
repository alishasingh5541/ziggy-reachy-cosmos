import unittest
from unittest.mock import patch

from observe import demonstration_motion, parse_observation
from winter_room import CAMERA, CHAIR, GIFT, MOVED_GIFT, TABLE, Box, evaluate


class CoverageTests(unittest.TestCase):
    def test_same_observer_and_targets_when_parcel_moves(self):
        self.assertEqual(evaluate([CHAIR,TABLE,GIFT]), {'A':'clear', 'B':'GiftBox', 'C':'GiftBox'})
        self.assertEqual(evaluate([CHAIR,TABLE,MOVED_GIFT]), dict.fromkeys('ABC','clear'))

    def test_clipping_and_parallel_ray(self):
        blocker = Box('Obstacle', (0,.60,1.8), (.7,.8,.7), (1,1,1))
        result = evaluate([blocker], {'past':(0,.23,3.1), 'near':(0,.8,1), 'behind':(0,1,CAMERA[2]-.5)})
        self.assertEqual(result, {'past':'Obstacle','near':'clear','behind':'outside view'})

    def test_evidence_can_promote_a_check_and_invalid_output_is_unscored(self):
        source = '{"person_down":True,"loss_of_support":false,"observation":"Person on floor.","action":"monitor"}'
        self.assertEqual(parse_observation(source)['action'], 'check_in')
        self.assertIsNone(parse_observation('unknown'))
        self.assertIsNone(parse_observation('{"action":"monitor"}'))

    def test_camera_failure_still_returns_head_to_rest(self):
        from io import BytesIO
        responses = [BytesIO(b'{"state":"free"}'), BytesIO(b'{"state":"running"}'),
                     BytesIO(b'{"control_mode":"disabled"}')]
        with patch('observe.urlopen', side_effect=responses), patch('reachy_posture.MonitoringHead') as controller:
            head = controller.return_value
            with self.assertRaisesRegex(RuntimeError, 'Camera failed'):
                with demonstration_motion('reachy-mini.local'):
                    raise RuntimeError('Camera failed')
            head.raise_head.assert_called_once()
            head.rest.assert_called_once()


if __name__ == '__main__':
    unittest.main()
