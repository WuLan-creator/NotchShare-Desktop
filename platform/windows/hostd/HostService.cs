// MIT. Original narrow Windows service supervisor; no user data or desktop capture.
using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

public sealed class NotchHostService : ServiceBase {
    const string ServiceId="NotchShareHostd", PipeId="notchshare-hostd-v1";
    readonly string root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),"NotchShare Hostd");
    readonly JavaScriptSerializer json=new JavaScriptSerializer {MaxJsonLength=65536};
    readonly object writeLock=new object(), statusLock=new object(), publishLock=new object();
    readonly SemaphoreSlim handlers=new SemaphoreSlim(8,8);
    readonly ConcurrentDictionary<string,TaskCompletionSource<object>> pending=new ConcurrentDictionary<string,TaskCompletionSource<object>>();
    readonly ConcurrentDictionary<int,NamedPipeServerStream> pipes=new ConcurrentDictionary<int,NamedPipeServerStream>();
    readonly ManualResetEvent stopSignal=new ManualResetEvent(false);
    readonly ManualResetEvent childReady=new ManualResetEvent(false);
    volatile bool running, awake;
    Process child;Thread monitor,power;string ownerSid,username,certificate;int pipeSequence,serviceVersion;long rejectedRequests;
    Dictionary<string,object> workerStatus;string lastError="";

    static int Main(string[] args) {
        if(args.Length!=0)return 2;
        ServiceBase.Run(new NotchHostService());return 0;
    }
    public NotchHostService(){ServiceName=ServiceId;CanStop=true;AutoLog=true;}
    Dictionary<string,object> Object(object value){var d=value as Dictionary<string,object>;if(d==null)throw new InvalidOperationException("host_reply_invalid");return d;}
    string Text(Dictionary<string,object> d,string key){object v;return d.TryGetValue(key,out v)&&v is string?(string)v:"";}
    bool Flag(Dictionary<string,object> d,string key){object v;return d.TryGetValue(key,out v)&&v is bool&&(bool)v;}
    Dictionary<string,object> Parse(string text){if(text.Length>65536)throw new InvalidOperationException("host_reply_invalid");lock(json)return Object(json.DeserializeObject(text));}
    string Serialize(object value){string raw;lock(json)raw=json.Serialize(value);var output=new StringBuilder(raw.Length);foreach(char c in raw){if(c>127)output.Append("\\u").Append(((int)c).ToString("x4"));else output.Append(c);}return output.ToString();}
    static string Nonce(){byte[] b=new byte[16];using(var rng=RandomNumberGenerator.Create())rng.GetBytes(b);return BitConverter.ToString(b).Replace("-","").ToLowerInvariant();}
    static bool Hex(string s,int length){return s.Length==length&&s.All(c=>c>='0'&&c<='9'||c>='a'&&c<='f');}

    protected override void OnStart(string[] args){
        RequestAdditionalTime(30000);
        var config=Parse(File.ReadAllText(Path.Combine(root,"config.json"),Encoding.UTF8));
        ownerSid=Text(config,"owner_sid");new SecurityIdentifier(ownerSid);username=Text(config,"username");
        serviceVersion=Convert.ToInt32(config["version"]);if(serviceVersion<1||serviceVersion>1000000)throw new InvalidOperationException("host_config_invalid");
        if(username.Length>256||username.Any(Char.IsControl))throw new InvalidOperationException("host_config_invalid");
        var rdp=InspectRdp();certificate=Text(rdp,"certificate");
        if(!Flag(rdp,"ready")||!Hex(certificate,64))throw new InvalidOperationException("host_rdp_unavailable");
        running=true;StartWorker();
        if(!childReady.WaitOne(15000)){running=false;StopWorker();throw new InvalidOperationException("host_core_failed");}
        // First-instance flag refuses any pre-existing pipe; subsequent instances
        // are created while another owned instance still exists.
        var first=CreatePipe(true);StartWaiter(first);
        power=new Thread(PowerLoop){IsBackground=true};power.Start();
        monitor=new Thread(MonitorLoop){IsBackground=true};monitor.Start();Publish();
    }
    Dictionary<string,object> InspectRdp(){
        var info=new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),"WindowsPowerShell","v1.0","powershell.exe"));
        info.Arguments="-NoProfile -NonInteractive -File \""+Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"rdp-host.ps1")+"\" -Mode Inspect";
        info.UseShellExecute=false;info.CreateNoWindow=true;info.RedirectStandardOutput=true;info.RedirectStandardError=true;
        using(var p=Process.Start(info)){
            var output=p.StandardOutput.ReadToEndAsync();p.StandardError.ReadToEndAsync();
            if(!p.WaitForExit(20000)){p.Kill();throw new InvalidOperationException("host_rdp_unavailable");}
            return Parse(output.Result.TrimStart('\uFEFF'));
        }
    }
    void StartWorker(){
        childReady.Reset();
        byte[] key=ProtectedData.Unprotect(File.ReadAllBytes(Path.Combine(root,"identity.encrypted")),null,DataProtectionScope.LocalMachine);
        if(key.Length!=32)throw new InvalidOperationException("host_identity_invalid");
        var info=new ProcessStartInfo(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"host-network.exe"));
        info.UseShellExecute=false;info.CreateNoWindow=true;info.RedirectStandardInput=true;info.RedirectStandardOutput=true;info.RedirectStandardError=true;
        info.StandardOutputEncoding=Encoding.UTF8;info.StandardErrorEncoding=Encoding.UTF8;
        foreach(string name in info.EnvironmentVariables.Keys.Cast<string>().ToArray())if(name.StartsWith("NOTCH_TEST_")||name=="NOTCH_TEST_MODE")info.EnvironmentVariables.Remove(name);
        var process=new Process{StartInfo=info};process.Start();child=process;
        process.OutputDataReceived+=(s,e)=>{
            if(e.Data==null)return;
            try{
                var value=Parse(e.Data);var kind=Text(value,"event");
                if(kind=="ready"){
                    lock(statusLock){workerStatus=Object(value["status"]);lastError="";}
                    childReady.Set();Publish();
                }else if(kind=="reply"){
                    TaskCompletionSource<object> completion;
                    if(pending.TryRemove(Text(value,"nonce"),out completion))completion.TrySetResult(value["reply"]);
                }
            }catch{lastError="host_reply_invalid";}
        };
        process.ErrorDataReceived+=(s,e)=>{}; // Never forward arbitrary child text.
        process.BeginOutputReadLine();process.BeginErrorReadLine();
        try{
            var boot=new Dictionary<string,object>{{"key",key.Select(b=>(int)b).ToArray()},{"state_directory",Path.Combine(root,"state")},{"certificate",certificate},{"username",username}};
            process.StandardInput.WriteLine(Serialize(boot));process.StandardInput.Flush();
        }finally{Array.Clear(key,0,key.Length);}
    }
    object CallWorker(Dictionary<string,object> request){
        string nonce=Text(request,"nonce");if(!Hex(nonce,32)||pending.Count>=32)throw new InvalidOperationException("host_request_invalid");
        var completion=new TaskCompletionSource<object>();if(!pending.TryAdd(nonce,completion))throw new InvalidOperationException("host_request_invalid");
        try{
            lock(writeLock){if(child==null||child.HasExited)throw new InvalidOperationException("host_unavailable");child.StandardInput.WriteLine(Serialize(request));child.StandardInput.Flush();}
            if(!completion.Task.Wait(5000))throw new InvalidOperationException("host_unavailable");
            return completion.Task.Result;
        }finally{TaskCompletionSource<object> unused;pending.TryRemove(nonce,out unused);}
    }
    void MonitorLoop(){
        int failures=0;
        while(running){
            try{
                if(child==null||child.HasExited){
                    lastError="host_core_failed";Publish();failures++;
                    if(failures>5){ExitCode=1;Stop();return;}
                    if(stopSignal.WaitOne(Math.Min(30000,1000*(1<<failures))))return;
                    StopWorker();StartWorker();if(!childReady.WaitOne(15000))throw new InvalidOperationException("host_core_failed");
                }
                var request=new Dictionary<string,object>{{"protocol",1},{"nonce",Nonce()},{"action","status"}};
                var reply=Object(CallWorker(request));var bytes=((object[])reply["payload"]).Select(Convert.ToByte).ToArray();
                var body=Parse(Encoding.UTF8.GetString(bytes));if(!Flag(body,"ok"))throw new InvalidOperationException("host_reply_invalid");
                lock(statusLock){workerStatus=Object(body["result"]);lastError="";}Publish();
            }catch{lastError="host_unavailable";Publish();}
            if(stopSignal.WaitOne(5000))return;
        }
    }
    void Publish(){
        lock(publishLock){
        try{
            Dictionary<string,object> value;
            lock(statusLock){value=new Dictionary<string,object>{{"schema",1},{"service_version",serviceVersion},{"service_pid",Process.GetCurrentProcess().Id},{"ready",running&&childReady.WaitOne(0)&&child!=null&&!child.HasExited&&workerStatus!=null&&lastError==""},{"error",lastError},{"awake",awake},{"ipc_rejections",Interlocked.Read(ref rejectedRequests)},{"session_count",workerStatus!=null?(workerStatus["incoming"] as System.Collections.ICollection).Count:0},{"updated",DateTime.UtcNow.ToString("o")}};if(workerStatus!=null){value["host_id"]=workerStatus["host_id"];value["addr"]=workerStatus["addr"];}}
            string target=Path.Combine(root,"state","public.json"),temp=target+"."+Nonce()+".tmp";
            File.WriteAllText(temp,Serialize(value),new UTF8Encoding(false));
            var acl=File.GetAccessControl(temp);acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(ownerSid),FileSystemRights.Read,AccessControlType.Allow));File.SetAccessControl(temp,acl);
            if(File.Exists(target))File.Replace(temp,target,null);else File.Move(temp,target);
        }catch{lastError="host_status_failed";}
        }
    }
    NamedPipeServerStream CreatePipe(bool first){
        var security=new PipeSecurity();security.SetAccessRuleProtection(true,false);
        foreach(var sid in new[]{"S-1-5-18","S-1-5-32-544"})security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(sid),PipeAccessRights.FullControl,AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User,PipeAccessRights.FullControl,AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(ownerSid),PipeAccessRights.ReadWrite|PipeAccessRights.Synchronize,AccessControlType.Allow));
        byte[] descriptor=security.GetSecurityDescriptorBinaryForm();IntPtr buffer=Marshal.AllocHGlobal(descriptor.Length);
        try{
            Marshal.Copy(descriptor,0,buffer,descriptor.Length);var attrs=new Native.SecurityAttributes{Length=Marshal.SizeOf(typeof(Native.SecurityAttributes)),Descriptor=buffer,Inherit=false};
            var handle=Native.CreateNamedPipe("\\\\.\\pipe\\"+PipeId,0x40000003u|(first?0x00080000u:0u),8,16,32768,32768,5000,ref attrs);
            if(handle.IsInvalid){handle.Dispose();throw new InvalidOperationException("host_pipe_failed");}
            return new NamedPipeServerStream(PipeDirection.InOut,true,false,handle);
        }finally{Marshal.FreeHGlobal(buffer);}
    }
    void StartWaiter(NamedPipeServerStream pipe){
        int id=Interlocked.Increment(ref pipeSequence);pipes.TryAdd(id,pipe);
        ThreadPool.QueueUserWorkItem(_=>{
            try{pipe.WaitForConnection();if(!running)return;StartWaiter(CreatePipe(false));if(!handlers.Wait(0))return;try{try{Handle(pipe);}catch{Interlocked.Increment(ref rejectedRequests);}}finally{handlers.Release();}}
            catch{if(running){lastError="host_pipe_failed";Publish();}}
            finally{NamedPipeServerStream unused;pipes.TryRemove(id,out unused);pipe.Dispose();}
        });
    }
    byte[] Read(NamedPipeServerStream pipe,int length){
        byte[] buffer=new byte[length];int offset=0;
        while(offset<length){var task=pipe.ReadAsync(buffer,offset,length-offset);if(!task.Wait(5000)||task.Result==0)throw new InvalidOperationException("host_request_invalid");offset+=task.Result;}
        return buffer;
    }
    void Handle(NamedPipeServerStream pipe){
        var header=Read(pipe,4);int length=(header[0]<<24)|(header[1]<<16)|(header[2]<<8)|header[3];
        if(length<1||length>8192)throw new InvalidOperationException("host_request_invalid");
        var request=Parse(Encoding.UTF8.GetString(Read(pipe,length)));string action=Text(request,"action");
        object protocol;if(!request.TryGetValue("protocol",out protocol)||!(protocol is int)||(int)protocol!=1)throw new InvalidOperationException("host_request_invalid");
        if(!new[]{"status","bind_begin","bind_confirm","bind_cancel","revoke"}.Contains(action))throw new InvalidOperationException("host_request_invalid");
        var clean=new Dictionary<string,object>{{"protocol",1},{"action",action}};
        foreach(string field in new[]{"nonce","owner","controller","binding","code"}){string value=Text(request,field);if(value.Length>128)throw new InvalidOperationException("host_request_invalid");if(value!="")clean[field]=value;}
        uint session;bool console=Native.GetNamedPipeClientSessionId(pipe.SafePipeHandle,out session)&&session==Native.WTSGetActiveConsoleSessionId()&&session!=0&&session!=0xffffffff;
        clean["console_verified"]=console;
        byte[] reply=Encoding.UTF8.GetBytes(Serialize(CallWorker(clean)));int n=reply.Length;
        if(n>65536)throw new InvalidOperationException("host_reply_invalid");
        pipe.Write(new[]{(byte)(n>>24),(byte)(n>>16),(byte)(n>>8),(byte)n},0,4);pipe.Write(reply,0,n);pipe.Flush();
    }
    void PowerLoop(){
        while(running){Native.PowerStatus status;bool requested=Native.GetSystemPowerStatus(out status)&&status.ACLineStatus==1;uint result=Native.SetThreadExecutionState(0x80000000u|(requested?1u:0u));awake=requested&&result!=0;Publish();if(stopSignal.WaitOne(15000))break;}
        Native.SetThreadExecutionState(0x80000000u);awake=false;
    }
    void StopWorker(){
        if(child==null)return;
        try{if(!child.HasExited){child.StandardInput.Close();if(!child.WaitForExit(3000))child.Kill();}}catch{lastError="host_stop_failed";}
        child.Dispose();child=null;
    }
    protected override void OnStop(){
        running=false;stopSignal.Set();foreach(var pipe in pipes.Values)pipe.Dispose();StopWorker();
        if(power!=null&&Thread.CurrentThread!=power)power.Join(2000);Publish();
    }
    static class Native {
        [StructLayout(LayoutKind.Sequential)] public struct SecurityAttributes{public int Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
        [StructLayout(LayoutKind.Sequential)] public struct PowerStatus{public byte ACLineStatus,BatteryFlag,BatteryLifePercent,SystemStatusFlag;public uint BatteryLifeTime,BatteryFullLifeTime;}
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,EntryPoint="CreateNamedPipeW")]public static extern SafePipeHandle CreateNamedPipe(string name,uint openMode,uint mode,uint instances,uint outSize,uint inSize,uint timeout,ref SecurityAttributes attrs);
        [DllImport("kernel32.dll",SetLastError=true)][return:MarshalAs(UnmanagedType.Bool)]public static extern bool GetNamedPipeClientSessionId(SafePipeHandle handle,out uint session);
        [DllImport("kernel32.dll")]public static extern uint WTSGetActiveConsoleSessionId();
        [DllImport("kernel32.dll")][return:MarshalAs(UnmanagedType.Bool)]public static extern bool GetSystemPowerStatus(out PowerStatus status);
        [DllImport("kernel32.dll")]public static extern uint SetThreadExecutionState(uint flags);
    }
}
