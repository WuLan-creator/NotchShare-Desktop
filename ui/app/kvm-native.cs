using System;
using System.Diagnostics;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Threading;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;
public static class NotchKvmNative {
    [StructLayout(LayoutKind.Sequential)] struct Point { public int x,y; }
    [StructLayout(LayoutKind.Sequential)] struct Mouse { public Point p;public uint data,flags,time;public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct Key { public uint vk,scan,flags,time;public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct MI { public int dx,dy;public uint data,flags,time;public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KI { public ushort vk,scan;public uint flags,time;public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct Union { [FieldOffset(0)] public MI mouse;[FieldOffset(0)] public KI key; }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint type;public Union value; }
    [StructLayout(LayoutKind.Sequential)] struct Rect {public int left,top,right,bottom;}
    [StructLayout(LayoutKind.Sequential)] struct RawDevice {public ushort page,usage;public uint flags;public IntPtr target;}
    [StructLayout(LayoutKind.Sequential)] struct RawHeader {public uint type,size;public IntPtr device,param;}
    [StructLayout(LayoutKind.Explicit,Size=24)] struct RawMouse {[FieldOffset(0)]public ushort flags;[FieldOffset(12)]public int x;[FieldOffset(16)]public int y;}
    delegate IntPtr Hook(int code,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int type,Hook callback,IntPtr module,uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook,int code,IntPtr w,IntPtr l);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern bool ClipCursor(ref Rect rect);
    [DllImport("user32.dll")] static extern bool GetClipCursor(out Rect rect);
    [DllImport("user32.dll")] static extern bool RegisterRawInputDevices(RawDevice[] devices,uint count,uint size);
    [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr input,uint command,IntPtr data,ref uint size,uint headerSize);
    [DllImport("user32.dll",EntryPoint="SystemParametersInfoW")] static extern bool MouseSpeed(uint action,uint param,out int value,uint flags);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int n);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern short GetKeyState(int key);
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action,uint param,out bool value,uint flags);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr handle,int index,StringBuilder info,int size,out int needed);
    [DllImport("user32.dll")] static extern uint SendInput(uint n,Input[] input,int size);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    static JavaScriptSerializer json=new JavaScriptSerializer();
    static ConcurrentQueue<string> commands=new ConcurrentQueue<string>();
    static volatile bool eof=false;
    static Hook mouseHook=MouseEvent,keyHook=KeyEvent;
    static IntPtr mh=IntPtr.Zero,kh=IntPtr.Zero;
    static string role="",side="right";static bool active=false,capturing=false,clipped=false;
    static Rect originalClip;static string receiveSession="";static HashSet<string> rejected=new HashSet<string>();
    static double screenDistance=0,rawDistance=0,gain=1;static Point observed;static long rawPackets=0,wheelSteps=0;
    static Point saved,original;static long last=0,cooldown=0,filtered=0,edge=0,lockTime=0;static bool locked=true;
    static NotchTakeover takeover=new NotchTakeover();static long localTakeovers=0,watchdogExits=0;static string lastExit="";
    static readonly NotchWheelAccumulator wheel=new NotchWheelAccumulator();
    static bool sourceNumlock;static bool? savedNumlock=null,appliedNumlock=null;
    static HashSet<uint> physical=new HashSet<uint>();
    static bool escHeld=false;static long escStart=0,lastEsc=0;
    static HashSet<int> keys=new HashSet<int>(),buttons=new HashSet<int>();
    static long Clock(){return Environment.TickCount&0xffffffffL;}
    [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
    static bool primary=false;
    static readonly uint localSession=(uint)Process.GetCurrentProcess().SessionId;
    static bool Locked(){
        if(Clock()-lockTime<100)return locked;lockTime=Clock();
        if(primary&&WTSGetActiveConsoleSessionId()!=localSession){locked=true;return locked;}
        IntPtr d=OpenInputDesktop(0,false,1);locked=true;
        if(d!=IntPtr.Zero){try{int needed;var name=new StringBuilder(128);locked=!GetUserObjectInformation(d,2,name,256,out needed)||name.ToString()!="Default";}finally{CloseDesktop(d);}}bool saver;if(!SystemParametersInfo(0x72,0,out saver,0)||saver)locked=true;return locked;
    }
    static void Emit(object value){Console.Out.WriteLine(json.Serialize(value));Console.Out.Flush();}
    static void Send(Input input){if(SendInput(1,new[]{input},Marshal.SizeOf(typeof(Input)))!=1)throw new Exception("kvm_native_failed");}
    static void InjectKey(int code,bool down){Send(new Input{type=1,value=new Union{key=new KI{scan=(ushort)(code&255),flags=8u|((code&256)!=0?1u:0u)|(down?0u:2u)}}});}
    static void InjectButton(int code,bool down){uint flag=code==1?(down?2u:4u):code==2?(down?8u:16u):(down?32u:64u);Send(new Input{type=0,value=new Union{mouse=new MI{flags=flag}}});}
    static void RememberNumlock(){if(!savedNumlock.HasValue){savedNumlock=(GetKeyState(0x90)&1)!=0;appliedNumlock=savedNumlock;}}
    static void SetNumlock(bool value){if(appliedNumlock!=value){InjectKey(0x145,true);InjectKey(0x145,false);appliedNumlock=value;}}
    static HashSet<string> sides=new HashSet<string>{"right"};
    static string edgeSide="";
    static System.Windows.Forms.Timer timer;
    static string Edge(Point p){
        int x=p.x-GetSystemMetrics(76),y=p.y-GetSystemMetrics(77);
        if(x<=1&&sides.Contains("left"))return "left";
        if(x>=GetSystemMetrics(78)-2&&sides.Contains("right"))return "right";
        if(y<=1&&sides.Contains("top"))return "top";
        if(y>=GetSystemMetrics(79)-2&&sides.Contains("bottom"))return "bottom";
        return "";
    }
    static int Unit(int p,int n){return Math.Max(0,Math.Min(65535,(int)Math.Round(p*65535.0/Math.Max(n-1,1))));}
    static int Inside(int p,int n){return Math.Max(12,Math.Min(n-13,p));}
    static void Release(Dictionary<string,object> point=null){
        bool was=capturing;active=false;capturing=false;edge=0;escHeld=false;lastEsc=0;physical.Clear();takeover.Reset();wheel.Reset();
        if(receiveSession!=""){if(rejected.Count>64)rejected.Clear();rejected.Add(receiveSession);receiveSession="";}
        if(clipped){ClipCursor(ref originalClip);clipped=false;}
        foreach(int key in keys){try{InjectKey(key,false);}catch{}}keys.Clear();
        foreach(int button in buttons){try{InjectButton(button,false);}catch{}}buttons.Clear();
        if(savedNumlock.HasValue){SetNumlock(savedNumlock.Value);savedNumlock=null;appliedNumlock=null;}
        if(was){
            int left=GetSystemMetrics(76),top=GetSystemMetrics(77),w=GetSystemMetrics(78),h=GetSystemMetrics(79);
            int x=point==null?saved.x-left:(int)Math.Round(Number(point,"x")*(w-1)/65535.0);
            int y=point==null?saved.y-top:(int)Math.Round(Number(point,"y")*(h-1)/65535.0);
            SetCursorPos(left+Inside(x,w),top+Inside(y,h));cooldown=Clock()+350;
        }
        GetCursorPos(out observed);screenDistance=rawDistance=0;
        cooldown=Clock()+1000;
    }
    static IntPtr MouseEvent(int code,IntPtr w,IntPtr l){
        if(code<0)return CallNextHookEx(mh,code,w,l);
        Mouse m=(Mouse)Marshal.PtrToStructure(l,typeof(Mouse));
        if((m.flags&3)!=0){filtered++;return CallNextHookEx(mh,code,w,l);}
        if(role=="duplex"&&active&&!capturing){
            if(w.ToInt32()==0x201||w.ToInt32()==0x204||w.ToInt32()==0x207){localTakeovers++;lastExit="pointer_takeover";Release();Emit(new{@event="local",reason=lastExit});}
            return CallNextHookEx(mh,code,w,l);
        }
        if(role!="send"&&role!="duplex")return CallNextHookEx(mh,code,w,l);
        int kind=w.ToInt32();
        if(!active){
            if(kind==0x200){
                string at=Edge(m.p);
                if(at=="")edge=0;
                else if(Clock()>cooldown&&(edge==0||edgeSide!=at)){edge=Clock();edgeSide=at;timer.Interval=20;}
            }else edge=0;
            if(kind==0x200){double dx=m.p.x-observed.x,dy=m.p.y-observed.y;screenDistance+=Math.Sqrt(dx*dx+dy*dy);observed=m.p;}
            return CallNextHookEx(mh,code,w,l);
        }
        if(kind==0x200){
            return new IntPtr(1); // WM_INPUT supplies deltas; no periodic cursor warp.
        }else if(kind==0x20a||kind==0x20e){
            bool horizontal=kind==0x20e;
            foreach(int value in wheel.Consume(horizontal,unchecked((short)(m.data>>16)))){
                Emit(new{@event="input",value=new{type="wheel",axis=horizontal?"horizontal":"vertical",value=value}});
            }
        }
        else {
            int b=(kind==0x201||kind==0x202)?1:(kind==0x204||kind==0x205)?2:(kind==0x207||kind==0x208)?3:0;
            if(b!=0)Emit(new{@event="input",value=new{type="button",code=b,down=kind==0x201||kind==0x204||kind==0x207}});
        }
        return new IntPtr(1);
    }
    static IntPtr KeyEvent(int code,IntPtr w,IntPtr l){
        if(code<0)return CallNextHookEx(kh,code,w,l);
        Key k=(Key)Marshal.PtrToStructure(l,typeof(Key));
        if((k.flags&0x12)!=0){filtered++;return CallNextHookEx(kh,code,w,l);}
        bool down=w.ToInt32()==0x100||w.ToInt32()==0x104;
        if(role=="duplex"&&active&&!capturing){if(down){localTakeovers++;lastExit="keyboard_takeover";Release();Emit(new{@event="local",reason=lastExit});}return CallNextHookEx(kh,code,w,l);}
        if(!active)return CallNextHookEx(kh,code,w,l);
        if(capturing&&k.vk==0x90&&down&&!physical.Contains(k.vk))sourceNumlock=!sourceNumlock;
        if(down)physical.Add(k.vk);else physical.Remove(k.vk);
        if(k.vk==27){if(down){if(lastEsc!=0&&Clock()-lastEsc<=400){Release();Emit(new{@event="exit"});return new IntPtr(1);}escHeld=true;escStart=Clock();lastEsc=Clock();}else escHeld=false;}
        if(k.vk==81&&down&&(physical.Contains(17)||physical.Contains(162)||physical.Contains(163))&&(physical.Contains(16)||physical.Contains(160)||physical.Contains(161))&&(physical.Contains(18)||physical.Contains(164)||physical.Contains(165))){Release();Emit(new{@event="exit"});return new IntPtr(1);}
        if(!capturing)return CallNextHookEx(kh,code,w,l);
        int scan=k.vk==0x90?0x145:(int)k.scan|((k.flags&1)!=0?256:0);
        if(scan>0&&scan<=0x17f){var value=new Dictionary<string,object>{{"type","key"},{"code",scan},{"down",down}};if(scan>=0x47&&scan<=0x53)value["numlock"]=sourceNumlock;Emit(new{@event="input",value=value});}
        return new IntPtr(1);
    }
    static int Number(Dictionary<string,object> d,string key){return Convert.ToInt32(d[key]);}
    static void Command(Dictionary<string,object> d){
        string op=(string)d["op"];last=Clock();
        if(op=="configure"){
            Release();if(mh!=IntPtr.Zero)UnhookWindowsHookEx(mh);if(kh!=IntPtr.Zero)UnhookWindowsHookEx(kh);mh=kh=IntPtr.Zero;
            primary=d.ContainsKey("primary")&&(bool)d["primary"];
            role=(string)d["role"];side=d.ContainsKey("side")?(string)d["side"]:"right";
            sides=new HashSet<string>((d.ContainsKey("sides")?(string)d["sides"]:side).Split(','));
            if(role!=""&&Locked()){Emit(new{@event="error",code="kvm_locked"});Application.Exit();return;}
            if(role=="send"||role=="duplex"){
                mh=SetWindowsHookEx(14,mouseHook,GetModuleHandle(null),0);
                if(mh==IntPtr.Zero)throw new Exception("kvm_native_failed");
            }
            if(role=="send"||role=="receive"||role=="duplex"){kh=SetWindowsHookEx(13,keyHook,GetModuleHandle(null),0);if(kh==IntPtr.Zero)throw new Exception("kvm_native_failed");}
        }else if(op=="side"){Release();side=(string)d["side"];sides=new HashSet<string>{side};
        }else if(op=="edges"){edge=0;sides=new HashSet<string>(((string)d["sides"]).Split(','));
        }else if(op=="capture"){
            if(role!="send"&&role!="duplex")return;if(Locked()){Emit(new{@event="error",code="kvm_locked"});Application.Exit();return;}Release();GetCursorPos(out saved);GetClipCursor(out originalClip);var pin=new Rect{left=saved.x,top=saved.y,right=saved.x+1,bottom=saved.y+1};
            int speed;gain=MouseSpeed(0x70,0,out speed,0)?Math.Max(.1,speed/10.0):1;if(rawDistance>=20&&screenDistance>=1)gain=Math.Max(.05,Math.Min(8,screenDistance/rawDistance));screenDistance=rawDistance=0;
            if(!ClipCursor(ref pin))throw new Exception("kvm_native_failed");sourceNumlock=(GetKeyState(0x90)&1)!=0;clipped=true;active=true;capturing=true;
        }else if(op=="release")Release(d.ContainsKey("point")?d["point"] as Dictionary<string,object>:null);
        else if(op=="restore"){Release();SetCursorPos(original.x,original.y);}
        else if(op=="apply"){
            if(role!="receive"&&role!="duplex")return;string session=d.ContainsKey("session")?(string)d["session"]:"";if(capturing||rejected.Contains(session))return;if(Locked()){Release();Emit(new{@event="error",code="kvm_locked"});Application.Exit();return;}if(receiveSession!=session){if(receiveSession!="")Release();takeover.Reset();}active=true;receiveSession=session;
            foreach(object item in (System.Collections.IEnumerable)d["events"]){
                var e=(Dictionary<string,object>)item;string type=(string)e["type"];
                if(type=="move"){Send(new Input{type=0,value=new Union{mouse=new MI{dx=Number(e,"x"),dy=Number(e,"y"),flags=primary?0x8001u:0xc001u}}});double now=Stopwatch.GetTimestamp()*1000.0/Stopwatch.Frequency;if(lastMove>0){intervals.Add(now-lastMove);if(intervals.Count>256)intervals.RemoveAt(0);}lastMove=now;}
                else if(type=="key"){
                    int scan=Number(e,"code");bool down=(bool)e["down"];if(down&&(scan==0x145||(scan>=0x47&&scan<=0x53&&e.ContainsKey("numlock")))){RememberNumlock();if(scan==0x145)appliedNumlock=!appliedNumlock.Value;else SetNumlock((bool)e["numlock"]);}InjectKey(scan,down);if(down)keys.Add(scan);else keys.Remove(scan);
                }else if(type=="button"){
                    int b=Number(e,"code");bool down=(bool)e["down"];InjectButton(b,down);if(down)buttons.Add(b);else buttons.Remove(b);
                }else if(type=="wheel"){Send(new Input{type=0,value=new Union{mouse=new MI{data=unchecked((uint)(Number(e,"value")*120)),flags=e.ContainsKey("axis")&&(string)e["axis"]=="horizontal"?0x1000u:0x800u}}});wheelSteps+=Math.Abs(Number(e,"value"));}
            }
        }else if(op=="metrics_reset"){intervals.Clear();lastMove=0;}else if(op=="query"){
            Point p;GetCursorPos(out p);Rect clip;GetClipCursor(out clip);Emit(new{@event="query",id=d.ContainsKey("id")?d["id"]:null,x=p.x,y=p.y,width=GetSystemMetrics(78),height=GetSystemMetrics(79),held=keys.Count+buttons.Count,ctrl=(GetAsyncKeyState(0xa2)&0x8000)!=0,active=active,filtered=filtered,intervals=intervals.ToArray(),capturing=capturing,raw_packets=rawPackets,periodic_warps=0,clip_width=clip.right-clip.left,wheel_steps=wheelSteps,local_takeovers=localTakeovers,watchdog_exits=watchdogExits,last_exit=lastExit});
        }else if(op=="quit"){Release();Application.Exit();}
        if(active&&timer!=null&&timer.Interval!=20)timer.Interval=20;
    }
    static List<double> intervals=new List<double>();static double lastMove=0;
    class InputBridge:Control {
        protected override void WndProc(ref Message m){if(m.Msg==0xff){try{RawInput(m.LParam);}catch{Release();Emit(new{@event="error",code="kvm_native_failed"});Application.Exit();}}base.WndProc(ref m);}
    }
    static void RawInput(IntPtr input){
        uint size=0,header=(uint)Marshal.SizeOf(typeof(RawHeader));if(GetRawInputData(input,0x10000003,IntPtr.Zero,ref size,header)==0xffffffff||size>4096||size<header+24)return;
        IntPtr data=Marshal.AllocHGlobal((int)size);try{
            if(GetRawInputData(input,0x10000003,data,ref size,header)==0xffffffff)return;var h=(RawHeader)Marshal.PtrToStructure(data,typeof(RawHeader));if(h.type!=0||h.device==IntPtr.Zero)return;
            var r=(RawMouse)Marshal.PtrToStructure(IntPtr.Add(data,(int)header),typeof(RawMouse));if((r.flags&1)!=0)return;rawPackets++;
            PhysicalMotion(h.device.ToInt64(),r.x,r.y,Clock());
        }finally{Marshal.FreeHGlobal(data);}
    }
    static void PhysicalMotion(long device,int dx,int dy,long now){
        if(role=="duplex"&&active&&!capturing){if(takeover.Move(device,dx*gain,dy*gain,now)){localTakeovers++;lastExit="pointer_takeover";Release();Emit(new{@event="local",reason=lastExit});}}
        else if(capturing&&active){if(dx!=0||dy!=0)Emit(new{@event="move",dx=dx*gain,dy=dy*gain});}
        else {rawDistance+=Math.Sqrt((double)dx*dx+(double)dy*dy);if(rawDistance>2000){rawDistance*=.5;screenDistance*=.5;}}
    }
    static Control bridge;
    static void Drain(){
        try{string line;int count=0;while(count++<128&&commands.TryDequeue(out line))Command(json.Deserialize<Dictionary<string,object>>(line));}
        catch{Release();Emit(new{@event="error",code="kvm_native_failed"});Application.Exit();}
    }
    public static void Run(){
        try{SetProcessDpiAwarenessContext(new IntPtr(-4));}catch{}
        GetCursorPos(out saved);original=saved;observed=saved;last=Clock();
        bridge=new InputBridge();bridge.Visible=false;var bridgeHandle=bridge.Handle;
        if(!RegisterRawInputDevices(new[]{new RawDevice{page=1,usage=2,flags=0x100,target=bridgeHandle}},1,(uint)Marshal.SizeOf(typeof(RawDevice))))throw new Exception("kvm_native_failed");
        var reader=new Thread(()=>{try{string line;while((line=Console.In.ReadLine())!=null){if(line.Length>262144)break;commands.Enqueue(line);bridge.BeginInvoke((Action)Drain);if(commands.Count>256)break;}}finally{eof=true;}});reader.IsBackground=true;reader.Start();
        timer=new System.Windows.Forms.Timer();timer.Interval=250;
        timer.Tick+=(s,e)=>{
            try{
                Drain();
                if(eof){Release();Application.Exit();return;}
                if((role=="send"||role=="duplex")&&!active&&edge!=0&&Clock()-edge>=150&&!Locked()){
                    Point p;GetCursorPos(out p);edge=0;string at=Edge(p);
                    if(at!=""&&at==edgeSide&&GetAsyncKeyState(1)>=0&&GetAsyncKeyState(2)>=0&&GetAsyncKeyState(4)>=0&&GetAsyncKeyState(16)>=0&&GetAsyncKeyState(17)>=0&&GetAsyncKeyState(18)>=0){
                        cooldown=Clock()+500;
                        Emit(new{@event="enter",side=at,x=Unit(p.x-GetSystemMetrics(76),GetSystemMetrics(78)),y=Unit(p.y-GetSystemMetrics(77),GetSystemMetrics(79))});
                    }
                }
                if(active&&Locked()){Release();Emit(new{@event="error",code="kvm_locked"});Application.Exit();return;}
                if(active&&Clock()-last>650){watchdogExits++;lastExit="watchdog";Release();Emit(new{@event="exit",reason=lastExit});}
                if(!active&&edge==0&&timer.Interval!=250)timer.Interval=250;
                if(active&&escHeld&&Clock()-escStart>=500){Release();Emit(new{@event="exit"});}
            }catch{Release();Emit(new{@event="error",code="kvm_native_failed"});Application.Exit();}
        };
        timer.Start();Emit(new{@event="ready",width=GetSystemMetrics(78),height=GetSystemMetrics(79)});
        try{Application.Run();}finally{Release();if(mh!=IntPtr.Zero)UnhookWindowsHookEx(mh);if(kh!=IntPtr.Zero)UnhookWindowsHookEx(kh);}
    }
}

public sealed class NotchWheelAccumulator {
    const int UnitsPerStep = 120;
    const int MaxStepsPerEvent = 8;
    readonly int[] remainder = new int[2];

    public IEnumerable<int> Consume(bool horizontal, short delta) {
        int axis = horizontal ? 1 : 0;
        int units = remainder[axis] + delta;
        int steps = units / UnitsPerStep;
        remainder[axis] = units % UnitsPerStep;
        while (steps != 0) {
            int count = Math.Max(-MaxStepsPerEvent, Math.Min(MaxStepsPerEvent, steps));
            yield return count;
            steps -= count;
        }
    }

    public void Reset() {
        Array.Clear(remainder, 0, remainder.Length);
    }
}

public sealed class NotchTakeover {
    long source,started,last;bool tracking;double x,y,path,extent;
    public void Reset(){tracking=false;x=y=path=extent=0;}
    public bool Move(long device,double dx,double dy,long now){
        double step=Math.Sqrt(dx*dx+dy*dy);
        if(double.IsNaN(step)||double.IsInfinity(step)||step<.5||step>32768)return false;
        if(!tracking||source!=device||now-last>180||now<last){Reset();tracking=true;source=device;started=now;}
        last=now;x+=dx;y+=dy;path+=step;extent=Math.Max(extent,Math.Sqrt(x*x+y*y));
        return now-started>800&&path>=80&&extent>=40;
    }
}
