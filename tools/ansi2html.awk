# Convierte la salida de `tmux capture-pane -e -p` (texto con secuencias SGR) en un <pre> HTML.
# Soporta: 0, 1, 2, 22, 7, 27, 30-37, 39, 40-47, 49, 90-97, 100-107, 38/48;5;n y 38/48;2;r;g;b.
# Uso: awk -v bg=#120e1a -v fg=#e6e1f0 -f tools/ansi2html.awk captura.txt > pantalla.html

function hex(r, g, b) { return sprintf("#%02x%02x%02x", r, g, b) }

function color256(n,    r, g, b, levels) {
  if (n < 16) return pal[n]
  if (n >= 232) { r = 8 + 10 * (n - 232); return hex(r, r, r) }
  n -= 16
  split("0 95 135 175 215 255", levels, " ")
  r = levels[int(n / 36) + 1]; g = levels[int(n / 6) % 6 + 1]; b = levels[n % 6 + 1]
  return hex(r, g, b)
}

function esc(s) {
  gsub(/&/, "\\&amp;", s); gsub(/</, "\\&lt;", s); gsub(/>/, "\\&gt;", s)
  return s
}

function span(text,    f, b, t, style) {
  if (text == "") return ""
  f = cfg; b = cbg
  if (rev) { t = f; f = (b == "" ? bg : b); b = (t == "" ? fg : t) }
  style = ""
  if (f != "") style = style "color:" f ";"
  if (b != "") style = style "background:" b ";"
  if (bold) style = style "font-weight:bold;"
  if (dim) style = style "opacity:.6;"
  if (style == "") return esc(text)
  return "<span style=\"" style "\">" esc(text) "</span>"
}

function sgr(params,    p, n, i, code) {
  if (params == "") params = "0"
  n = split(params, p, ";")
  for (i = 1; i <= n; i++) {
    code = p[i] + 0
    if (code == 0) { cfg = ""; cbg = ""; bold = 0; dim = 0; rev = 0 }
    else if (code == 1) bold = 1
    else if (code == 2) dim = 1
    else if (code == 22) { bold = 0; dim = 0 }
    else if (code == 7) rev = 1
    else if (code == 27) rev = 0
    else if (code >= 30 && code <= 37) cfg = pal[code - 30]
    else if (code >= 90 && code <= 97) cfg = pal[code - 90 + 8]
    else if (code == 39) cfg = ""
    else if (code >= 40 && code <= 47) cbg = pal[code - 40]
    else if (code >= 100 && code <= 107) cbg = pal[code - 100 + 8]
    else if (code == 49) cbg = ""
    else if ((code == 38 || code == 48) && p[i + 1] == 5) {
      if (code == 38) cfg = color256(p[i + 2] + 0); else cbg = color256(p[i + 2] + 0)
      i += 2
    } else if ((code == 38 || code == 48) && p[i + 1] == 2) {
      if (code == 38) cfg = hex(p[i + 2], p[i + 3], p[i + 4]); else cbg = hex(p[i + 2], p[i + 3], p[i + 4])
      i += 4
    }
  }
}

BEGIN {
  split("#000000 #cd3131 #0dbc79 #e5e510 #2472c8 #bc3fbc #11a8cd #e5e5e5 #666666 #f14c4c #23d18b #f5f543 #3b8eea #d670d6 #29b8db #ffffff", tmp, " ")
  for (i = 0; i < 16; i++) pal[i] = tmp[i + 1]
  if (bg == "") bg = "#120e1a"
  if (fg == "") fg = "#e6e1f0"
  printf "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><style>"
  printf "html,body{margin:0;background:%s}pre{margin:0;padding:16px;color:%s;background:%s;", bg, fg, bg
  printf "font:15px/1.2 'DejaVu Sans Mono','JetBrains Mono',monospace;}</style></head><body><pre>"
  cfg = ""; cbg = ""; bold = 0; dim = 0; rev = 0
}

{
  line = $0; out = ""
  while ((pos = index(line, "\033[")) > 0) {
    out = out span(substr(line, 1, pos - 1))
    line = substr(line, pos + 2)
    match(line, /^[0-9;]*/)
    params = substr(line, 1, RLENGTH)
    cmd = substr(line, RLENGTH + 1, 1)
    line = substr(line, RLENGTH + 2)
    if (cmd == "m") sgr(params)
  }
  out = out span(line)
  print out
}

END { print "</pre></body></html>" }
