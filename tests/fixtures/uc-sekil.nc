( UC SEKIL KESIM - KARE DAIRE UCGEN )
( Her sekil ICERIDEN pierce: merkez/centroid'de delinir, kontura lead-in cekilir. )
( Her sekilden ONCE yuzer prob touch-off. Standoff 1.5mm, pierce 3.8mm, offset 1.3mm. )
( Feed F4000. Klamp takili kalir - yuzer prob mekanik. )
( BASLAMADAN ONCE: torcu ilk sekil yakininda, sac'tan ~5-10mm yukarida konumla. )
( Yerlesim: Kare X0-30, Daire merkez X65, Ucgen X100-130. )

G21          ( mm )
G90          ( absolute )
G94          ( feed mm/dak )

( ============ 1. KARE 30x30 ============ )
( Pierce merkez 15,15 -> lead-in 15,0 -> kontur )
G0 X15 Y15        ( pierce noktasi - merkez )
G91               ( relative prob icin )
G38.2 Z-15 F250   ( 15mm asagi prob, switch tetikleyince durur )
G90               ( absolute geri )
G10 L20 Z-1.3     ( float offset -> Z0 = sac ust yuzeyi )
G0 Z3.8           ( pierce yuksekligi )
M3 S1000          ( torc ac )
G4 P0.5           ( pierce dwell )
G1 Z1.5 F500      ( kesim yuksekligi - THC devralir )
G1 X15 Y0 F4000   ( lead-in: merkezden alt kenar ortasina )
G1 X30 Y0         ( kontur )
G1 X30 Y30
G1 X0 Y30
G1 X0 Y0
G1 X15 Y0         ( kontur kapan )
M3 S0             ( torc kapat )
G0 Z10            ( guvenli yukseklige cik )

( ============ 2. DAIRE cap30 ============ )
( Merkez 65,15 r15 -> lead-in 65,0 -> tam cember )
G0 X65 Y15        ( pierce noktasi - merkez )
G91
G38.2 Z-15 F250
G90
G10 L20 Z-1.3
G0 Z3.8
M3 S1000
G4 P0.5
G1 Z1.5 F500
G1 X65 Y0 F4000   ( lead-in: merkezden cemberin altina )
G3 X65 Y0 I0 J15  ( tam cember CCW, merkez 0,+15 )
M3 S0
G0 Z10

( ============ 3. UCGEN 30 ============ )
( Vertex 100,0 - 130,0 - 115,26 ; centroid ~115,8.7 -> lead-in 115,0 )
G0 X115 Y8.7      ( pierce noktasi - centroid )
G91
G38.2 Z-15 F250
G90
G10 L20 Z-1.3
G0 Z3.8
M3 S1000
G4 P0.5
G1 Z1.5 F500
G1 X115 Y0 F4000  ( lead-in: centroid'den alt kenar ortasina )
G1 X130 Y0        ( kontur )
G1 X115 Y26
G1 X100 Y0
G1 X115 Y0        ( kontur kapan )
M3 S0
G0 Z10

( ============ BITIS ============ )
G0 X0 Y0          ( baslangica don )
M30               ( program sonu )
