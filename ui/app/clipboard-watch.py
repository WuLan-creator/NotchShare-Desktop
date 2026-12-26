"""X11 XFixes change notifications only. Never reads clipboard content."""
import ctypes as c
import json
import os
import sys
import threading


def main():
    if os.environ.get('XDG_SESSION_TYPE', '').lower() == 'wayland':
        raise RuntimeError('clipboard_wayland')
    x = c.CDLL('libX11.so.6'); f = c.CDLL('libXfixes.so.3')
    x.XOpenDisplay.argtypes=[c.c_char_p];x.XOpenDisplay.restype=c.c_void_p
    x.XDefaultRootWindow.argtypes=[c.c_void_p];x.XDefaultRootWindow.restype=c.c_ulong
    x.XInternAtom.argtypes=[c.c_void_p,c.c_char_p,c.c_int];x.XInternAtom.restype=c.c_ulong
    x.XNextEvent.argtypes=[c.c_void_p,c.c_void_p]
    x.XFlush.argtypes=[c.c_void_p]
    x.XGetWindowProperty.argtypes=[c.c_void_p,c.c_ulong,c.c_ulong,c.c_long,c.c_long,c.c_int,c.c_ulong,c.POINTER(c.c_ulong),c.POINTER(c.c_int),c.POINTER(c.c_ulong),c.POINTER(c.c_ulong),c.POINTER(c.c_void_p)]
    x.XFree.argtypes=[c.c_void_p]
    # Selection owners may disappear before their optional process property is read.
    # Ignore that X11 race; content filters still run in the main process.
    error_type=c.CFUNCTYPE(c.c_int,c.c_void_p,c.c_void_p)
    error_handler=error_type(lambda _display,_event:0)
    x.XSetErrorHandler.argtypes=[error_type];x.XSetErrorHandler(error_handler)
    f.XFixesQueryExtension.argtypes=[c.c_void_p,c.POINTER(c.c_int),c.POINTER(c.c_int)]
    f.XFixesSelectSelectionInput.argtypes=[c.c_void_p,c.c_ulong,c.c_ulong,c.c_ulong]
    display=x.XOpenDisplay(None)
    if not display:raise RuntimeError('clipboard_x11_unavailable')
    event_base=c.c_int();error_base=c.c_int()
    if not f.XFixesQueryExtension(display,c.byref(event_base),c.byref(error_base)):raise RuntimeError('clipboard_xfixes_unavailable')
    atom=x.XInternAtom(display,b'CLIPBOARD',0);pid_atom=x.XInternAtom(display,b'_NET_WM_PID',0)
    f.XFixesSelectSelectionInput(display,x.XDefaultRootWindow(display),atom,7);x.XFlush(display)
    class Changed(c.Structure):
        _fields_=[('type',c.c_int),('serial',c.c_ulong),('send_event',c.c_int),('display',c.c_void_p),('window',c.c_ulong),('subtype',c.c_int),('owner',c.c_ulong),('selection',c.c_ulong),('timestamp',c.c_ulong),('selection_timestamp',c.c_ulong)]
    def parent_closed():
        sys.stdin.buffer.read(1);os._exit(0)
    threading.Thread(target=parent_closed,daemon=True).start()
    print('{"event":"ready"}',flush=True)
    event=(c.c_long*24)()
    while True:
        x.XNextEvent(display,c.byref(event));change=c.cast(c.byref(event),c.POINTER(Changed)).contents
        if change.type!=event_base.value or change.selection!=atom or not change.owner:continue
        source=''
        actual=c.c_ulong();fmt=c.c_int();items=c.c_ulong();left=c.c_ulong();data=c.c_void_p()
        if x.XGetWindowProperty(display,change.owner,pid_atom,0,1,0,0,c.byref(actual),c.byref(fmt),c.byref(items),c.byref(left),c.byref(data))==0 and data.value:
            try:
                if fmt.value==32 and items.value:
                    pid=c.cast(data,c.POINTER(c.c_ulong)).contents.value
                    with open('/proc/'+str(pid)+'/comm') as name:source=name.read(96).strip()
            except (OSError,ValueError):pass
            finally:x.XFree(data)
        print(json.dumps({'event':'changed','source':source}),flush=True)


if __name__=='__main__':
    try:main()
    except Exception:
        print('{"event":"error","error":"clipboard_listener_failed"}',flush=True)
        raise SystemExit(1)
