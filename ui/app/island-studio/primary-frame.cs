// One approved, visible NotchShare session. Only the parent can request a frame.
// The desktop DC contains the composited desktop but not the hardware pointer.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal sealed class PrimaryFrame : IDisposable {
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo {
        public IntPtr reserved, peb, reserved2, reserved3, pid, parent;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct Point { public int x, y; }
    [StructLayout(LayoutKind.Sequential)]
    struct BitmapInfo {
        public int size, width, height;
        public ushort planes, bits;
        public int compression, bytes, xppm, yppm, colors, important;
    }
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, out ProcessInfo info, int length, out int used);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int stream);
    [DllImport("kernel32.dll")] static extern uint GetFileType(IntPtr handle);
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeServerProcessId(IntPtr pipe, out uint pid);
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeClientProcessId(IntPtr pipe, out uint pid);
    [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll")] static extern bool ReadFile(IntPtr pipe, [Out] byte[] bytes, int length, out int count, IntPtr async);
    [DllImport("kernel32.dll")] static extern bool WriteFile(IntPtr pipe, byte[] bytes, int length, out int count, IntPtr async);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int key);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd, ref Point point);
    [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr hwnd, int index);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder name, int max);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int key, out int value, int size);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr handle, int key, StringBuilder value, int size, out int needed);
    [DllImport("user32.dll")] static extern bool SystemParametersInfoW(uint action, uint param, out bool value, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BitmapInfo info, uint usage, out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr dc, int mode);
    [DllImport("gdi32.dll")] static extern bool SetBrushOrgEx(IntPtr dc, int x, int y, IntPtr previous);
    [DllImport("gdi32.dll")] static extern bool StretchBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, int sw, int sh, uint rop);
    [DllImport("gdi32.dll")] static extern bool GdiFlush();

    static readonly IntPtr None = IntPtr.Zero;
    readonly IntPtr input = GetStdHandle(-10), output = GetStdHandle(-11);
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly MemoryStream jpeg = new MemoryStream(256 * 1024);
    readonly byte[] header = new byte[4];
    byte[] raw;
    IntPtr banner, parentHandle, dc, surface, previous, bits;
    uint owner, session;
    int width, height, screenWidth, screenHeight;
    long lastRequest;
    Process parent;
    ImageCodecInfo codec;
    EncoderParameters quality;
    Bitmap image;

    static bool ParentPipe(IntPtr handle, uint owner) {
        uint pid;
        return GetFileType(handle) == 3 &&
            ((GetNamedPipeServerProcessId(handle, out pid) && pid == owner) ||
             (GetNamedPipeClientProcessId(handle, out pid) && pid == owner));
    }
    bool ValidateParent() {
        ProcessInfo info;
        int used;
        using (Process self = Process.GetCurrentProcess()) {
            if (NtQueryInformationProcess(self.Handle, 0, out info, Marshal.SizeOf(typeof(ProcessInfo)), out used) != 0)
                return false;
            session = (uint)self.SessionId;
            owner = checked((uint)info.parent.ToInt64());
            if (owner == 0 || session == 0 || input == output || !ParentPipe(input, owner) || !ParentPipe(output, owner))
                return false;
            parent = Process.GetProcessById(checked((int)owner));
            parentHandle = parent.Handle;
            string expected = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                @"Programs\NotchShare Candidate\runtime\electron.exe");
            return parent.SessionId == self.SessionId && parent.StartTime <= self.StartTime &&
                String.Equals(parent.MainModule.FileName, expected, StringComparison.OrdinalIgnoreCase);
        }
    }
    bool Allowed() {
        uint pid;
        int cloaked, needed;
        bool saver;
        if (WaitForSingleObject(parentHandle, 0) != 258 || WTSGetActiveConsoleSessionId() != session ||
            !SystemParametersInfoW(0x72, 0, out saver, 0) || saver ||
            GetSystemMetrics(0) != screenWidth || GetSystemMetrics(1) != screenHeight ||
            GetWindowThreadProcessId(banner, out pid) == 0 || pid != owner ||
            !IsWindowVisible(banner) || IsIconic(banner) || (GetWindowLongW(banner, -20) & 8) == 0 ||
            DwmGetWindowAttribute(banner, 14, out cloaked, 4) != 0 || cloaked != 0) return false;
        var name = new StringBuilder(64);
        if (GetWindowText(banner, name, name.Capacity) == 0 || name.ToString() != "NotchShare") return false;
        var pos = new Point();
        Rect client;
        uint dpi = GetDpiForWindow(banner);
        if (dpi == 0 || !GetClientRect(banner, out client) || !ClientToScreen(banner, ref pos) ||
            pos.x < 0 || pos.y < 0 || pos.x + client.right > screenWidth || pos.y + client.bottom > screenHeight)
            return false;
        double w = client.right * 96.0 / dpi, h = client.bottom * 96.0 / dpi;
        if (Math.Abs(h - 48) > 2 || (Math.Abs(w - 298) > 2 && Math.Abs(w - 389) > 2)) return false;
        IntPtr desktop = OpenInputDesktop(0, false, 1);
        if (desktop == None) return false;
        try {
            name.Clear();
            return GetUserObjectInformation(desktop, 2, name, name.Capacity * 2, out needed) &&
                name.ToString() == "Default";
        } finally { CloseDesktop(desktop); }
    }
    void Prepare() {
        dc = CreateCompatibleDC(None);
        if (dc == None) throw new InvalidOperationException();
        // A negative DIB height gives top-down B,G,R,X rows. Keep the same
        // DIB and JPEG buffer across all requests in this session.
        var info = new BitmapInfo { size = Marshal.SizeOf(typeof(BitmapInfo)), width = width,
            height = -height, planes = 1, bits = 32 };
        surface = CreateDIBSection(dc, ref info, 0, out bits, None, 0);
        if (surface == None || bits == None) throw new InvalidOperationException();
        previous = SelectObject(dc, surface);
        if (previous == None || previous == new IntPtr(-1) ||
            SetStretchBltMode(dc, 4) == 0 || !SetBrushOrgEx(dc, 0, 0, None)) throw new InvalidOperationException();
        image = new Bitmap(width, height, width * 4, PixelFormat.Format32bppRgb, bits);
        codec = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.FormatID == ImageFormat.Jpeg.Guid);
        if (codec == null) throw new InvalidOperationException();
        quality = new EncoderParameters(1);
        quality.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 75L);
    }
    bool Capture() {
        IntPtr screen = GetDC(None);
        if (screen == None) return false;
        try {
            // Primary display only. Include layered UI, including the stop banner.
            return StretchBlt(dc, 0, 0, width, height, screen, 0, 0, screenWidth, screenHeight,
                0x00CC0020u | 0x40000000u) && GdiFlush();
        } finally { ReleaseDC(None, screen); }
    }
    bool Send(byte[] payload, int length) {
        if (!Allowed()) return false;
        header[0] = (byte)length; header[1] = (byte)(length >> 8);
        header[2] = (byte)(length >> 16); header[3] = (byte)(length >> 24);
        int sent;
        return WriteFile(output, header, 4, out sent, None) && sent == 4 &&
            WriteFile(output, payload, length, out sent, None) && sent == length;
    }
    void Guard(object state) {
        // Even a parent that stops draining stdout cannot keep a session open.
        try {
            if (clock.ElapsedMilliseconds - Interlocked.Read(ref lastRequest) <= 8000 && Allowed()) return;
        } catch {}
        Environment.Exit(2);
    }
    int Run(string[] args) {
        long handle;
        if (args.Length != 3 || Environment.GetEnvironmentVariable("NOTCH_STUDIO_ATTACHED") != "1" ||
            !Int32.TryParse(args[0], NumberStyles.None, CultureInfo.InvariantCulture, out width) ||
            !Int32.TryParse(args[1], NumberStyles.None, CultureInfo.InvariantCulture, out height) ||
            !Int64.TryParse(args[2], NumberStyles.None, CultureInfo.InvariantCulture, out handle) ||
            width < 2 || width > 1440 || height < 2 || height > 900 || handle <= 0 ||
            !SetProcessDpiAwarenessContext(new IntPtr(-4)) || !ValidateParent()) return 1;
        banner = new IntPtr(handle);
        screenWidth = GetSystemMetrics(0); screenHeight = GetSystemMetrics(1);
        if (screenWidth < 2 || screenHeight < 2 || !Allowed()) return 1;
        var command = new byte[1];
        using (var guard = new Timer(Guard, null, 150, 150)) {
            int n;
            while (ReadFile(input, command, 1, out n, None) && n == 1) {
                if (command[0] != 'J' && command[0] != 'R') return 1;
                Interlocked.Exchange(ref lastRequest, clock.ElapsedMilliseconds);
                if (image == null) Prepare();
                if (!Allowed() || !Capture()) return 2;
                if (command[0] == 'J') {
                    jpeg.SetLength(0); jpeg.Position = 0;
                    image.Save(jpeg, codec, quality);
                    if (jpeg.Length < 4 || jpeg.Length > 0x3fffff || !Send(jpeg.GetBuffer(), (int)jpeg.Length)) return 2;
                } else {
                    if (raw == null) raw = new byte[width * height * 4];
                    Marshal.Copy(bits, raw, 0, raw.Length);
                    for (int i = 3; i < raw.Length; i += 4) raw[i] = 255;
                    if (!Send(raw, raw.Length)) return 2;
                }
            }
        }
        return 0;
    }
    public void Dispose() {
        if (image != null) image.Dispose();
        if (quality != null) quality.Dispose();
        jpeg.Dispose();
        if (previous != None && previous != new IntPtr(-1)) SelectObject(dc, previous);
        if (surface != None) DeleteObject(surface);
        if (dc != None) DeleteDC(dc);
        if (parent != null) parent.Dispose();
    }
    static int Main(string[] args) {
        try { using (var source = new PrimaryFrame()) return source.Run(args); }
        catch { return 2; }
    }
}
