$ErrorActionPreference='Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
public sealed class NotchClipboardWatch : NativeWindow {
    [DllImport("user32.dll")] static extern bool AddClipboardFormatListener(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetClipboardOwner();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    public NotchClipboardWatch() {
        CreateHandle(new CreateParams { Parent=new IntPtr(-3) });
        if(!AddClipboardFormatListener(Handle)) throw new Exception("clipboard_listener_failed");
    }
    protected override void WndProc(ref Message m) {
        if(m.Msg==0x031D) {
            string name="";
            try {uint pid;GetWindowThreadProcessId(GetClipboardOwner(),out pid);name=Process.GetProcessById((int)pid).ProcessName;} catch {}
            if(!Regex.IsMatch(name,"^[a-zA-Z0-9_.-]{1,96}$"))name="";
            Console.Out.WriteLine("{\"event\":\"changed\",\"source\":\""+name+"\"}");Console.Out.Flush();
        }
        base.WndProc(ref m);
    }
    public static void Run() {
        var reader=new Thread(()=>{Console.In.Read();Environment.Exit(0);});reader.IsBackground=true;reader.Start();
        var watch=new NotchClipboardWatch();Console.Out.WriteLine("{\"event\":\"ready\"}");Console.Out.Flush();
        Application.Run();GC.KeepAlive(watch);
    }
}
'@
[NotchClipboardWatch]::Run()
