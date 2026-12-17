; PLAZMA-SIFIR-KOSE: fr (sag on)
; Plasma Kontrol - 7,5 mm delik hiz testi, 4 mm siyah sac, 60 A
; Kerf 1,5 mm -> torc yolu yaricapi 3,0 mm (delik capi 7,5 mm)
; Delik 1: X-15  F1500 (%60) | Delik 2: X-45  F1250 (%50) | Delik 3: X-75  F1000 (%40)
; Her delik: IHS -> delme merkezde (3,8 mm, 1,5 s) -> merkezden alcalarak giris -> tam tur (G3)
;            -> torc kapali 4 mm devam
G21 ; mm-mode
G54 ; Work Coordinates
G90 ; Absolute Positioning

; ---- Delik 1: F1500 (%60) ----
G0 Z10; move to z-safe height
G0 X-15.0000 Y15.0000
G91; Relative
G38.2 Z-50 F300; Touch off Probe
G90; Absolute
G10 L20 P1 Z-2.3; Set Z Zero - switch offset
G0 Z3.8; Move to Pierce Height
M3S1000; Tool On
G4 P1.5; Pierce Delay
G1 F1500 X-15.0000 Y12.0000 Z1.5000 S1000 ; merkezden duz giris, Z3.8 -> 1.5 alcalarak
G3 F1500 X-15.0000 Y18.0000 I0.0000 J3.0000 Z1.5000 S1000
G3 F1500 X-15.0000 Y12.0000 I0.0000 J-3.0000 Z1.5000 S1000
M3 S0 ; torc kapali, hareket devam
G3 X-12.0843 Y14.2940 I0.0000 J3.0000
M3 S0; Tool Off
G0 Z10; move to z-safe height

; ---- Delik 2: F1250 (%50) ----
G0 X-45.0000 Y15.0000
G91; Relative
G38.2 Z-50 F300; Touch off Probe
G90; Absolute
G10 L20 P1 Z-2.3; Set Z Zero - switch offset
G0 Z3.8; Move to Pierce Height
M3S1000; Tool On
G4 P1.5; Pierce Delay
G1 F1250 X-45.0000 Y12.0000 Z1.5000 S1000 ; merkezden duz giris, Z3.8 -> 1.5 alcalarak
G3 F1250 X-45.0000 Y18.0000 I0.0000 J3.0000 Z1.5000 S1000
G3 F1250 X-45.0000 Y12.0000 I0.0000 J-3.0000 Z1.5000 S1000
M3 S0 ; torc kapali, hareket devam
G3 X-42.0843 Y14.2940 I0.0000 J3.0000
M3 S0; Tool Off
G0 Z10; move to z-safe height

; ---- Delik 3: F1000 (%40) ----
G0 X-75.0000 Y15.0000
G91; Relative
G38.2 Z-50 F300; Touch off Probe
G90; Absolute
G10 L20 P1 Z-2.3; Set Z Zero - switch offset
G0 Z3.8; Move to Pierce Height
M3S1000; Tool On
G4 P1.5; Pierce Delay
G1 F1000 X-75.0000 Y12.0000 Z1.5000 S1000 ; merkezden duz giris, Z3.8 -> 1.5 alcalarak
G3 F1000 X-75.0000 Y18.0000 I0.0000 J3.0000 Z1.5000 S1000
G3 F1000 X-75.0000 Y12.0000 I0.0000 J-3.0000 Z1.5000 S1000
M3 S0 ; torc kapali, hareket devam
G3 X-72.0843 Y14.2940 I0.0000 J3.0000
M3 S0; Tool Off
G0 Z10; move to z-safe height
