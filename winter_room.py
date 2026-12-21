"""Check a tabletop camera's view of floor markers in a fictional winter sitting room."""
import argparse
from dataclasses import dataclass
import json
import math
from pathlib import Path

import warp as wp
from pxr import Gf, Usd, UsdGeom
from PIL import Image, ImageDraw, ImageFont


@dataclass(frozen=True)
class Box:
    name: str
    center: tuple
    size: tuple
    color: tuple

    def corner(self, side):
        return tuple(c + side * length / 2 for c, length in zip(self.center, self.size))


# Metres, Y up. The camera faces down the room (+Z), pitched toward the floor.
CAMERA = (0, 1.0, 0.20)
TILT = 12.0
HFOV, VFOV = 70.0, 46.0
MARKERS = {'A': (-1.20, .23, 3.5), 'B': (.40, .23, 3.5), 'C': (1.15, .23, 3.35)}
CHAIR = Box('Chair', (-1.78, .47, 2.10), (.72, .94, .88), (.32, .51, .52))
TABLE = Box('LowTable', (1.72, .28, 3.95), (.84, .56, .62), (.62, .45, .30))
GIFT = Box('GiftBox', (.25, .42, 1.94), (.78, .84, .62), (.83, .36, .24))
MOVED_GIFT = Box('GiftBox', (1.82, .42, 1.94), GIFT.size, GIFT.color)


@wp.kernel
def sight_lines(eye: wp.vec3, forward: wp.vec3, up: wp.vec3, half_h: float, half_v: float,
                points: wp.array(dtype=wp.vec3), lower: wp.array(dtype=wp.vec3),
                upper: wp.array(dtype=wp.vec3), hits: wp.array(dtype=int)):
    i = wp.tid()
    ray = points[i] - eye
    depth = wp.dot(ray, forward)
    result = int(-1)  # clear
    if depth <= 0.0 or wp.abs(ray[0]) > depth * half_h or wp.abs(wp.dot(ray, up)) > depth * half_v:
        result = -2  # outside the frame
    else:
        closest = float(1.0)
        for j in range(lower.shape[0]):
            near = float(0.0)
            far = float(1.0)
            lo, hi = lower[j], upper[j]
            for axis in range(3):
                direction = ray[axis]
                if wp.abs(direction) < 0.000001:
                    if eye[axis] < lo[axis] or eye[axis] > hi[axis]:
                        far = -1.0
                else:
                    a = (lo[axis] - eye[axis]) / direction
                    b = (hi[axis] - eye[axis]) / direction
                    near = wp.max(near, wp.min(a, b))
                    far = wp.min(far, wp.max(a, b))
            if near <= far and near < closest:
                closest = near
                result = j
    hits[i] = result


def evaluate(boxes, markers=MARKERS):
    rad = math.radians(TILT)
    def vectors(values):
        return wp.array(list(values), dtype=wp.vec3, device='cpu')
    hits = wp.empty(len(markers), dtype=int, device='cpu')
    wp.launch(sight_lines, dim=len(markers), device='cpu', inputs=[
        wp.vec3(*CAMERA), wp.vec3(0., -math.sin(rad), math.cos(rad)),
        wp.vec3(0., math.cos(rad), math.sin(rad)), math.tan(math.radians(HFOV/2)),
        math.tan(math.radians(VFOV/2)), vectors(markers.values()),
        vectors(b.corner(-1) for b in boxes), vectors(b.corner(1) for b in boxes), hits])
    labels = {-2: 'outside view', -1: 'clear', **{i: b.name for i, b in enumerate(boxes)}}
    return {name: labels[int(hit)] for name, hit in zip(markers, hits.numpy())}


def scene(path):
    stage = Usd.Stage.CreateNew(str(path))
    UsdGeom.SetStageUpAxis(stage, UsdGeom.Tokens.y)
    UsdGeom.SetStageMetersPerUnit(stage, 1)
    root = UsdGeom.Xform.Define(stage, '/Room')
    stage.SetDefaultPrim(root.GetPrim())
    stage.SetStartTimeCode(1)
    stage.SetEndTimeCode(2)
    stage.SetTimeCodesPerSecond(1)
    floor = Box('Floor', (0, -.035, 2.5), (4.8, .07, 5.0), (.8, .77, .69))
    for b in (floor, CHAIR, TABLE, GIFT):
        cube = UsdGeom.Cube.Define(stage, '/Room/' + b.name)
        cube.CreateSizeAttr(1.0)
        translate = cube.AddTranslateOp()
        translate.Set(Gf.Vec3d(*b.center))
        if b == GIFT:
            translate.Set(Gf.Vec3d(*b.center), 1)
            translate.Set(Gf.Vec3d(*MOVED_GIFT.center), 2)
        cube.AddScaleOp().Set(Gf.Vec3f(*b.size))
        cube.CreateDisplayColorAttr([Gf.Vec3f(*b.color)])
    for name, xyz in MARKERS.items():
        point = UsdGeom.Sphere.Define(stage, '/Room/Marker' + name)
        point.CreateRadiusAttr(.065)
        point.AddTranslateOp().Set(Gf.Vec3d(*xyz))
        point.CreateDisplayColorAttr([(.08, .56, .43)])
    camera = UsdGeom.Camera.Define(stage, '/Room/ReachyView')
    angle = math.radians(TILT)
    eye = Gf.Vec3d(*CAMERA)
    look = Gf.Matrix4d().SetLookAt(eye, eye + Gf.Vec3d(0, -math.sin(angle), math.cos(angle)), Gf.Vec3d(0, 1, 0))
    camera.AddTransformOp().Set(look.GetInverse())
    camera.CreateFocalLengthAttr(20)
    camera.CreateHorizontalApertureAttr(40 * math.tan(math.radians(HFOV / 2)))
    camera.CreateVerticalApertureAttr(40 * math.tan(math.radians(VFOV / 2)))
    camera.CreateClippingRangeAttr((.02, 20))
    stage.GetRootLayer().Save()
    path.write_text(path.read_text().rstrip() + '\n')
    reopened = Usd.Stage.Open(str(path))
    gift = UsdGeom.Xformable(reopened.GetPrimAtPath('/Room/GiftBox'))
    assert tuple(gift.ComputeLocalToWorldTransform(2).ExtractTranslation()) == MOVED_GIFT.center


def draw_plan(path, layouts, results):
    canvas = Image.new('RGB', (1200, 735), '#f9f7f1')
    d = ImageDraw.Draw(canvas)
    navy, muted, teal, rust = '#162e35', '#47616a', '#106755', '#9c432f'
    def font(size, bold=False):
        names = ['DejaVuSans' + ('-Bold' if bold else '') + '.ttf',
                 '/System/Library/Fonts/Supplemental/Arial' + (' Bold' if bold else '') + '.ttf']
        for name in names:
            try:
                return ImageFont.truetype(name, size)
            except OSError:
                pass
        return ImageFont.load_default(size=size)
    def label(pos, txt, size=22, color=navy, bold=False, anchor=None):
        d.text(pos, txt, font=font(size,bold), fill=color, anchor=anchor)
    label((46, 27), 'ZIGGY   /   CAMERA PLACEMENT STUDY', 16, teal, True)
    label((44, 54), 'Can the companion see past the holiday parcel?', 44, navy, True)
    label((47, 119), 'Same camera, three low markers, two layouts. Top view of a fictional sitting room.', 22, muted)
    for col, (layout, boxes) in enumerate(layouts.items()):
        x = 45 + col * 566
        d.rounded_rectangle((x,179,x+545,628),radius=16,fill='white',outline='#b8c9c3',width=2)
        label((x+22,199), ('01   Parcel by the walkway', '02   Parcel beside the wall')[col], 25, navy, True)
        def pt(xyz):
            return (x+273+xyz[0]*88, 564-xyz[2]*61)
        d.rectangle((x+62,259,x+484,564),fill='#edf1e9',outline='#9bb2aa',width=2)
        for name, target in MARKERS.items():
            a, b = pt(CAMERA), pt(target)
            good = results[layout][name] == 'clear'
            if good:
                d.line((a,b),fill=teal,width=3)
            else:
                for j in range(0,20,2):
                    def lerp(t):
                        return tuple(s+(e-s)*t for s,e in zip(a,b))
                    d.line((lerp(j/20),lerp((j+1)/20)),fill=rust,width=4)
        for box in boxes:
            lo,hi=pt(box.corner(-1)),pt(box.corner(1))
            rect=(lo[0],hi[1],hi[0],lo[1])
            d.rounded_rectangle(rect,radius=3,fill={'GiftBox':'#d9936d','Chair':'#9bb4b2','LowTable':'#c7ae90'}[box.name])
            label(((rect[0]+rect[2])/2,(rect[1]+rect[3])/2),{'Chair':'Chair','GiftBox':'Parcel','LowTable':'Table'}[box.name],15,navy,True,'mm')
        for name, xyz in MARKERS.items():
            px,py=pt(xyz)
            good=results[layout][name]=='clear'
            d.ellipse((px-12,py-12,px+12,py+12),fill=teal if good else rust)
            label((px,py),name,15,'white',True,'mm')
        px,py=pt(CAMERA);d.polygon([(px,py-9),(px-9,py+7),(px+9,py+7)],fill=navy)
        label((px,py+16),'Reachy camera',15,navy,True,'mt')
        count=sum(v=='clear' for v in results[layout].values())
        label((x+22,589),f'{count} of {len(MARKERS)} markers visible',22,teal,True)
    label((47,650),'Computed with NVIDIA Warp on CPU     •     Scene exported in OpenUSD',20,navy,True)
    label((47,688),'Solid lines are clear. Dashed lines are blocked. The markers measure geometric visibility.',18,muted)
    canvas.save(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=Path('assets'))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    layouts = {'walkway':[CHAIR,TABLE,GIFT], 'wall':[CHAIR,TABLE,MOVED_GIFT]}
    results = {name:evaluate(boxes) for name,boxes in layouts.items()}
    scene(args.out / 'winter-room.usda')
    draw_plan(args.out / 'winter-coverage.png', layouts, results)
    data = dict(units='metres', device='cpu', assumed_camera=dict(position=CAMERA, downward_tilt_deg=TILT,
                horizontal_fov_deg=HFOV, vertical_fov_deg=VFOV), markers=MARKERS, visibility=results)
    (args.out / 'coverage.json').write_text(json.dumps(data, indent=2)+'\n')
    print(json.dumps(results, indent=2))


if __name__ == '__main__':
    main()
