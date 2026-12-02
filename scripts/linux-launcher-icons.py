import sys
import gi
gi.require_version('Gtk','3.0')
from gi.repository import Gio, Gtk
theme=Gtk.IconTheme.get_default()
selected=[]
for entry in sorted(Gio.AppInfo.get_all(),key=lambda app: app.get_name()):
    if entry.get_name() not in ('Nolora','Vim','ImageMagick (color depth=q16)','XTerm','UXTerm'): continue
    icon=entry.get_icon()
    if not icon: continue
    loaded=theme.lookup_by_gicon(icon,48,Gtk.IconLookupFlags.FORCE_SIZE)
    if loaded and loaded.get_filename():
        selected.append((entry.get_name(),loaded.get_filename()))
assert any(app=='Nolora' for app,_ in selected) and len(selected)>=2,selected
for app,path in selected:
    print(app,path,file=sys.stderr)
    sys.stdout.buffer.write(app.encode()+b'\0icon\x1f'+path.encode()+b'\n')
