import unittest

from fall_visibility import CAMERA, CHAIR, TABLE, VIEWS, Box, evaluate


class FallVisibilityTests(unittest.TestCase):
    def test_only_the_head_direction_changes(self):
        boxes=[CHAIR,TABLE]
        self.assertEqual(evaluate(boxes), {'A':'clear','B':'clear','C':'outside view'})
        self.assertEqual(evaluate(boxes,yaw=VIEWS['toward_resident']), {'A':'outside view','B':'clear','C':'clear'})

    def test_clipping_and_parallel_ray(self):
        blocker=Box('Obstacle',(0,.60,1.8),(.7,.8,.7),(1,1,1))
        result=evaluate([blocker], {'past':(0,.23,3.1),'near':(0,.8,1),'behind':(0,1,CAMERA[2]-.5)})
        self.assertEqual(result, {'past':'Obstacle','near':'clear','behind':'outside view'})


if __name__ == '__main__':
    unittest.main()
