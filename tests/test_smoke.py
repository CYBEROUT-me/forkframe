import io, json, zipfile
from PIL import Image
from support import live_server
from http.client import HTTPConnection
import re


def test_smoke():
    with live_server() as srv:
        client=HTTPConnection('127.0.0.1',srv.server_port,timeout=5)
        # Every page and the scripts and styles it links to.
        client.request('GET','/media')
        res=client.getresponse()
        res.read()
        assert res.status==301 and res.getheader('Location')=='/start'
        for path in ['/','/start']:
            client.request('GET',path)
            html=client.getresponse().read().decode()
            assert '<div id="root"></div>' in html
            for asset in re.findall(r'(?:src|href)="(/assets/[^"]+)"',html):
                client.request('GET',asset)
                res=client.getresponse()
                assert res.status==200 and 'immutable' in res.getheader('Cache-Control'),asset
                res.read()
        # The first saved format: a list of outputs (Web essentials).
        recipe=[dict(w=1600,h=1200,fmt='webp',fit='contain',mono=False,q=85),dict(w=400,h=400,fmt='jpeg',fit='cover',mono=False,q=85)]
        data=io.BytesIO()
        Image.new('RGBA',(80,40),(255,0,0,128)).save(data,'PNG')
        def send(rows):
            client.request('POST','/api/v1/run',data.getvalue(),{'X-Recipe':json.dumps(rows)})
            res=client.getresponse()
            return res.status,res.read()
        assert send(recipe)[0]==200
        assert send([])[0]==400
        rows=[dict(w=50,h=50,q=90,mono=True,fit=fit,fmt=fmt) for fit in ('cover','contain') for fmt in ('jpeg','png','webp')]
        with zipfile.ZipFile(io.BytesIO(send(rows)[1])) as archive:
            assert len(archive.namelist())==6
            for path,r in zip(archive.namelist(),rows):
                im=Image.open(io.BytesIO(archive.read(path)))
                assert im.size==(50,50 if r['fit']=='cover' else 25)
                pixel=im.getpixel((1,1))
                assert max(pixel[:3])-min(pixel[:3])<3
                assert pixel[0]>140 if r['fmt']=='jpeg' else pixel[3]==128

        print('PASS')
