"""Set the taskbar and pager hints for a NotchShare X11 panel."""
from ctypes import (
    CDLL, POINTER, Structure, Union, byref, cast,
    c_char_p, c_int, c_long, c_ubyte, c_ulong, c_void_p,
)
import sys


class ClientMessage(Structure):
    _fields_ = [
        ('type', c_int), ('serial', c_ulong), ('send_event', c_int),
        ('display', c_void_p), ('window', c_ulong), ('message_type', c_ulong),
        ('format', c_int), ('data', c_long * 5),
    ]


class XEvent(Union):
    _fields_ = [('client', ClientMessage), ('pad', c_long * 24)]


def set_panel_hints(window):
    x11 = CDLL('libX11.so.6')

    def bind(name, result, *params):
        function = getattr(x11, name)
        function.argtypes = params
        function.restype = result
        return function

    open_display = bind('XOpenDisplay', c_void_p, c_char_p)
    close_display = bind('XCloseDisplay', c_int, c_void_p)
    intern = bind('XInternAtom', c_ulong, c_void_p, c_char_p, c_int)
    root = bind('XDefaultRootWindow', c_ulong, c_void_p)
    free = bind('XFree', c_int, c_void_p)
    get = bind('XGetWindowProperty', c_int, c_void_p, c_ulong, c_ulong,
               c_long, c_long, c_int, c_ulong, POINTER(c_ulong), POINTER(c_int),
               POINTER(c_ulong), POINTER(c_ulong), POINTER(c_void_p))
    change = bind('XChangeProperty', c_int, c_void_p, c_ulong, c_ulong,
                  c_ulong, c_int, c_int, POINTER(c_ubyte), c_int)
    send = bind('XSendEvent', c_int, c_void_p, c_ulong, c_int, c_long, POINTER(XEvent))
    display = open_display(None)
    if not display:
        raise RuntimeError('X11 display unavailable')
    try:
        def atom(name):
            return intern(display, name, 0)

        def read_atoms(property_atom):
            kind, width, count, remaining, data = c_ulong(), c_int(), c_ulong(), c_ulong(), c_void_p()
            status = get(display, window, property_atom, 0, 1024, 0, 0,
                         byref(kind), byref(width), byref(count), byref(remaining), byref(data))
            try:
                if status:
                    raise RuntimeError('X11 property read failed')
                values = list(cast(data, POINTER(c_ulong))[:count.value]) if width.value == 32 and data else []
                return kind.value, values
            finally:
                if data:
                    free(data)

        state = atom(b'_NET_WM_STATE')
        hints = [atom(b'_NET_WM_STATE_SKIP_TASKBAR'), atom(b'_NET_WM_STATE_SKIP_PAGER')]
        managed, _ = read_atoms(atom(b'WM_STATE'))
        _, existing = read_atoms(state)
        missing = [hint for hint in hints if hint not in existing]
        if not missing:
            return
        if managed:
            # _NET_WM_STATE_ADD (1), up to two atoms, source application (1).
            event = XEvent()
            event.client = ClientMessage(33, 0, 0, display, window, state, 32,
                                         (c_long * 5)(1, *missing, *([0] * (2 - len(missing))), 1, 0))
            if not send(display, root(display), 0, (1 << 19) | (1 << 20), byref(event)):
                raise RuntimeError('X11 state request failed')
        else:
            # Before mapping, append the atoms without replacing Chromium's state.
            values = (c_ulong * len(missing))(*missing)
            change(display, window, state, atom(b'ATOM'), 32, 2,
                   cast(values, POINTER(c_ubyte)), len(missing))
    finally:
        close_display(display)


if __name__ == '__main__':
    set_panel_hints(int(sys.argv[1]))
