# el terminali simgesinin dili: koyu petrol zemin, mor pahlı plaka, vidalar, kalın siyah kontur, yeşil/sarı/kırmızı
K='#0b0f10'
def oct_(x,y,w,h,c): return f"M{x+c} {y}H{x+w-c}L{x+w} {y+c}V{y+h-c}L{x+w-c} {y+h}H{x+c}L{x} {y+h-c}V{y+c}Z"
def screw(x,y,r=34):
    return (f'<path d="{oct_(x-r,y-r,2*r,2*r,r*.55)}" fill="#dfe4e8" stroke="{K}" stroke-width="11" stroke-linejoin="round"/>'
            f'<path d="M{x-r*.4} {y-r*.4}L{x+r*.4} {y+r*.4}M{x+r*.4} {y-r*.4}L{x-r*.4} {y+r*.4}" stroke="{K}" stroke-width="12" stroke-linecap="round"/>')
def plate():
    s=(f'<rect width="1254" height="1254" fill="#042227"/>'
       f'<path d="{oct_(122,122,1010,1010,128)}" fill="#8a2fc4" stroke="{K}" stroke-width="20" stroke-linejoin="round"/>'
       f'<path d="{oct_(138,134,978,962,120)}" fill="#a548dd"/>'
       f'<path d="{oct_(172,168,910,894,98)}" fill="none" stroke="#c97bf2" stroke-width="10"/>')
    return s+''.join(screw(x,y) for x in (254,1000) for y in (254,1000))
def torch(cx,top,s=1.0):
    def g(d): return d
    return (f'<g transform="translate({cx} {top}) scale({s})" stroke="{K}" stroke-width="18" stroke-linejoin="round">'
      '<rect x="-72" y="0" width="144" height="92" rx="16" fill="#1d2b30"/>'
      f'<path d="{oct_(-150,76,300,230,44)}" fill="#8a2fc4"/>'
      f'<path d="{oct_(-126,94,252,186,34)}" fill="#b45cea" stroke="none"/>'
      '<rect x="-150" y="158" width="300" height="58" fill="#3fe21a"/>'
      '<path d="M-116 306H116L104 392H-104Z" fill="#dfe4e8"/>'
      '<path d="M-104 392H104L52 484H-52Z" fill="#aab4bb"/>'
      '<path d="M-36 484H36L22 516H-22Z" fill="#ffd21a"/></g>')
def spark(cx,cy,s=1.0):
    def star(pts,fill,sw): return f'<path d="M{"L".join(f"{cx+x*s:.0f} {cy+y*s:.0f}" for x,y in pts)}Z" fill="{fill}" stroke="{K}" stroke-width="{sw}" stroke-linejoin="round"/>'
    out=[(0,-70),(48,-40),(170,-105),(112,-22),(270,-26),(120,20),(196,70),(70,40),(0,78),(-70,40),(-196,70),(-120,20),(-270,-26),(-112,-22),(-170,-105),(-48,-40)]
    return star(out,'#ffb01f',16)+star([(x*.58,y*.6) for x,y in out],'#ffe61f',0)+star([(x*.26,y*.34) for x,y in out],'#ffffff',0)
def sheet(y,cut=True):
    s=(f'<path d="{oct_(228,y,798,112,28)}" fill="#33464e" stroke="{K}" stroke-width="18" stroke-linejoin="round"/>'
       f'<path d="M262 {y+26}H992" stroke="#7d949d" stroke-width="14" stroke-linecap="round"/>')
    if cut: s+=f'<path d="M262 {y+26}H627" stroke="#ff8a1f" stroke-width="20" stroke-linecap="round"/>'
    return s
def arrow(x,y,rot):
    return f'<path transform="translate({x} {y}) rotate({rot})" d="M0 -70L68 14H28V62H-28V14H-68Z" fill="#3fe21a" stroke="{K}" stroke-width="16" stroke-linejoin="round"/>'
def panel(): return f'<path d="{oct_(322,208,610,838,92)}" fill="#1d2b30" stroke="#3fe21a" stroke-width="26"/><path d="{oct_(300,186,654,882,104)}" fill="none" stroke="{K}" stroke-width="18"/>'
A=plate()+sheet(826)+torch(627,224,1.12)+spark(627,842,1.05)
B=plate()+panel()+torch(627,276,.98)+sheet(816).replace('228','360').replace('798','534') if False else None
# B: yeşil çerçeveli koyu ekran içinde torç
def sheetB(y): return (f'<path d="M368 {y}H886" stroke="#7d949d" stroke-width="34" stroke-linecap="round"/><path d="M368 {y}H627" stroke="#ff8a1f" stroke-width="34" stroke-linecap="round"/>')
B=plate()+panel()+sheetB(846)+torch(627,268,1.04)+spark(627,840,.92)
# C: torç + dört yön oku
C=plate()+sheet(786)+torch(627,318,.92)+spark(627,800,.86)+arrow(627,222,0)+arrow(627,988,180)+arrow(246,627,-90)+arrow(1008,627,90)
for n,b in dict(A=A,B=B,C=C).items():
    open(f'simge-{n}.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" width="1254" height="1254" viewBox="0 0 1254 1254">{b}</svg>')
def inner(b,x,l): return f'<g transform="translate({x} 40) scale(.33)">{b}</g><text x="{x+207}" y="530" font-family="Helvetica" font-size="56" font-weight="bold" fill="#fff" text-anchor="middle">{l}</text>'
open('hepsi.svg','w').write('<svg xmlns="http://www.w3.org/2000/svg" width="1362" height="560" viewBox="0 0 1362 560"><rect width="1362" height="560" fill="#111"/>'+inner(A,15,'A')+inner(B,474,'B')+inner(C,933,'C')+'</svg>')
