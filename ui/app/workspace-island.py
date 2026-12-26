"""Event-driven X11 status island. No WebContents, timers or account data."""
import json
import os
import sys
from urllib.parse import urlsplit, unquote

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
from gi.repository import Gtk, Gdk, GLib

def emit(value):
    print(json.dumps(value, ensure_ascii=True), flush=True)

class Island:
    def __init__(self):
        self.buffer = b''
        self.value = {}
        self.over = False
        self.grab = None
        self.moving = False
        self.offering = False
        win = self.win = Gtk.Window(type=Gtk.WindowType.POPUP)
        win.set_title('NotchShare')
        win.set_decorated(False)
        win.set_keep_above(True)
        win.set_skip_taskbar_hint(True)
        win.set_accept_focus(False)
        win.set_resizable(False)
        visual = win.get_screen().get_rgba_visual()
        if visual:
            win.set_visual(visual)
        css = Gtk.CssProvider()
        css.load_from_data(b'window{background-color:transparent;} #island{background:#10151c;border:1px solid #232a34;border-radius:18px;color:white;} label{font-family:"Noto Sans CJK SC",sans-serif;font-size:12px;color:#f6f9ff;} #sub{color:#c0cfe5;}')
        Gtk.StyleContext.add_provider_for_screen(win.get_screen(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        body = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        body.set_name('island')
        win.add(body)
        self.line = Gtk.Label()
        self.line.set_size_request(210,34)
        self.sub = Gtk.Label()
        self.sub.set_name('sub')
        self.sub.set_size_request(210,29)
        self.sub.set_no_show_all(True)
        body.pack_start(self.line,False,False,0)
        body.pack_start(self.sub,False,False,0)
        win.add_events(Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.ENTER_NOTIFY_MASK | Gdk.EventMask.LEAVE_NOTIFY_MASK |
                       Gdk.EventMask.BUTTON_RELEASE_MASK | Gdk.EventMask.BUTTON1_MOTION_MASK)
        win.connect('enter-notify-event', lambda *_: self.hover(True))
        win.connect('leave-notify-event', lambda *_: self.hover(False))
        win.connect('button-press-event', self.press)
        win.connect('motion-notify-event', self.motion)
        win.connect('button-release-event', self.release)
        win.connect('grab-broken-event', self.cancel)
        # XFixes owner-change notifications are idle until a drag actually
        # starts. Watch the Xdnd selection only, never its data or clipboard.
        self.atom = Gdk.Atom.intern('XdndSelection', False)
        self.drag = Gtk.Clipboard.get(self.atom)
        self.drag.connect('owner-change', self.owner)
        Gdk.Display.get_default().request_selection_notification(self.atom)
        win.drag_dest_set(Gtk.DestDefaults.ALL,[],Gdk.DragAction.COPY)
        win.drag_dest_add_uri_targets()
        win.connect('drag-data-received',self.drop)
        GLib.io_add_watch(sys.stdin.fileno(), GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, self.data)

    def owner(self, _selection, event):
        if not self.value.get('autoHide') or self.grab:
            return
        value = event.owner is not None
        if value != self.offering:
            self.offering = value
            emit({'offer':value})

    def press(self, _win, event):
        if event.button != 1 or self.grab:
            return False
        x, y = self.win.get_position()
        self.grab = (event.x_root,event.y_root,x,y)
        self.moving = False
        emit({'moving':True})
        return True

    def motion(self, _win, event):
        if not self.grab:
            return False
        u,v,x,y = self.grab
        dx,dy = round(event.x_root-u),round(event.y_root-v)
        if dx*dx+dy*dy>16:
            self.moving=True
        if self.moving:
            self.win.move(x+dx,y+dy)
        return True

    def release(self, _win, event):
        if event.button != 1 or not self.grab:
            return False
        self.motion(_win,event)
        u,v,x,y = self.grab
        self.grab=None
        if self.moving:
            emit({'moved':{'x':round(x+event.x_root-u),'y':round(y+event.y_root-v)}})
        else:
            emit({'moving':False})
            emit({'open':True})
        self.moving=False
        return True

    def cancel(self, *_):
        if self.grab:
            self.grab=None
            self.moving=False
            emit({'moving':False})
            self.layout()
        return False

    def drop(self, _win, context, _x, _y, data, _info, stamp):
        uris = data.get_uris() or []
        files = []
        if 0<len(uris)<=64:
            for uri in uris:
                u=urlsplit(uri)
                if u.scheme!='file' or u.netloc not in ('','localhost') or not u.path.startswith('/'):
                    Gtk.drag_finish(context, False, False, stamp)
                    return
                files.append(unquote(u.path))
        if files:
            emit({'files':files})
        Gtk.drag_finish(context, bool(files), False, stamp)

    def hover(self, active):
        if self.over!=active:
            self.over=active
            self.layout()
        return False

    def layout(self):
        if not self.value or self.grab:
            return
        v=self.value
        if v['hidden']:
            self.over=False
            self.win.hide()
            return
        expanded=self.over and v['hover']
        self.sub.set_visible(expanded)
        size=65 if expanded else 36
        self.win.resize(212,size)
        a=v['area']
        p=v['position']
        y=max(a['y'],min(a['y']+a['height']-size,p['y']))
        if not self.win.get_visible():
            # A mapped-once Gtk popup can discard move() while hidden on X11.
            # Reapply the saved location immediately after remapping.
            self.win.move(p['x'],y)
            self.win.show_all()
        self.win.move(p['x'],y)

    def data(self, fd, _flags):
        chunk=os.read(fd,65536)
        if not chunk:
            Gtk.main_quit()
            return False
        self.buffer+=chunk
        if len(self.buffer)>262144:
            Gtk.main_quit()
            return False
        while b'\n' in self.buffer:
            line,self.buffer=self.buffer.split(b'\n',1)
            v=self.value=json.loads(line)
            self.line.set_markup('<b>▣　'+GLib.markup_escape_text(v['text'])+'</b>　<span foreground="'+v['color']+'">━╱╲━</span>')
            self.sub.set_text(v['sub'])
            self.win.get_accessible().set_name(v['name'])
            self.layout()
        return True

if __name__=='__main__':
    instance=Island()
    Gtk.main()
