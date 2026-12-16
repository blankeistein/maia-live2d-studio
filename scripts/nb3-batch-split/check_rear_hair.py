import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw


def inspect_rear_hair(back, face, out, insert=None):
    """Inspect registered full-canvas layers. Shadow data only picks where to look by eye."""
    if back.size != face.size or back.mode != 'RGBA' or face.mode != 'RGBA':
        raise ValueError('Use aligned RGBA sheets on the same canvas, before trimming.')
    alpha = np.asarray(face.getchannel('A'))
    n, labels, stats, _ = cv2.connectedComponentsWithStats((alpha > 128).astype('uint8'))
    if n < 2:
        raise ValueError('Face base is empty. Check the face crop and layer order.')
    main = 1 + np.argmax(stats[1:, cv2.CC_STAT_AREA])
    x, y, w, h = map(int, stats[main, :4])
    # Exclude stray noise, ear tips and antialiased edges. Edges stay in the check image.
    radius = max(1, round(min(w, h) * .05))
    mask = (labels == main).astype('uint8')
    core = cv2.erode(mask, np.ones((2*radius+1, 2*radius+1), np.uint8)).astype(bool)
    if not core.any():
        raise ValueError('No measurable face interior. Check the face mask.')
    if back.getchannel('A').getextrema()[0] == 255:
        raise ValueError('Rear hair is opaque over the entire canvas. Request native transparency.')
    a = np.asarray(back.getchannel('A'))
    gap = core & (a < 128)
    before = int(gap.sum())
    if before and insert is not None:
        if insert.mode != 'RGBA' or insert.size != face.size:
            raise ValueError('Rear insert must be RGBA on the same canvas as the face.')
        # Insert only behind the face plus its motion margin. Keep the original rear silhouette and never overwrite painted pixels.
        margin = cv2.dilate(mask, np.ones((4*radius+1, 4*radius+1), np.uint8))
        matte = np.asarray(insert.getchannel('A')) * margin
        fill = insert.copy()
        fill.putalpha(Image.fromarray(matte))
        back = Image.alpha_composite(fill, back)
        a = np.asarray(back.getchannel('A'))
        gap = core & (a < 128)
    # Compare only the lower face and around the jaw. Neighbours may mix in a collar, hair accessory or transparent background.
    chin = np.arange(back.height)[:, None] >= y + .6*h
    around = cv2.dilate(mask, np.ones((4*radius+1, 4*radius+1), np.uint8)).astype(bool)
    inside = core & chin & (a >= 220)
    edge = around & (mask == 0) & chin & (a >= 220)
    light = np.asarray(back.convert('L'))

    def median(region):
        return round(float(np.median(light[region])), 1) if region.any() else None

    report = {
        'status': 'repair' if gap.any() else 'review',
        'missing_before_insert': before,
        'face_box': [x, y, w, h],
        'core_pixels': int(core.sum()), 'missing_pixels': int(gap.sum()),
        'behind_jaw_luma': median(inside), 'nearby_luma': median(edge),
    }
    # Numbers are for visual inspection only: hair gradients or a cape change the nearby luminance.
    inner, outer = report['behind_jaw_luma'], report['nearby_luma']
    report['luma_delta'] = None if inner is None or outer is None else round(inner - outer, 1)
    out.mkdir(parents=True, exist_ok=True)
    # The check image uses rigid shifts to expose seams; real parallax and sway still need the workbench.
    side = max(16, round(1.7 * max(w, h)))
    left, top = x + (w-side)//2, y + (h-side)//2
    box = (left, top, left+side, top+side)
    tile = 300
    preview = Image.new('RGB', (tile*4, tile+24), 'white')
    draw = ImageDraw.Draw(preview)
    for i, (label, shift) in enumerate([('Rear only', None), ('Left', -.13), ('Front', 0), ('Right', .13)]):
        bg = Image.new('RGBA', (side, side), '#438984')
        bg.alpha_composite(back.crop(box))
        if shift is not None:
            bg.alpha_composite(face.crop(box), (round(w*shift), -round(h*.05) if shift else 0))
        preview.paste(bg.convert('RGB').resize((tile,tile), Image.LANCZOS), (i*tile, 24))
        draw.text((i*tile+5, 4), label, fill='black')
    preview.save(out/'rear_hair.png')
    (out/'rear_hair.json').write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
    return back, report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Inspect two aligned full-canvas PNGs offline.')
    parser.add_argument('back', type=Path)
    parser.add_argument('face', type=Path)
    parser.add_argument('out', type=Path)
    args = parser.parse_args()
    with Image.open(args.back) as back, Image.open(args.face) as face:
        _, result = inspect_rear_hair(back, face, args.out)
    print(json.dumps(result))
    raise SystemExit(1 if result['status'] == 'repair' else 0)
