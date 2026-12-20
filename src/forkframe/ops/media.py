"""Local single-file FFmpeg renderer. All FFmpeg arguments are built here."""
import json
import subprocess
import threading

MIME = {'mp4':'video/mp4','webm':'video/webm','gif':'image/gif','mp3':'audio/mpeg',
        'wav':'audio/wav','m4a':'audio/mp4','png':'image/png'}
slots = threading.BoundedSemaphore(2)
formats = 'mov,matroska,avi,mp3,wav,flac,ogg,aac,mpeg,mpegts'
flags = ['-v','error','-protocol_whitelist','file','-format_whitelist',formats]
limit = 256 * 1024**2

def run(args):
    result = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True,
                            timeout=600, creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    if result.returncode:
        raise ValueError('Cannot decode or encode this file. Check the format and time range.')
    return result.stdout

def render_media(src, recipe, folder):
    if not isinstance(recipe,dict) or recipe.get('fmt') not in tuple(MIME):
        raise ValueError('Choose a supported output format.')
    def number(key, default, low, high):
        v = recipe.get(key,default)
        if type(v) not in (int,float) or not low<=v<=high:
            raise ValueError('Invalid '+key)
        return v
    fmt = recipe['fmt']
    start = number('start',0,0,86400)
    end = number('end',0,0,86400)
    width = number('width',0,0,3840)
    quality = number('crf',23,16,38)
    gain = number('volume',100,0,200)
    if type(width)!=int or width%2 or type(quality)!=int or (end and end<=start):
        raise ValueError('Use even widths and an end time after the start.')
    if any(type(recipe.get(k,False))!=bool for k in ['mute','normalize']):
        raise ValueError('Invalid audio option.')
    raw = run(['ffprobe',*flags,'-show_entries','stream=codec_type,width,height:stream_disposition=attached_pic:format=duration','-of','json',str(src)])
    info=json.loads(raw)
    streams=info.get('streams',[])
    video=next((s for s in streams if s['codec_type']=='video' and not s.get('disposition',{}).get('attached_pic')),None)
    audio=any(s['codec_type']=='audio' for s in streams)
    duration=float(info.get('format',{}).get('duration',0))
    if duration and start>=duration:
        raise ValueError('Start time exceeds the file duration.')
    visual=fmt in ('mp4','webm','gif','png')
    if visual and not video:
        raise ValueError('No video track. Choose an audio output.')
    if not visual and not audio:
        raise ValueError('This file has no audio track.')
    if video and video['width']*video['height']>33554432:
        raise ValueError('Source resolution exceeds 32 MP.')
    dest=folder/('render.'+fmt)
    args=['ffmpeg','-nostdin',*flags,'-threads','4','-ss',str(start),'-i',str(src),'-map_metadata','-1','-map_chapters','-1','-threads','4']
    if end:
        args+=['-t',str(end-start)]
    if visual:
        args+=['-map','0:V:0']
        size=width or 'min(480\\,iw)'
        scale=f'scale={size}:4096:force_original_aspect_ratio=decrease:force_divisible_by=2'
        if fmt=='gif':
            # GIF: 12 fps, 480 px wide at most unless a width is set, one palette made for the clip.
            args+=['-vf',f'fps=12,{scale}:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse']
        elif width:
            args+=['-vf',scale]
        elif fmt!='png':
            args+=['-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2']
        if fmt=='png':
            args+=['-frames:v','1','-c:v','png']
        elif fmt!='gif':
            args+=['-pix_fmt','yuv420p','-crf',str(quality)]
            if fmt=='mp4':
                args+=['-c:v','libx264','-preset','veryfast','-movflags','+faststart']
            else:
                args+=['-c:v','libvpx-vp9','-b:v','0','-cpu-used','5','-row-mt','1']
    if audio and fmt not in ('png','gif') and not (visual and recipe.get('mute')):
        filters=[]
        if recipe.get('normalize'):
            filters.append('loudnorm=I=-16:TP=-1.5:LRA=11')
        filters.append(f'volume={gain/100}')
        codec={'webm':'libopus','mp3':'libmp3lame','wav':'pcm_s16le'}.get(fmt,'aac')
        args+=['-map','0:a:0','-af',','.join(filters),'-c:a',codec,'-ar','48000','-ac','2']
        if fmt!='wav':
            args+=['-b:a','192k']
    run([*args,'-fs',str(limit+1),str(dest)])
    if not dest.exists() or not dest.stat().st_size:
        raise ValueError('No output at this time. Choose an earlier start.')
    if dest.stat().st_size>=limit:
        raise ValueError('Output exceeds 256 MiB. Trim the clip or reduce resolution.')
    return dest,MIME[fmt]

def probe_tracks(src):
    """Report which track kinds the file has. Cover art does not count as video."""
    raw=run(['ffprobe',*flags,'-show_entries','stream=codec_type:stream_disposition=attached_pic','-of','json',str(src)])
    streams=json.loads(raw).get('streams',[])
    tracks={k:any(s['codec_type']==k and not s.get('disposition',{}).get('attached_pic') for s in streams) for k in ['video','audio']}
    if not any(tracks.values()):
        raise ValueError('No media tracks found.')
    return tracks
