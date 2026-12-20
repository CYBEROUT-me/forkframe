"""Office files to PDF with LibreOffice, and PDF/A with Ghostscript.

Both run as separate programs in a folder of their own. LibreOffice gets a fresh
profile for each job, with macros and links to outside files turned off.
"""
import io
import json
import os
import tempfile
from pathlib import Path, PurePosixPath

from . import tools

WRITER = {'docx', 'doc', 'odt', 'rtf', 'txt', 'md'}
CALC = {'xlsx', 'xls', 'ods', 'csv', 'tsv'}
IMPRESS = {'pptx', 'ppt', 'odp'}
INFILTER = {'csv': 'CSV:44,34,76,1', 'tsv': 'CSV:9,34,76,1', 'txt': 'Text (encoded):UTF8', 'md': 'Text (encoded):UTF8'}
SECURITY = '''<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
</oor:items>
'''


def to_pdf(name, data, folder, pdfa=False):
    """An office, text or table file as PDF, or PDF/A-2b: (name, bytes)."""
    exe = tools.need('soffice', 'Office to PDF')
    ext = PurePosixPath(name).suffix.lower().lstrip('.')
    app = 'writer' if ext in WRITER else 'calc' if ext in CALC else 'impress' if ext in IMPRESS else None
    if app is None:
        raise ValueError('Office to PDF takes Word, Excel, PowerPoint, OpenDocument, RTF, CSV and text files.')
    folder = Path(folder)
    profile = folder / 'libreoffice'
    if not profile.exists():
        (profile / 'user').mkdir(parents=True)
        (profile / 'user' / 'registrymodifications.xcu').write_text(SECURITY, encoding='utf-8')
    work = Path(tempfile.mkdtemp(dir=folder))
    # A plain name: LibreOffice names the PDF after its input.
    source = work / ('input.' + ('txt' if ext == 'md' else ext))
    source.write_bytes(data)
    options = {'SelectPdfVersion': {'type': 'long', 'value': '2' if pdfa else '0'}}
    args = [exe, '--headless', '--norestore', '--nologo', '--nodefault', '--nolockcheck', '--nofirststartwizard',
            '-env:UserInstallation=' + profile.as_uri()]
    if ext in INFILTER:
        args.append('--infilter=' + INFILTER[ext])
    args += ['--convert-to', f'pdf:{app}_pdf_Export:' + json.dumps(options), '--outdir', str(work / 'out'), str(source)]
    tools.run(args, 300, 'Office to PDF', cwd=work, env={**os.environ, 'HOME': str(work)})
    result = work / 'out' / 'input.pdf'
    if not result.exists():
        raise ValueError('LibreOffice could not convert ' + PurePosixPath(name).name[:60] + '.')
    return (PurePosixPath(name).stem or 'document') + '.pdf', result.read_bytes()


DEFINITION = '''%!
/ICCProfile ({icc}) def
[/_objdef {{icc_PDFA}} /type /stream /OBJ pdfmark
[{{icc_PDFA}} << /N 3 >> /PUT pdfmark
[{{icc_PDFA}} ICCProfile (r) file /PUT pdfmark
[/_objdef {{OutputIntent_PDFA}} /type /dict /OBJ pdfmark
[{{OutputIntent_PDFA}} << /Type /OutputIntent /S /GTS_PDFA1 /DestOutputProfile {{icc_PDFA}} /OutputConditionIdentifier (sRGB) >> /PUT pdfmark
[{{Catalog}} << /OutputIntents [ {{OutputIntent_PDFA}} ] >> /PUT pdfmark
'''


def pdfa(name, data, folder):
    """A PDF rewritten as PDF/A-2b for long-term archiving: (name, bytes)."""
    from PIL import ImageCms
    from pypdf import PdfReader
    exe = tools.need('gs', 'PDF/A')
    if PdfReader(io.BytesIO(data)).is_encrypted:
        raise ValueError('Unlock encrypted PDFs first.')
    work = Path(tempfile.mkdtemp(dir=folder))
    icc = work / 'srgb.icc'
    icc.write_bytes(ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes())
    definition = work / 'pdfa.ps'
    definition.write_text(DEFINITION.format(icc=icc.as_posix()), encoding='ascii')
    source, result = work / 'input.pdf', work / 'output.pdf'
    source.write_bytes(data)
    tools.run([exe, '-dPDFA=2', '-dBATCH', '-dNOPAUSE', '-dQUIET', '-dSAFER', '-dNOOUTERSAVE',
               '-sDEVICE=pdfwrite', '-sColorConversionStrategy=RGB', '-sProcessColorModel=DeviceRGB',
               '-dPDFACompatibilityPolicy=1', '--permit-file-read=' + icc.as_posix(),
               '-sOutputFile=' + result.as_posix(), definition.as_posix(), source.as_posix()],
              600, 'PDF/A', cwd=work)
    if not result.exists() or result.stat().st_size == 0:
        raise ValueError('Ghostscript could not convert ' + PurePosixPath(name).name[:60] + '.')
    return name, result.read_bytes()
