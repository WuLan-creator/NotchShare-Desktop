// An isolated, noninteractive Windows drop hint. It never opens files, installs
// input hooks, reads the clipboard, generates events or starts a network service.
using System;
using System.Runtime.InteropServices;
using System.Threading;

internal static class IslandDrag {
    [StructLayout(LayoutKind.Sequential)] struct Point { public int x,y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left,top,right,bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Monitor { public int size; public Rect bounds,work; public uint flags; }
    [StructLayout(LayoutKind.Sequential)] struct Gui {
        public int size,flags;
        public IntPtr active,focus,capture,menu,moving,caret;
        public Rect caretRect;
    }
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int id);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Point p, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr target, ref Monitor info);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread,ref Gui gui);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    static volatile bool closed;
    static void Main(){
        try {SetProcessDpiAwarenessContext(new IntPtr(-4));}catch(EntryPointNotFoundException){}
        var reader=new Thread(()=>{try{while(Console.ReadLine()!=null){}}finally{closed=true;}});
        reader.IsBackground=true;reader.Start();
        bool down=false,revealed=false;
        var start=new Point();
        while(!closed){
            // At rest, only sample the primary mouse button. Never poll keys.
            bool pressed=GetAsyncKeyState(GetSystemMetrics(23)==0?1:2)<0;
            if(!pressed){
                if(revealed){Console.WriteLine("leave");Console.Out.Flush();}
                revealed=down=false;
            }else if(!revealed){
                Point p;
                if(GetCursorPos(out p)){
                    if(!down){start=p;down=true;}
                    var info=new Monitor{size=Marshal.SizeOf(typeof(Monitor))};
                    var gui=new Gui{size=Marshal.SizeOf(typeof(Gui))};
                    bool moved=Math.Abs(start.x-p.x)+Math.Abs(start.y-p.y)>=10;
                    if(moved&&GetMonitorInfo(MonitorFromPoint(p,2),ref info)&&p.y<=info.work.top+100&&
                            (!GetGUIThreadInfo(0,ref gui)||(gui.flags&2)==0)){
                        Console.WriteLine("enter");Console.Out.Flush();revealed=true;
                    }
                }
            }
            Thread.Sleep(pressed?32:165);
        }
    }
}
