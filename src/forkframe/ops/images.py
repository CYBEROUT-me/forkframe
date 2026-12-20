"""Image recipes: validation and Pillow rendering shared by the API and video frames."""
import io
import math
import re
import zipfile
from PIL import Image, ImageColor, ImageDraw, ImageFilter, ImageFont, ImageOps
from . import register_heif

register_heif()

MARKS=('tl','tr','bl','br','center','tile')
OUTPUTS=('png','jpeg','webp','gif','avif')
Image.init()
INPUTS=[f for f in ('PNG','JPEG','WEBP','GIF','BMP','TIFF','AVIF','HEIF') if f in Image.OPEN]

def accepts(image,conditions):
    if not isinstance(conditions,list) or len(conditions)>22:
        raise ValueError
    for condition in conditions:
        if not isinstance(condition,dict) or type(condition.get('otherwise')) is not bool:
            raise ValueError
        width=condition.get('limit')
        if type(width)!=int or not 1<=width<=50000:
            raise ValueError
        match={'wide':image.width>image.height, 'portrait':image.height>image.width,
               'square':image.width==image.height,'width':image.width>=width}[condition['rule']]
        if match==condition['otherwise']:
            return False
    return True

def watermark(out,step):
    px=max(4,round(min(out.size)*step['size']/100))
    font=ImageFont.load_default(px)
    layer=Image.new('RGBA',out.size,(0,0,0,0))
    pen=ImageDraw.Draw(layer)
    left,top,right,bottom=pen.textbbox((0,0),step['text'],font=font)
    w,h,gap=right-left,bottom-top,px/2
    fill=ImageColor.getrgb(step['color'])+(round(255*step['opacity']/100),)
    def put(x,y):
        pen.text((x-left,y-top),step['text'],font=font,fill=fill)
    pos=step['pos']
    if pos=='tile':
        sx,sy=w+px*2,h+px*2
        y,row=gap,0
        while y<out.height:
            x=gap-(sx/2 if row%2 else 0)
            while x<out.width:
                put(x,y)
                x+=sx
            y+=sy
            row+=1
    else:
        put((out.width-w)/2 if pos=='center' else gap if pos[1]=='l' else out.width-gap-w,
            (out.height-h)/2 if pos=='center' else gap if pos[0]=='t' else out.height-gap-h)
    return Image.alpha_composite(out,layer)

STEPS=('size','crop','mono','turn','flip','bright','sat','contrast','invert','bg','blur','sharpen','watermark')


def crop_box(width, height, step):
    """Crop in pixels from percent (left, top, w, h): edges rounded half up, at least 1 x 1, inside the image.

    The editor computes the same box (frontend/src/render/canvas.ts cropBox)."""
    half_up = lambda v: math.floor(v + .5)
    left = min(half_up(step['left'] / 100 * width), width - 1)
    top = min(half_up(step['top'] / 100 * height), height - 1)
    right = min(width, max(left + 1, half_up((step['left'] + step['w']) / 100 * width)))
    bottom = min(height, max(top + 1, half_up((step['top'] + step['h']) / 100 * height)))
    return left, top, right, bottom


def check_crop(step):
    """Raise ValueError unless a crop step has finite percentages with its box inside the image."""
    values = [step.get(k) for k in ('left', 'top', 'w', 'h')]
    if not all(type(v) in (int, float) and math.isfinite(v) and 0 <= v <= 100 for v in values):
        raise ValueError
    left, top, w, h = values
    if w < 1 or h < 1 or left + w > 100 + 1e-9 or top + h > 100 + 1e-9:
        raise ValueError


def check_steps(steps):
    """Raise ValueError unless steps is a valid list of image steps."""
    if type(steps) is not list or len(steps)>22:
        raise ValueError
    for step in steps:
        if not isinstance(step,dict) or step.get('type') not in STEPS:
            raise ValueError
        if step['type']=='crop':
            check_crop(step)
        if step['type']=='blur' and (type(step.get('radius')) is not int or not 1<=step['radius']<=100):
            raise ValueError
        if step['type']=='watermark':
            text=step.get('text')
            if not isinstance(text,str) or not 1<=len(text)<=60 or not text.isprintable() or step.get('pos') not in MARKS:
                raise ValueError
            if not all(type(step.get(k)) is int and 0<=step[k]<=limit for k,limit in (('size',50),('opacity',100))) or not step['size']:
                raise ValueError
            if not re.fullmatch(r'#[a-fA-F0-9]{6}',str(step.get('color'))):
                raise ValueError
        if step['type'] in ('bright','contrast','sat','sharpen'):
            if type(step.get('amount')) is not int or not 0<=step['amount']<=200:
                raise ValueError
        if step['type']=='bg' and not re.fullmatch(r'#[a-fA-F0-9]{6}',str(step.get('color'))):
            raise ValueError
        if step['type']=='size':
            if step.get('fit') not in ('cover','contain') or not all(
                type(step.get(k)) is int and 1<=step[k]<=4096 for k in ('w','h')):
                raise ValueError


def open_image(data):
    """Decode an upload as upright RGBA. Refuses images above 24 MP."""
    with Image.open(io.BytesIO(data), formats=INPUTS) as src:
        if src.width * src.height > 24000000:
            raise ValueError('Image exceeds 24 MP.')
        return ImageOps.exif_transpose(src).convert('RGBA')


def apply(out, steps):
    for step in steps:
        kind = step['type']
        if kind=='turn':
            out = out.transpose(Image.Transpose.ROTATE_270)
        elif kind=='flip':
            out = ImageOps.mirror(out)
        elif kind=='bg':
            out = Image.alpha_composite(Image.new('RGBA',out.size,step['color']),out)
        elif kind in ('bright','contrast','invert'):
            factor = step.get('amount',100)/100 if kind!='invert' else -1
            pivot = 0 if kind=='bright' else 127.5
            lut = [round(pivot+(i-pivot)*factor) for i in range(256)]
            out = out.point(lut*3+list(range(256)))
        elif kind=='sat':
            f = step['amount']/100
            weights = [.213*(1-f),.715*(1-f),.072*(1-f)]
            matrix = tuple(v+(f if i==j else 0) for i in range(3)
                           for j,v in enumerate(weights+[0]))
            rgb = out.convert('RGB').convert('RGB',matrix)
            rgb.putalpha(out.getchannel('A'))
            out = rgb
        elif kind=='blur':
            out = out.convert('RGBa').filter(ImageFilter.GaussianBlur(step['radius'])).convert('RGBA')
        elif kind=='sharpen':
            rgb = out.convert('RGB').filter(ImageFilter.UnsharpMask(2,step['amount'],0))
            rgb.putalpha(out.getchannel('A'))
            out = rgb
        elif kind=='watermark':
            out = watermark(out,step)
        elif kind=='mono':
            gray = out.convert('RGB').convert('L',(0.2126,0.7152,0.0722,0))
            out = Image.merge('RGBA',(gray,gray,gray,out.getchannel('A')))
        elif kind=='crop':
            out = out.crop(crop_box(out.width, out.height, step))
        elif kind=='size':
            w,h = step['w'],step['h']
            if step['fit']=='cover':
                out = ImageOps.fit(out,(w,h),Image.Resampling.LANCZOS)
            else:
                scale = min(w/out.width,h/out.height)
                dims = tuple(max(1,int(v*scale+.5)) for v in out.size)
                out = out.resize(dims,Image.Resampling.LANCZOS)
    return out


def encode(out, fmt, q, target=None):
    """Save RGBA as fmt. JPEG gets a white background. Returns bytes unless target is given."""
    if fmt=='jpeg':
        bg = Image.new('RGB',out.size,'white')
        bg.paste(out,mask=out.getchannel('A'))
        out = bg
    buf = target or io.BytesIO()
    out.save(buf,format=fmt,quality=q)
    return None if target else buf.getvalue()


def render(data, recipe):
    if type(recipe) != list or not 1 <= len(recipe) <= 6:
        raise ValueError
    plans = []
    for r in recipe:
        if not isinstance(r, dict) or r.get('fmt') not in OUTPUTS:
            raise ValueError
        if type(r.get('q')) is not int or not 1 <= r['q'] <= 100:
            raise ValueError
        if 'steps' in r:
            steps = r['steps']
        else:
            if type(r['mono']) is not bool:
                raise ValueError
            steps = [dict(r, type='size')]
            if r['mono']:
                steps.append({'type':'mono'})
        check_steps(steps)
        plans.append(steps)
    image = open_image(data)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf,'w') as archive:
        for i,r in enumerate(recipe,1):
            if not accepts(image,r.get('conditions',[])):
                continue
            out = apply(image, plans[i-1])
            with archive.open(f'1/{i}-image.{r["fmt"]}','w') as target:
                encode(out, r['fmt'], r['q'], target)
            if buf.tell()>260000000:
                raise ValueError
    return buf.getvalue()
