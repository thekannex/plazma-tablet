# docs/tasarim/simge-C.svg -> Android simge dosyaları (macOS: sips). Kullanım: python3 tools/make-icons.py
import pathlib, re, subprocess, tempfile
ROOT = pathlib.Path(__file__).resolve().parent.parent
RES = ROOT / 'android/app/src/main/res'
art = re.search(r'<svg[^>]*>(.*)</svg>', (ROOT / 'docs/tasarim/simge-C.svg').read_text(), re.S).group(1)
BG = '#042227'

def svg(size, scale, round_=False):
    off = 627 * (1 - scale)
    body = f'<rect width="1254" height="1254" fill="{BG}"/><g transform="translate({off} {off}) scale({scale})">{art}</g>'
    if round_:
        body = f'<defs><clipPath id="c"><circle cx="627" cy="627" r="627"/></clipPath></defs><g clip-path="url(#c)">{body}</g>'
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 1254 1254">{body}</svg>'

with tempfile.TemporaryDirectory() as tmp:
    for d, k in dict(mdpi=1, hdpi=1.5, xhdpi=2, xxhdpi=3, xxxhdpi=4).items():
        # ön yüz: 108dp tuval, görünen alan ortadaki ~72dp daire
        for name, dp, scale, rnd in (('ic_launcher', 48, .92, False), ('ic_launcher_round', 48, .86, True), ('ic_launcher_foreground', 108, .74, False)):
            src = pathlib.Path(tmp) / 'i.svg'
            src.write_text(svg(round(dp * k), scale, rnd))
            subprocess.run(['sips', '-s', 'format', 'png', str(src), '--out', str(RES / f'mipmap-{d}/{name}.png')], check=True, stdout=subprocess.DEVNULL)
