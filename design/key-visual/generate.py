"""Arma el HTML del key visual de EN MANO leyendo los colores del código.

Uso: python3 generate.py <dir-fuentes-y-capturas> <salida.html>
El directorio tiene bricolage.woff2, jetbrains.woff2 y las capturas m-*.png
(con datos ficticios). Después: chrome --headless --print-to-pdf.
"""
import base64, pathlib, re, sys

root = pathlib.Path(__file__).resolve().parents[2]
assets, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
css = (root / "app/globals.css").read_text()
light = dict(re.findall(r"--([\w-]+): (#\w{6})", css.split(":root {", 1)[1].split("\n}", 1)[0]))
dark = dict(re.findall(r"--([\w-]+): (#\w{6})", css.split(':root[data-theme="dark"] {', 1)[1].split("\n}", 1)[0]))
light["background"] = light["paper"]
cats = re.findall(r'"(#\w{6})", // (\S+)', (root / "lib/category-style.ts").read_text())
b64 = lambda name: base64.b64encode((assets / name).read_bytes()).decode()

COIN = '''<svg viewBox="0 0 64 64" class="{c}"><circle cx="35" cy="35" r="26" fill="{s}"/><circle cx="31" cy="31" r="26" fill="{l}" stroke="#141414" stroke-width="4"/><path d="M31 14v34" stroke="#141414" stroke-width="4.5" stroke-linecap="round"/><path d="M40.5 22.5c-1.6-3-5.1-4.5-9.5-4.5-5.6 0-9.5 2.8-9.5 6.8 0 10 20 4.7 20 14.3 0 4.2-4.4 7.2-10.4 7.2-4.8 0-8.9-1.9-10.4-5.3" stroke="#141414" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>'''
coin = lambda c="", s=light["shadow-ink"], l=light["lime"]: COIN.format(c=c, s=s, l=l)
phone = lambda n: f'<img class="phone" src="data:image/png;base64,{b64(n)}" alt="">'

def swatches(t):
    rows = [("background", "Fondo"), ("card", "Tarjeta"), ("muted", "Superficie"), ("foreground", "Texto"),
            ("muted-foreground", "Texto secundario"), ("line", "Contorno"), ("border", "Separador"), ("shadow-ink", "Sombra")]
    return "".join(f'<div class="sw"><i style="background:{t[k]}"></i><b>{n}</b><code>{t[k].upper()}</code></div>' for k, n in rows)

pages = []
def page(title, body, cls=""):
    n = len(pages) + 1
    foot = f'<footer><span>{coin("mini")} EN MANO</span><span>Key visual · {n}</span></footer>' if title else ""
    pages.append(f'<section class="page {cls}">{f"<h2>{title}</h2>" if title else ""}{body}{foot}</section>')

page("", f'''<div class="cover"><div>{coin("big")}<h1>EN MANO</h1><p class="lema">Tu plata, en claro.</p><p class="sub">Key visual · diciembre de 2026</p></div>{phone("m-hoy.png")}</div>''', "lime")

page("La marca", f'''<div class="two"><div class="hero c">{coin("xl")}<div class="wm">EN MANO</div></div>
<div><p class="lead">Una moneda dibujada en tinta, con la sombra corrida de una impresión. Simple, física, cercana.</p>
<ul><li><b>Moneda y nombre van juntos</b> en el encabezado, el acceso y la portada.</li><li><b>La moneda sola</b> es el ícono de la app.</li><li><b>Aire:</b> media moneda libre alrededor.</li><li><b>Tamaño mínimo:</b> 20 px de moneda.</li></ul>
<div class="row"><div class="tile" style="background:{light["paper"]}">{coin("md")}</div><div class="tile" style="background:{dark["background"]}">{coin("md", dark["shadow-ink"], dark["lime"])}</div><div class="tile" style="background:{light["lime"]}">{coin("md")}</div></div></div></div>''')

page("Color", f'''<div class="two"><div class="pal"><h3>Perla · modo claro</h3><div class="sws">{swatches(light)}</div></div>
<div class="pal dk" style="background:{dark["background"]};color:{dark["foreground"]}"><h3>Tinta suave · modo oscuro</h3><div class="sws">{swatches(dark)}</div></div></div>''')

roles = [("lime", "Lima", "Acción", "El botón que hace avanzar. Uno por bloque; nunca para decorar ni para marcar lo elegido.", "#141414"),
         ("foreground", "Tinta", "Elegido", "Pestaña, filtro u opción activa. También barras y progreso.", "#fcfdfb"),
         ("coral", "Coral", "Urgencia", "Vencido o por vencer, y gasto por encima del promedio.", "#141414"),
         ("success", "Verde", "Entra plata", "Ingresos y resultados positivos, siempre con signo.", "#ffffff")]
page("Un color, un significado", '<div class="roles">' + "".join(
    f'<div class="role" style="background:{light[k]};color:{fg}"><small>{n} · {light[k].upper()}</small><h3>{m}</h3><p>{d}</p></div>' for k, n, m, d, fg in roles) + "</div>")

page("Categorías", '<p class="lead">Dieciséis tonos claros con ícono en tinta. No incluyen el lima ni el coral, que ya tienen otro trabajo.</p><div class="cats">' + "".join(
    f'<div><i style="background:{c}"></i><b>{n.capitalize()}</b><code>{c.upper()}</code></div>' for c, n in cats) + '</div><p class="note">En los gráficos: las cinco que más pesan y «Otras» en gris.</p>')

page("Tipografía", '''<div class="two"><div><p class="spec">Bricolage Grotesque</p><p class="aa">Aa</p><p>Para todo lo que se lee. Títulos en ExtraBold con espaciado cerrado; texto en Regular y SemiBold.</p></div>
<div><p class="spec">JetBrains Mono</p><p class="aa mono">$123</p><p>Sólo para números que se comparan en columna: importes, porcentajes, cantidades.</p></div></div>
<table><tr><td class="t1">$2.166.500</td><td>Cifra principal</td><td><code>40 px · ExtraBold</code></td></tr><tr><td class="t2">Buen día, Ana</td><td>Título de pantalla</td><td><code>24 px · ExtraBold</code></td></tr><tr><td class="t3">En qué se va</td><td>Título de bloque</td><td><code>16 px · ExtraBold</code></td></tr><tr><td class="t4">Supermercado</td><td>Texto de lista</td><td><code>14 px · SemiBold</code></td></tr><tr><td class="t5">Comida · Banco Sur</td><td>Detalle, el mínimo</td><td><code>12 px · Regular</code></td></tr></table>''')

page("Borde y sombra", '''<div class="three"><div><div class="demo hero"><b>Principal</b><span class="t1">$2.166.500</span></div><h3>Tinta + sombra</h3><p>La tarjeta principal de cada pantalla y lo que flota: menú inferior y diálogos.</p></div>
<div><div class="demo flat"><b>Secundaria</b><span>Alquiler</span><span>Supermercado</span></div><h3>Gris, plana</h3><p>Listas y datos de apoyo. Sin sombra: no compiten con la principal.</p></div>
<div><div class="demo btns"><span class="btn p">Guardar</span><span class="btn o">Cancelar</span><span class="btn s">Elegido</span></div><h3>Botones</h3><p>Acción en lima con sombra. Alternativa en contorno. Elegido en tinta. Todos se tocan en 44 px.</p></div></div>
<p class="note">La sombra es dura, sin desenfoque y siempre hacia abajo a la derecha. En oscuro es más clara que el fondo, para que se vea.</p>''')

page("En la app", f'<div class="phones">{phone("m-plata.png")}{phone("m-anotar.png")}{phone("m-analytics.png")}{phone("m-hoy-dark.png")}</div><p class="note c">iPhone 13 Pro, 390 × 844. Datos ficticios.</p>')

page("Sí y no", '''<div class="two yn"><div class="hero"><h3>Sí</h3><ul><li>Una acción en lima por bloque.</li><li>Hablar de vos, en frases cortas: «Tenés», «En qué se va».</li><li>El mismo nombre y el mismo número en todas las pantallas.</li><li>Signo o flecha junto al color, nunca color solo.</li><li>Texto en tinta sobre los tonos claros.</li></ul></div>
<div class="flat"><h3>No</h3><ul><li>Lima como color de texto sobre blanco: no se lee.</li><li>Coral para gastos comunes: gastar no es una alarma.</li><li>Sombras difusas, degradados o transparencias.</li><li>Sombra negra con borde gris.</li><li>Letra de menos de 12 px.</li></ul></div></div>''')

L = light
out.write_text(f'''<!doctype html><html lang="es"><meta charset="utf-8"><title>EN MANO · Key visual</title><style>
@font-face{{font-family:B;src:url(data:font/woff2;base64,{b64("bricolage.woff2")});font-weight:200 800}}
@font-face{{font-family:J;src:url(data:font/woff2;base64,{b64("jetbrains.woff2")});font-weight:100 800}}
@page{{size:297mm 210mm;margin:0}}*{{box-sizing:border-box;margin:0;-webkit-print-color-adjust:exact}}
body{{font:400 15px/1.45 B;color:{L["foreground"]}}}code,.mono{{font-family:J}}code{{font-size:12px}}
.page{{width:297mm;height:210mm;padding:15mm 18mm;background:{L["paper"]};position:relative;break-after:page;overflow:hidden}}.page:last-child{{break-after:auto}}
.lime{{background:{L["lime"]};color:#141414}}h1{{font:800 104px/1 B;letter-spacing:-.05em;margin-top:22px}}h2{{font:800 42px/1 B;letter-spacing:-.035em;margin-bottom:9mm}}h3{{font:800 20px/1.2 B;letter-spacing:-.02em}}
.cover{{display:flex;justify-content:space-between;align-items:center;height:100%}}.lema{{font:600 30px B;margin-top:10px}}.sub{{margin-top:34mm;font-weight:600}}
.big{{width:120px}}.xl{{width:170px}}.md{{width:64px}}.mini{{width:16px;vertical-align:-3px}}
.phone{{height:164mm;border-radius:26px;border:3px solid #141414;box-shadow:7px 7px 0 #141414;display:block}}
footer{{position:absolute;left:18mm;right:18mm;bottom:8mm;display:flex;justify-content:space-between;font-size:12px;font-weight:600}}
.two{{display:grid;grid-template-columns:1fr 1fr;gap:12mm}}.hero{{background:{L["card"]};border:2.5px solid #141414;border-radius:24px;box-shadow:6px 6px 0 #141414;padding:9mm}}.flat{{background:{L["card"]};border:2.5px solid {L["border"]};border-radius:24px;padding:9mm}}
.hero.c{{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;height:120mm}}.wm{{font:800 62px/1 B;letter-spacing:-.05em}}
.lead{{font-size:20px;line-height:1.35;font-weight:600;margin-bottom:7mm;max-width:210mm}}ul{{padding-left:18px}}li{{margin-bottom:9px}}.row{{display:flex;gap:10px;margin-top:9mm}}.tile{{flex:1;height:34mm;border-radius:18px;border:2px solid {L["border"]};display:grid;place-items:center}}
.pal{{border-radius:24px;border:2.5px solid {L["border"]};background:{L["card"]};padding:8mm}}.pal.dk{{border-color:{dark["border"]}}}.sws{{display:grid;grid-template-columns:repeat(2,1fr);gap:6mm 6mm;margin-top:6mm}}.sw i{{display:block;height:15mm;border-radius:12px;border:2px solid {L["input"]};margin-bottom:5px}}.sw b{{display:block;font-size:14px}}
.roles{{display:grid;grid-template-columns:1fr 1fr;gap:7mm}}.role{{border:2.5px solid #141414;border-radius:24px;padding:9mm;height:63mm;display:flex;flex-direction:column}}.role small{{font:600 13px J}}.role h3{{font-size:38px;margin-top:auto}}.role p{{font-size:16px}}
.cats{{display:grid;grid-template-columns:repeat(8,1fr);gap:7mm 5mm}}.cats i{{display:block;height:27mm;border-radius:16px;border:2px solid {L["border"]};margin-bottom:6px}}.cats b{{display:block;font-size:14px}}.note{{margin-top:8mm;font-weight:600}}.note.c{{text-align:center;margin-top:7mm}}
.spec{{font-weight:600}}.aa{{font:800 88px/1.05 B;letter-spacing:-.04em}}.aa.mono{{font:700 80px/1.15 J}}table{{width:100%;border-collapse:collapse;margin-top:7mm}}td{{border-top:2px solid {L["border"]};padding:7px 0;vertical-align:middle}}td:last-child{{text-align:right}}
.t1{{font:800 40px/1.1 B;letter-spacing:-.05em}}.t2{{font:800 24px B;letter-spacing:-.025em}}.t3{{font:800 16px B}}.t4{{font:600 14px B}}.t5{{font:400 12px B;color:{L["muted-foreground"]}}}
.three{{display:grid;grid-template-columns:repeat(3,1fr);gap:9mm}}.demo{{height:58mm;display:flex;flex-direction:column;justify-content:center;gap:10px;margin-bottom:8mm}}.btns{{align-items:flex-start;gap:14px}}.btn{{font-weight:600;font-size:17px;border-radius:14px;padding:11px 26px;border:2.5px solid}}.btn.p{{background:{L["lime"]};border-color:#141414;box-shadow:3px 3px 0 #141414}}.btn.o{{background:{L["card"]};border-color:{L["input"]}}}.btn.s{{background:{L["foreground"]};color:{L["card"]};border-color:{L["foreground"]}}}
.phones{{display:flex;justify-content:space-between}}.phones .phone{{height:130mm;border-radius:20px;box-shadow:5px 5px 0 #141414}}.yn{{font-size:18px}}.yn>div{{min-height:118mm}}.yn h3{{font-size:34px;margin-bottom:7mm}}.yn li{{margin-bottom:14px}}
</style>{"".join(pages)}</html>''')
