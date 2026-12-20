"""File and PDF operations used by the workflow engine. ZIP entries are never extracted onto disk."""
import io
import re
import zipfile
from pathlib import PurePosixPath
from PIL import Image, ImageOps
from . import register_heif

register_heif()
Image.init()
IMAGES=[f for f in ('JPEG','PNG','WEBP','GIF','BMP','TIFF','AVIF','HEIF') if f in Image.OPEN]

LIMIT=128*1024**2
COUNT=500

def check(items):
    if len(items)>COUNT or sum(len(data) for _,data in items)>LIMIT:
        raise ValueError('Limit: 500 files or 128 MiB expanded.')
    return items

def clean(name):
    name=re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_',name).strip(' .')
    if re.match(r'^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)',name,re.I):
        name='_'+name
    if len(name.encode())>220:
        raise ValueError('Shorten the file names or rename pattern.')
    return name or 'file'

def unique(items):
    seen=set()
    result=[]
    for name,data in items:
        name=clean(name)
        path=PurePosixPath(name)
        n=1
        while name.casefold() in seen:
            n+=1
            name=clean(f'{path.stem} ({n}){path.suffix}')
        seen.add(name.casefold())
        result.append((name,data))
    return result

def unpack(raw,remaining=LIMIT,count=COUNT):
    items=[]
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        for entry in z.infolist():
            if entry.is_dir():
                continue
            name=entry.filename.replace(chr(92),'/')
            if name.startswith('/') or '..' in name.split('/') or re.match('^[a-zA-Z]:',name):
                raise ValueError('Unsafe path in ZIP.')
            if entry.flag_bits&1:
                raise ValueError('Password-protected archives are unsupported.')
            if len(items)>=count or entry.file_size>remaining:
                raise ValueError('Archive exceeds the file or size limit.')
            data=z.read(entry)
            remaining-=len(data)
            items.append((clean(name.split('/')[-1]),data))
    return items

def pdf_step(items,kind,step):
    try:
        from pypdf import PdfReader, PdfWriter
    except ImportError:
        raise ValueError('Install pypdf from requirements.txt first.')
    output=[]
    merged=PdfWriter()
    total=0
    def save(writer,name):
        buf=io.BytesIO()
        writer.write(buf)
        output.append((name,buf.getvalue()))
        check(output)
    for name,data in items:
        path=PurePosixPath(name)
        if kind=='topdf':
            with Image.open(io.BytesIO(data),formats=IMAGES) as im:
                if im.width*im.height>24000000:
                    raise ValueError('Image exceeds 24 MP.')
                rgba=ImageOps.exif_transpose(im).convert('RGBA')
                rgb=Image.new('RGB',rgba.size,'white')
                rgb.paste(rgba,mask=rgba.getchannel('A'))
                buf=io.BytesIO()
                rgb.save(buf,'PDF',resolution=144,quality=95)
                output.append((path.stem+'.pdf',buf.getvalue()))
                check(output)
            continue
        if path.suffix.lower()!='.pdf':
            raise ValueError('Filter to PDF files before this step.')
        reader=PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            raise ValueError('Unlock encrypted PDFs before importing.')
        total+=len(reader.pages)
        if total>500 or not len(reader.pages):
            raise ValueError('Use 1 to 500 PDF pages.')
        writer=merged if kind=='merge' else PdfWriter()
        for i,page in enumerate(reader.pages,1):
            if kind=='split':
                writer=PdfWriter()
            added=writer.add_page(page)
            if kind=='shrink':
                added.compress_content_streams()
            if kind=='split':
                save(writer,f'{path.stem}-{i:03}.pdf')
        if kind=='shrink':
            save(writer,name)
    if kind=='merge':
        save(merged,'merged.pdf')
    return output

def page_list(spec,count):
    """'' for all pages, or '1, 3-5'. '5-1' runs backwards and repeats stay. Returns 0-based indexes in order."""
    if not spec.strip():
        return list(range(count))
    pages=[]
    for part in spec.split(','):
        first,_,last=part.strip().partition('-')
        if not first.strip().isdigit() or not (last or first).strip().isdigit():
            raise ValueError('Write pages as 1, 3-5 or 5-1.')
        a,b=int(first),int(last or first)
        for n in (a,b):
            if not 1<=n<=count:
                raise ValueError(f'This PDF has {count} page{"s"*(count!=1)}; page {n} does not exist.')
        pages.extend(range(a-1,b) if a<=b else range(a-1,b-2,-1))
    if len(pages)>500:
        raise ValueError('Use 1 to 500 PDF pages.')
    return pages

def pdf_pages(name,data,keep='',rotate=0):
    """Keep, reorder or repeat pages ('3,1,2', '5-1') and turn each kept page clockwise by rotate degrees."""
    from pypdf import PdfReader, PdfWriter
    reader=PdfReader(io.BytesIO(data))
    if reader.is_encrypted:
        raise ValueError('Unlock encrypted PDFs before importing.')
    if not 1<=len(reader.pages)<=500:
        raise ValueError('Use 1 to 500 PDF pages.')
    writer=PdfWriter()
    for index in page_list(keep,len(reader.pages)):
        page=writer.add_page(reader.pages[index])
        if rotate:
            page.rotate(rotate)
    buf=io.BytesIO()
    writer.write(buf)
    return PurePosixPath(name).stem+'.pdf',buf.getvalue()
