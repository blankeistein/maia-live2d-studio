import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from PIL import Image

from batch_split import PROMPTS, request_dir
from check_rear_hair import inspect_rear_hair

ROOT = Path(__file__).resolve().parents[2]
PACK = ROOT / 'public/characters/ai-gpt'


class RearHairTests(unittest.TestCase):
    def test_registered_sheets(self):
        rig = json.loads((PACK/'rig.json').read_text(encoding='utf-8'))

        def sheet(name):
            part = next(p for p in rig['parts'] if p['id'] == name)
            canvas = Image.new('RGBA', (rig['canvasWidth'], rig['canvasHeight']))
            with Image.open(ROOT / 'public' / part['src']) as cropped:
                canvas.paste(cropped, (part['bounds']['x'], part['bounds']['y']))
            return canvas

        face = sheet('face_base')
        rear = sheet('back_hair')
        fringe = sheet('hair_bangs')
        with TemporaryDirectory() as directory:
            qa = Path(directory)
            # Real bangs have a face-shaped opening and cannot serve as rear hair on their own.
            _, bad = inspect_rear_hair(fringe, face, qa)
            self.assertEqual(bad['status'], 'repair')
            _, fixed = inspect_rear_hair(fringe, face, qa, rear)
            self.assertEqual(fixed['missing_before_insert'], bad['missing_pixels'])
            self.assertEqual(fixed['missing_pixels'], 0)
            same, good = inspect_rear_hair(rear, face, qa, fringe)
            self.assertEqual(good['status'], 'review')
            self.assertEqual(good['missing_before_insert'], 0)
            self.assertEqual(same.tobytes(), rear.tobytes())
            self.assertEqual(json.loads((qa/'rear_hair.json').read_text()), good)
            with Image.open(qa/'rear_hair.png') as preview:
                preview.verify()
            with self.assertRaises(ValueError):
                inspect_rear_hair(rear, face.convert('RGB'), qa)

    def test_request_identity(self):
        png = (PACK/'avatar.png').read_bytes()
        other = (PACK/'parts/back_hair.png').read_bytes()
        base = request_dir(PACK, png, PROMPTS['p1_body'], '1:1', 6)
        self.assertEqual(base, request_dir(PACK, png, PROMPTS['p1_body'], '1:1', 6))
        self.assertNotEqual(base, request_dir(PACK, other, PROMPTS['p1_body'], '1:1', 6))
        self.assertNotEqual(base, request_dir(PACK, png, PROMPTS['p3_hair'], '1:1', 6))
        self.assertNotEqual(base, request_dir(PACK, png, PROMPTS['p1_body'], '3:4', 6))
        self.assertNotEqual(base, request_dir(PACK, png, PROMPTS['p1_body'], '1:1', 5))


if __name__ == '__main__':
    unittest.main()
