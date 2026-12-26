"""Original MIT X11/XI2/XTest adapter. No key data is written to files."""
import ctypes as c
import json
import os
import select
import sys
import time
import subprocess
import threading
from collections import OrderedDict
from kvm_scroll import ScrollAxes
from kvm_motion import Motion,InputProof
from kvm_takeover import Takeover


class Device(c.Structure):
    _fields_=[('id',c.c_int),('name',c.c_char_p),('use',c.c_int),('attachment',c.c_int),('enabled',c.c_int),('n',c.c_int),('classes',c.POINTER(c.c_void_p))]
class Scroll(c.Structure):
    _fields_=[('type',c.c_int),('source',c.c_int),('number',c.c_int),('direction',c.c_int),('increment',c.c_double),('flags',c.c_int)]
class Attributes(c.Structure):
    _fields_=[('background_pixmap',c.c_ulong),('background_pixel',c.c_ulong),('border_pixmap',c.c_ulong),('border_pixel',c.c_ulong),('bit_gravity',c.c_int),('win_gravity',c.c_int),('backing_store',c.c_int),('backing_planes',c.c_ulong),('backing_pixel',c.c_ulong),('save_under',c.c_int),('event_mask',c.c_long),('do_not_propagate_mask',c.c_long),('override_redirect',c.c_int),('colormap',c.c_ulong),('cursor',c.c_ulong)]
class Mask(c.Structure):
    _fields_=[('device',c.c_int),('n',c.c_int),('bits',c.POINTER(c.c_ubyte))]
class Cookie(c.Structure):
    _fields_=[('type',c.c_int),('serial',c.c_ulong),('sent',c.c_int),('display',c.c_void_p),('extension',c.c_int),('evtype',c.c_int),('cookie',c.c_uint),('data',c.c_void_p)]
class Valuators(c.Structure):
    _fields_=[('n',c.c_int),('mask',c.POINTER(c.c_ubyte)),('values',c.POINTER(c.c_double))]
class Raw(c.Structure):
    _fields_=[('type',c.c_int),('serial',c.c_ulong),('sent',c.c_int),('display',c.c_void_p),('extension',c.c_int),('evtype',c.c_int),('time',c.c_ulong),('device',c.c_int),('source',c.c_int),('detail',c.c_int),('flags',c.c_int),('valuators',Valuators),('raw',c.POINTER(c.c_double))]
class Event(c.Union):
    _fields_=[('type',c.c_int),('cookie',Cookie),('pad',c.c_long*24)]
class Saver(c.Structure):
    _fields_=[('window',c.c_ulong),('state',c.c_int),('kind',c.c_int),('since',c.c_ulong),('idle',c.c_ulong),('mask',c.c_ulong)]

EXT={69:0x145,96:0x11c,97:0x11d,98:0x135,99:0x137,100:0x138,102:0x147,103:0x148,104:0x149,105:0x14b,106:0x14d,107:0x14f,108:0x150,109:0x151,110:0x152,111:0x153,125:0x15b,126:0x15c,127:0x15d}
REVERSE={v:k for k,v in EXT.items()}
def emit(**event):
    print(json.dumps(event,separators=(',',':')),flush=True)

class Native:
    def __init__(self):
        if os.environ.get('XDG_SESSION_TYPE')=='wayland':raise RuntimeError('kvm_wayland')
        self.x=c.CDLL('libX11.so.6');self.xi=c.CDLL('libXi.so.6');self.xt=c.CDLL('libXtst.so.6')
        self.xss=c.CDLL('libXss.so.1')
        def api(lib,name,args,result=c.c_int):
            f=getattr(lib,name);f.argtypes=args;f.restype=result;return f
        P=c.c_void_p;I=c.c_int;U=c.c_ulong
        api(self.xss,'XScreenSaverQueryInfo',[P,U,c.POINTER(Saver)])
        api(self.x,'XConnectionNumber',[P],I);api(self.x,'XOpenDisplay',[c.c_char_p],P);api(self.x,'XDefaultRootWindow',[P],U)
        api(self.x,'XDefaultScreen',[P]);api(self.x,'XDisplayWidth',[P,I]);api(self.x,'XDisplayHeight',[P,I])
        api(self.x,'XPending',[P]);api(self.x,'XNextEvent',[P,c.POINTER(Event)])
        api(self.x,'XQueryExtension',[P,c.c_char_p,c.POINTER(I),c.POINTER(I),c.POINTER(I)])
        api(self.x,'XGetEventData',[P,c.POINTER(Cookie)]);api(self.x,'XFreeEventData',[P,c.POINTER(Cookie)])
        api(self.x,'XFlush',[P]);api(self.x,'XSync',[P,I]);api(self.x,'XCloseDisplay',[P])
        api(self.x,'XWarpPointer',[P,U,U,I,I,c.c_uint,c.c_uint,I,I])
        api(self.x,'XGrabPointer',[P,U,I,c.c_uint,I,I,U,U,U]);api(self.x,'XUngrabPointer',[P,U])
        api(self.x,'XCreateWindow',[P,U,I,I,c.c_uint,c.c_uint,c.c_uint,I,c.c_uint,P,U,c.POINTER(Attributes)],U)
        api(self.x,'XMapWindow',[P,U]);api(self.x,'XDestroyWindow',[P,U])
        api(self.x,'XGrabKeyboard',[P,U,I,I,I,U]);api(self.x,'XUngrabKeyboard',[P,U])
        api(self.x,'XQueryPointer',[P,U,c.POINTER(U),c.POINTER(U),c.POINTER(I),c.POINTER(I),c.POINTER(I),c.POINTER(I),c.POINTER(c.c_uint)])
        api(self.x,'XQueryKeymap',[P,c.c_char_p])
        api(self.x,'XInternAtom',[P,c.c_char_p,I],U);api(self.x,'XkbGetNamedIndicator',[P,U,c.POINTER(I),c.POINTER(I),P,c.POINTER(I)])
        api(self.x,'XkbKeysymToModifiers',[P,U],c.c_uint);api(self.x,'XkbLockModifiers',[P,c.c_uint,c.c_uint,c.c_uint])
        api(self.xi,'XIQueryVersion',[P,c.POINTER(I),c.POINTER(I)])
        api(self.xi,'XIQueryDevice',[P,I,c.POINTER(I)],c.POINTER(Device));api(self.xi,'XIFreeDeviceInfo',[c.POINTER(Device)])
        api(self.xi,'XISelectEvents',[P,U,c.POINTER(Mask),I])
        api(self.xt,'XTestFakeMotionEvent',[P,I,I,I,U]);api(self.xt,'XTestFakeButtonEvent',[P,c.c_uint,I,U]);api(self.xt,'XTestFakeKeyEvent',[P,c.c_uint,I,U])
        self.d=self.x.XOpenDisplay(None)
        if not self.d:raise RuntimeError('kvm_native_failed')
        self.root=self.x.XDefaultRootWindow(self.d);self.screen=self.x.XDefaultScreen(self.d)
        self.w=self.x.XDisplayWidth(self.d,self.screen);self.h=self.x.XDisplayHeight(self.d,self.screen)
        self.active=False;self.role='';self.side='right';self.sides={'right'};self.edge_side='';self.mask=0;self.last=time.monotonic();self.cooldown=0;self.edge=0;self.keys=set();self.buttons=set();self.filtered=0;self.sources={};self.saved=self.position();self.original=self.saved;self.closed=False;self.locked=True;self.physical=set()
        self.saver=True;self.saver_checked=0;self.esc_held=False;self.esc_start=0;self.last_esc=0;self.intervals=[];self.last_move=0
        self.capturing=False;self.pin=0;self.receive_session='';self.rejected=OrderedDict();self.scroll=ScrollAxes();self.scroll_seen={};self.wheel_steps=0
        self.motion=Motion();self.proof=InputProof();self.input_timeouts=0;self.takeover=Takeover();self.local_takeovers=0;self.watchdog_exits=0;self.last_exit='';self.numlock_saved=None
        # Reuse the session bus instead of starting 170 gdbus processes per minute.
        # Older UOS images without PyGObject keep the original fail-closed probe.
        self.lock_bus=None
        try:
            from gi.repository import Gio, GLib
            self.lock_bus=Gio.bus_get_sync(Gio.BusType.SESSION,None)
            self.lock_args=(GLib.Variant('(ss)',('com.deepin.SessionManager','Locked')),
                            GLib.VariantType.new('(v)'),Gio.DBusCallFlags.NONE,300,None)
        except Exception:self.lock_bus=None
        self.read_lock();threading.Thread(target=self.lock_watch,daemon=True).start()
        self.opcode=I();a=I();b=I()
        if not self.x.XQueryExtension(self.d,b'XInputExtension',c.byref(self.opcode),c.byref(a),c.byref(b)):raise RuntimeError('kvm_native_failed')
        a=I(2);b=I(2)
        if self.xi.XIQueryVersion(self.d,c.byref(a),c.byref(b))!=0:raise RuntimeError('kvm_native_failed')
        self.refresh()
    def read_lock(self):
        try:
            if self.lock_bus is not None:
                response=self.lock_bus.call_sync('com.deepin.SessionManager','/com/deepin/SessionManager',
                    'org.freedesktop.DBus.Properties','Get',*self.lock_args)
                self.locked=response.unpack()[0] is not False
                return
            r=subprocess.run(['gdbus','call','--session','--dest','com.deepin.SessionManager','--object-path','/com/deepin/SessionManager','--method','org.freedesktop.DBus.Properties.Get','com.deepin.SessionManager','Locked'],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=.3)
            self.locked=r.returncode!=0 or r.stdout.strip()!=b'(<false>,)'
        except Exception:self.locked=True
    def lock_watch(self):
        while not self.closed:
            if self.role:self.read_lock()
            time.sleep(.35)
    def blocked(self):
        if time.monotonic()-self.saver_checked>.1:
            self.saver_checked=time.monotonic();info=Saver();self.saver=not self.xss.XScreenSaverQueryInfo(self.d,self.root,c.byref(info)) or info.state in (1,2)
        return self.locked or self.saver
    def refresh(self):
        n=c.c_int();items=self.xi.XIQueryDevice(self.d,0,c.byref(n))
        if not items:raise RuntimeError('kvm_native_failed')
        try:
            self.sources={items[i].id:(items[i].use in (3,4) and b'xtest' not in (items[i].name or b'').lower()) for i in range(n.value)}
            axes={}
            for i in range(n.value):
                device=items[i]
                for j in range(device.n):
                    p=device.classes[j]
                    if c.cast(p,c.POINTER(c.c_int)).contents.value==3:
                        s=c.cast(p,c.POINTER(Scroll)).contents
                        if s.increment:axes[(device.id,s.number)]=(s.direction,s.increment)
            self.scroll.axes=axes
        finally:self.xi.XIFreeDeviceInfo(items)
    def position(self):
        r=c.c_ulong();child=c.c_ulong();x=c.c_int();y=c.c_int();wx=c.c_int();wy=c.c_int();mask=c.c_uint()
        self.x.XQueryPointer(self.d,self.root,c.byref(r),c.byref(child),c.byref(x),c.byref(y),c.byref(wx),c.byref(wy),c.byref(mask));self.mask=mask.value;return x.value,y.value
    def warp(self,x,y):
        self.x.XWarpPointer(self.d,0,self.root,0,0,0,0,int(x),int(y));self.x.XFlush(self.d)
    def numlock(self):
        index=c.c_int();state=c.c_int();real=c.c_int();atom=self.x.XInternAtom(self.d,b'Num Lock',False)
        if not self.x.XkbGetNamedIndicator(self.d,atom,c.byref(index),c.byref(state),None,c.byref(real)):raise RuntimeError('kvm_native_failed')
        return bool(state.value)
    def set_numlock(self,value):
        if self.numlock()==value:return
        mask=self.x.XkbKeysymToModifiers(self.d,0xff7f)
        if not mask or not self.x.XkbLockModifiers(self.d,0x100,mask,mask if value else 0):raise RuntimeError('kvm_native_failed')
        self.x.XSync(self.d,False)
    def boundary(self,x,y):
        if x<=1 and 'left' in self.sides:return 'left'
        if x>=self.w-2 and 'right' in self.sides:return 'right'
        if y<=1 and 'top' in self.sides:return 'top'
        if y>=self.h-2 and 'bottom' in self.sides:return 'bottom'
        return ''
    def release(self,point=None):
        was=self.capturing;self.active=False;self.capturing=False;self.edge=0;self.esc_held=False;self.last_esc=0;self.physical.clear()
        self.proof.clear();self.takeover.reset()
        if self.receive_session:
            self.rejected[self.receive_session]=True
            if len(self.rejected)>64:self.rejected.popitem(last=False)
            self.receive_session=''
        self.x.XUngrabPointer(self.d,0);self.x.XUngrabKeyboard(self.d,0)
        if self.pin:self.x.XDestroyWindow(self.d,self.pin);self.pin=0
        for k in self.keys:self.xt.XTestFakeKeyEvent(self.d,k,False,0)
        for b in self.buttons:self.xt.XTestFakeButtonEvent(self.d,b,False,0)
        self.keys.clear();self.buttons.clear()
        if self.numlock_saved is not None:
            saved=self.numlock_saved;self.numlock_saved=None;self.set_numlock(saved)
        if was:
            x,y=self.saved
            if point:x,y=round(point['x']*(self.w-1)/65535),round(point['y']*(self.h-1)/65535)
            self.warp(max(12,min(self.w-13,x)),max(12,min(self.h-13,y)))
        self.cooldown=time.monotonic()+1;self.x.XFlush(self.d)
    def command(self,msg):
        op=msg.get('op');self.last=time.monotonic()
        if op=='configure':
            self.release();self.role=msg.get('role','');self.side=msg.get('side','right');self.sides=set(msg.get('sides',self.side).split(','))
            if self.role and self.blocked():emit(event='error',code='kvm_locked');return False
            bits=(c.c_ubyte*3)()
            if self.role in ('send','duplex'):
                for v in [13,14,15,16,17]:bits[v//8]|=1<<(v%8)
            elif self.role=='receive':
                for v in [13,14]:bits[v//8]|=1<<(v%8)
            # Core pointer/keyboard grabs can suppress master-device raw events
            # on this UOS X server. Select slaves too, then accept each source once.
            mask=Mask(0,3,bits)
            if self.xi.XISelectEvents(self.d,self.root,c.byref(mask),1)!=0:raise RuntimeError('kvm_native_failed')
            self.x.XFlush(self.d)
        elif op=='side':self.release();self.side=msg['side'];self.sides={self.side}
        elif op=='edges':self.edge=0;self.sides=set(msg['sides'].split(','))
        elif op=='capture':
            if self.role not in ('send','duplex'):return
            if self.blocked():emit(event='error',code='kvm_locked');return False
            self.release();self.saved=self.position();attrs=Attributes();attrs.override_redirect=1
            self.pin=self.x.XCreateWindow(self.d,self.root,self.saved[0],self.saved[1],1,1,0,0,2,None,1<<9,c.byref(attrs))
            if not self.pin:raise RuntimeError('kvm_native_failed')
            self.x.XMapWindow(self.d,self.pin);self.x.XSync(self.d,False)
            if self.x.XGrabPointer(self.d,self.root,False,0,1,1,self.pin,0,0)!=0:raise RuntimeError('kvm_native_failed')
            if self.x.XGrabKeyboard(self.d,self.root,False,1,1,0)!=0:self.release();raise RuntimeError('kvm_native_failed')
            self.active=True;self.capturing=True;self.proof.begin(time.monotonic())
        elif op=='release':self.release(msg.get('point'))
        elif op=='restore':self.release();self.warp(*self.original)
        elif op=='apply':
            if self.role not in ('receive','duplex'):return
            session=msg.get('session','')
            if self.capturing or session in self.rejected:return
            if self.blocked():emit(event='error',code='kvm_locked');return False
            if session!=self.receive_session:
                if self.receive_session:self.release()
                self.takeover.reset()
            self.active=True;self.receive_session=session
            for e in msg.get('events',[]):
                t=e['type']
                if t=='move':
                    self.xt.XTestFakeMotionEvent(self.d,self.screen,round(e['x']*(self.w-1)/65535),round(e['y']*(self.h-1)/65535),0)
                    now=time.monotonic()*1000
                    if self.last_move:self.intervals=(self.intervals+[now-self.last_move])[-256:]
                    self.last_move=now
                elif t=='key':
                    code=e['code'];ev=REVERSE.get(code,code if code<96 else None)
                    if ev is not None:
                        if e['down'] and (code==0x145 or (0x47<=code<=0x53 and isinstance(e.get('numlock'),bool))):
                            if self.numlock_saved is None:self.numlock_saved=self.numlock()
                            if code!=0x145:self.set_numlock(e['numlock'])
                        k=ev+8;self.xt.XTestFakeKeyEvent(self.d,k,e['down'],0);(self.keys.add if e['down'] else self.keys.discard)(k)
                elif t=='button':
                    b={1:1,2:3,3:2}[e['code']];self.xt.XTestFakeButtonEvent(self.d,b,e['down'],0);(self.buttons.add if e['down'] else self.buttons.discard)(b)
                elif t=='wheel':
                    self.wheel_steps+=abs(e['value'])
                    for _ in range(abs(e['value'])):
                        b=(7 if e['value']>0 else 6) if e.get('axis')=='horizontal' else (4 if e['value']>0 else 5);self.xt.XTestFakeButtonEvent(self.d,b,True,0);self.xt.XTestFakeButtonEvent(self.d,b,False,0)
            self.x.XFlush(self.d)
        elif op=='metrics_reset':self.intervals=[];self.last_move=0
        elif op=='query':
            self.x.XSync(self.d,False);x,y=self.position();bits=c.create_string_buffer(32);self.x.XQueryKeymap(self.d,bits);raw=bytearray(bits.raw)
            emit(event='query',id=msg.get('id'),x=x,y=y,width=self.w,height=self.h,held=len(self.keys)+len(self.buttons),ctrl=bool(raw[37//8]&(1<<(37%8))),active=self.active,filtered=self.filtered,intervals=self.intervals,capturing=self.capturing,periodic_warps=0,scroll_axes=len(self.scroll.axes),wheel_steps=self.wheel_steps,raw_motion_events=self.motion.raw_events,forwarded_motion_events=self.motion.forwarded_events,motion_calibrated=bool(self.motion.gains),input_proven=self.proof.proven,input_timeouts=self.input_timeouts,local_takeovers=self.local_takeovers,watchdog_exits=self.watchdog_exits,last_exit=self.last_exit)
        elif op=='quit':return False
        return True
    def events(self):
        while self.x.XPending(self.d):
            event=Event();self.x.XNextEvent(self.d,c.byref(event))
            if event.type!=35 or event.cookie.extension!=self.opcode.value:continue
            if not self.x.XGetEventData(self.d,c.byref(event.cookie)):continue
            try:
                raw=c.cast(event.cookie.data,c.POINTER(Raw)).contents;t=event.cookie.evtype
                if raw.source not in self.sources:self.refresh()
                if raw.sent or not self.sources.get(raw.source,False):self.filtered+=1;continue
                if raw.device!=raw.source:continue
                vals={};original={};dx=dy=0
                if t==17:
                    j=0
                    for bit in range(raw.valuators.n*8):
                        if raw.valuators.mask[bit//8]&(1<<(bit%8)):vals[bit]=raw.valuators.values[j];original[bit]=raw.raw[j];j+=1
                    dx,dy=self.motion.decode(raw.source,vals,original,self.capturing)
                if self.role=='duplex' and self.active and not self.capturing:
                    pointer=t==17 and self.takeover.move(raw.source,dx,dy,time.monotonic())
                    if pointer or t==13:
                        self.local_takeovers+=1;self.last_exit='pointer_takeover' if pointer else 'keyboard_takeover';self.release();emit(event='local',reason=self.last_exit)
                    continue
                if self.active and t in (13,14) and raw.detail==9:
                    if t==13:
                        if self.last_esc and time.monotonic()-self.last_esc<=.4:self.release();emit(event='exit');continue
                        self.esc_held=True;self.esc_start=time.monotonic();self.last_esc=self.esc_start
                    else:self.esc_held=False
                if self.active and t in (13,14):
                    (self.physical.add if t==13 else self.physical.discard)(raw.detail)
                    if t==13 and raw.detail==24 and self.physical.intersection({37,105}) and self.physical.intersection({50,62}) and self.physical.intersection({64,108}):self.release();emit(event='exit');continue
                if self.role not in ('send','duplex'):continue
                if not self.active:
                    if t==17 and time.monotonic()>self.cooldown:
                        x,y=self.position()
                        at=self.boundary(x,y)
                        if not at:self.edge=0
                        elif not self.edge or at!=self.edge_side:self.edge=time.monotonic();self.edge_side=at
                    continue
                if t==17:
                    if dx or dy:self.proof.observe();emit(event='move',dx=dx,dy=dy)
                    for value in self.scroll.feed(raw.source,vals):self.proof.observe();emit(event='input',value=value);self.scroll_seen[raw.source]=time.monotonic()
                elif t in (13,14):
                    ev=raw.detail-8;code=EXT.get(ev,ev if 0<ev<96 else 0)
                    if code:
                        value={'type':'key','code':code,'down':t==13}
                        if 0x47<=code<=0x53:value['numlock']=self.numlock()
                        self.proof.observe();emit(event='input',value=value)
                elif t in (15,16):
                    if raw.detail in (4,5,6,7):
                        if t==15 and time.monotonic()-self.scroll_seen.get(raw.source,0)>.05:self.proof.observe();emit(event='input',value={'type':'wheel','axis':'horizontal' if raw.detail in (6,7) else 'vertical','value':1 if raw.detail in (4,7) else -1})
                    elif raw.detail in (1,2,3):self.proof.observe();emit(event='input',value={'type':'button','code':{1:1,2:3,3:2}[raw.detail],'down':t==15})
            finally:self.x.XFreeEventData(self.d,c.byref(event.cookie))
    def run(self):
        emit(event='ready',width=self.w,height=self.h)
        buffer=b''
        try:
            while True:
                # Wait on X11 while idle. The capture watchdog and edge gesture retain their deadlines.
                delay=.005 if self.active else .015 if self.edge else 1.
                readable,_,_=select.select([sys.stdin,self.x.XConnectionNumber(self.d)],[],[],delay)
                if sys.stdin in readable:
                    block=os.read(sys.stdin.fileno(),65536)
                    if not block:break
                    buffer+=block
                    if len(buffer)>262144:raise RuntimeError('kvm_limit')
                    while b'\n' in buffer:
                        line,buffer=buffer.split(b'\n',1)
                        if not self.command(json.loads(line)):return
                self.events()
                if self.capturing and self.proof.expired(time.monotonic()):self.input_timeouts+=1;self.release();emit(event='exit',code='kvm_input_unavailable')
                if self.role in ('send','duplex') and not self.active and self.edge and time.monotonic()-self.edge>=.15 and not self.blocked():
                    x,y=self.position();self.edge=0
                    at=self.boundary(x,y)
                    if at and at==self.edge_side and not self.mask&0x74d:
                        self.cooldown=time.monotonic()+.5
                        emit(event='enter',side=at,x=round(x*65535/max(1,self.w-1)),y=round(y*65535/max(1,self.h-1)))
                if self.active and self.blocked():self.release();emit(event='error',code='kvm_locked');break
                if self.active and time.monotonic()-self.last>.65:self.watchdog_exits+=1;self.last_exit='watchdog';self.release();emit(event='exit',reason='watchdog')
                if self.active and self.esc_held and time.monotonic()-self.esc_start>=.5:self.release();emit(event='exit')
        finally:self.closed=True;self.release();self.x.XCloseDisplay(self.d)

if __name__=='__main__':
    try:Native().run()
    except Exception:emit(event='error',code='kvm_native_failed');sys.exit(1)
