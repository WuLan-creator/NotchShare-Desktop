// NotchShare local input adapter. The parent owns authorization and routing.
// An idle adapter watches only pointer motion. No files, sockets or key logs.
import Foundation
import AppKit
import ApplicationServices
import Carbon.HIToolbox

typealias Message = [String: Any]
let main = CGMainDisplayID()
let marker: Int64 = 0x4e6f7463684b564d
let now = { ProcessInfo.processInfo.systemUptime }

func emit(_ message: Message) {
    guard var data = try? JSONSerialization.data(withJSONObject: message) else { return }
    data.append(10)
    FileHandle.standardOutput.write(data)
}

func permissions() -> [String:Bool] {
    // Preflights never request a privacy grant.
    ["accessibility": AXIsProcessTrusted() && CGPreflightPostEventAccess(),
     "input": CGPreflightListenEventAccess()]
}

func normalized(_ value: CGFloat, _ size: CGFloat) -> Int {
    Int((min(1, max(0, value / max(1, size-1))) * 65535).rounded())
}

// Windows set-1 scan codes, shared with the X11 adapter. Keep right-hand
// modifiers, navigation and numpad distinct even when the layout changes.
let scans: [CGKeyCode:Int] = [
    0:30,1:31,2:32,3:33,4:35,5:34,6:44,7:45,8:46,9:47,10:86,11:48,12:16,13:17,14:18,15:19,
    16:21,17:20,18:2,19:3,20:4,21:5,22:7,23:6,24:13,25:10,26:8,27:12,28:9,29:11,30:27,
    31:24,32:22,33:26,34:23,35:25,36:28,37:38,38:36,39:40,40:37,41:39,42:43,43:51,44:53,
    45:49,46:50,47:52,48:15,49:57,50:41,51:14,53:1,54:0x15c,55:0x15b,56:42,57:58,58:56,
    59:29,60:54,61:0x138,62:0x11d,65:83,67:55,69:78,71:0x145,75:0x135,76:0x11c,78:74,
    82:82,83:79,84:80,85:81,86:75,87:76,88:77,89:71,91:72,92:73,
    96:63,97:64,98:65,99:61,100:66,101:67,103:87,109:68,111:88,114:0x152,115:0x147,
    116:0x149,117:0x153,118:62,119:0x14f,120:60,121:0x151,122:59,123:0x14b,124:0x14d,
    125:0x150,126:0x148
]
let codes = Dictionary(uniqueKeysWithValues: scans.map { ($1, $0) })
let modifier: [CGKeyCode:CGEventFlags] = [
    54:.maskCommand,55:.maskCommand,56:.maskShift,57:.maskAlphaShift,58:.maskAlternate,
    59:.maskControl,60:.maskShift,61:.maskAlternate,62:.maskControl
]

func permittedSession() -> Bool {
    guard let session = CGSessionCopyCurrentDictionary() as? Message else { return false }
    return (session[kCGSessionOnConsoleKey as String] as? Bool) == true &&
           (session["CGSSessionScreenIsLocked"] as? Bool) != true
}

let motion: [CGEventType] = [.mouseMoved,.leftMouseDragged,.rightMouseDragged,.otherMouseDragged]
let inputs: [CGEventType] = motion + [.leftMouseDown,.leftMouseUp,.rightMouseDown,.rightMouseUp,
    .otherMouseDown,.otherMouseUp,.scrollWheel,.keyDown,.keyUp,.flagsChanged]

private func callback(_ proxy: CGEventTapProxy, _ type: CGEventType, _ event: CGEvent,
                      _ info: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
    guard let info = info else { return Unmanaged.passUnretained(event) }
    return Unmanaged<Adapter>.fromOpaque(info).takeUnretainedValue().handle(type, event)
}

final class Adapter {
    private var role = "", sides = Set<String>()
    private var tap: CFMachPort?, source: CFRunLoopSource?
    private var full = false, capturing = false, hidden = false
    private var received = "", ended = [String]()
    private var keys = Set<CGKeyCode>(), buttons = Set<Int>(), physical = Set<CGKeyCode>()
    private var last: Double = 0, escape: Double = 0, lastEscape: Double = 0
    private var cooldown: Double = 0, lastMotion: Double = 0, travel: Double = 0
    private var lastClick: Double = 0, clickCount: Int64 = 0, clickButton = 0
    private var lastPoint = CGPoint.zero, pin = CGPoint.zero, clickPoint = CGPoint.zero
    private var wheelX = 0.0, wheelY = 0.0
    private var watchdog: Timer?, edgeTimer: Timer?, boundary = ""
    private var active: Bool { capturing || !received.isEmpty }
    private var terminating = false, forwarded = 0, takeovers = 0, timeouts = 0
    private var display: CGRect { CGDisplayBounds(CGMainDisplayID()) }

    func install(_ all: Bool) -> Bool {
        if full == all, let existing = tap, CGEvent.tapIsEnabled(tap:existing) { return true }
        let events: [CGEventType] = all ? inputs : [.mouseMoved]
        let mask = events.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
        guard let port = CGEvent.tapCreate(tap:.cgSessionEventTap,place:.headInsertEventTap,
            options:all ? .defaultTap : .listenOnly,eventsOfInterest:mask,callback:callback,
            userInfo:Unmanaged.passUnretained(self).toOpaque()),
            let runSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault,port,0) else { return false }
        uninstall()
        tap=port; source=runSource; full=all
        CFRunLoopAddSource(CFRunLoopGetMain(),runSource,.commonModes)
        CGEvent.tapEnable(tap:port,enable:true)
        return CGEvent.tapIsEnabled(tap:port)
    }
    private func uninstall() {
        if let old = source { CFRunLoopRemoveSource(CFRunLoopGetMain(),old,.commonModes) }
        if let old = tap { CFMachPortInvalidate(old) }
        tap=nil; source=nil; full=false
    }
    private func idle() {
        if terminating || active { return }
        if (role=="duplex" || role=="send") && !sides.isEmpty {
            if !install(false) { finish("kvm_mac_input") }
        } else { uninstall() }
    }
    func finish(_ code: String = "") -> Never {
        terminating=true
        release()
        uninstall()
        if !code.isEmpty { emit(["event":"error","code":code]) }
        exit(code.isEmpty ? 0 : 1)
    }
    private func cancelEdge() {
        boundary=""; edgeTimer?.invalidate(); edgeTimer=nil
    }
    private func edge(_ p: CGPoint) -> String {
        let d=display
        if !d.contains(p) { return "" }
        if p.x<=d.minX+1 && sides.contains("left") { return "left" }
        if p.x>=d.maxX-2 && sides.contains("right") { return "right" }
        if p.y<=d.minY+1 && sides.contains("top") { return "top" }
        if p.y>=d.maxY-2 && sides.contains("bottom") { return "bottom" }
        return ""
    }
    private func approach(_ p: CGPoint) {
        guard now()>=cooldown else { return }
        let at=edge(p)
        if at==boundary { return }
        cancelEdge()
        if at.isEmpty { return }
        boundary=at
        edgeTimer=Timer.scheduledTimer(withTimeInterval:0.15,repeats:false) { [weak self] _ in
            guard let s=self else { return }
            defer { s.cancelEdge() }
            guard !s.active, let p=CGEvent(source:nil)?.location, s.edge(p)==at, permittedSession(),
                  !IsSecureEventInputEnabled(), NSEvent.pressedMouseButtons==0,
                  NSEvent.modifierFlags.intersection([.command,.control,.option,.shift]).isEmpty else { return }
            s.cooldown=now()+0.5
            let d=s.display
            emit(["event":"enter","side":at,"x":normalized(p.x-d.minX,d.width),"y":normalized(p.y-d.minY,d.height)])
        }
    }
    private func arm() {
        cancelEdge()
        last=now()
        if watchdog != nil { return }
        watchdog=Timer.scheduledTimer(withTimeInterval:0.08,repeats:true) { [weak self] _ in
            guard let s=self, s.active else { return }
            if !permittedSession() || IsSecureEventInputEnabled() { s.finish("kvm_locked") }
            if now()-s.last>0.65 {
                s.timeouts+=1; s.release(); emit(["event":"exit","reason":"watchdog"])
            } else if s.escape>0 && now()-s.escape>=0.5 {
                s.release(); emit(["event":"exit"])
            }
        }
    }
    private func release(_ point: Message?=nil) {
        cancelEdge(); watchdog?.invalidate(); watchdog=nil
        if !received.isEmpty {
            ended.append(received); if ended.count>64 { ended.removeFirst() }
            received=""
        }
        let was=capturing; capturing=false
        for key in Array(keys) { sendKey(key,false) }
        for button in Array(buttons) { sendButton(button,false) }
        if was {
            let d=display
            let p=point.map { location($0) } ?? pin
            let restore=CGPoint(x:min(d.maxX-13,max(d.minX+12,p.x)),y:min(d.maxY-13,max(d.minY+12,p.y)))
            CGAssociateMouseAndMouseCursorPosition(1)
            CGWarpMouseCursorPosition(restore)
        }
        if hidden { CGDisplayShowCursor(main); hidden=false }
        escape=0; lastEscape=0; physical.removeAll(); travel=0; lastMotion=0
        wheelX=0; wheelY=0; lastClick=0; clickCount=0
        cooldown=now()+0.35
        DispatchQueue.main.async { [weak self] in self?.idle() }
    }
    private func location(_ event: Message) -> CGPoint {
        let d=display
        let x=CGFloat(min(65535,max(0,event["x"] as? Int ?? 0))) / 65535
        let y=CGFloat(min(65535,max(0,event["y"] as? Int ?? 0))) / 65535
        return CGPoint(x:d.minX+x*(d.width-1),y:d.minY+y*(d.height-1))
    }
    private func post(_ e: CGEvent?) {
        guard let event=e else { return }
        var flags=CGEventFlags()
        for key in keys { if let flag=modifier[key] { flags.insert(flag) } }
        event.flags=flags
        event.setIntegerValueField(.eventSourceUserData,value:marker)
        event.post(tap:.cghidEventTap)
    }
    private func sendKey(_ key: CGKeyCode,_ down: Bool) {
        let repeatKey=keys.contains(key) && down
        if down { keys.insert(key) } else { keys.remove(key) }
        let event=CGEvent(keyboardEventSource:nil,virtualKey:key,keyDown:down)
        if modifier[key] != nil { event?.type = .flagsChanged }
        if repeatKey { event?.setIntegerValueField(.keyboardEventAutorepeat,value:1) }
        post(event)
    }
    private func sendButton(_ code: Int,_ down: Bool) {
        let btn: CGMouseButton=code==1 ? .left : code==2 ? .right : .center
        let type: CGEventType=code==1 ? (down ? .leftMouseDown : .leftMouseUp) :
            code==2 ? (down ? .rightMouseDown : .rightMouseUp) : (down ? .otherMouseDown : .otherMouseUp)
        if down {
            buttons.insert(code)
            let near=hypot(clickPoint.x-lastPoint.x,clickPoint.y-lastPoint.y)<5
            clickCount=code==clickButton && near && now()-lastClick<NSEvent.doubleClickInterval ? min(3,clickCount+1) : 1
            lastClick=now(); clickPoint=lastPoint; clickButton=code
        } else { buttons.remove(code) }
        let event=CGEvent(mouseEventSource:nil,mouseType:type,mouseCursorPosition:lastPoint,mouseButton:btn)
        event?.setIntegerValueField(.mouseEventClickState,value:clickCount)
        post(event)
    }
    private func apply(_ e: Message) {
        switch e["type"] as? String {
        case "move":
            lastPoint=location(e)
            let drag: CGEventType=buttons.contains(1) ? .leftMouseDragged : buttons.contains(2) ? .rightMouseDragged :
                buttons.contains(3) ? .otherMouseDragged : .mouseMoved
            let btn: CGMouseButton=buttons.contains(2) ? .right : buttons.contains(3) ? .center : .left
            post(CGEvent(mouseEventSource:nil,mouseType:drag,mouseCursorPosition:lastPoint,mouseButton:btn))
        case "key":
            if let scan=e["code"] as? Int, let key=codes[scan], let down=e["down"] as? Bool { sendKey(key,down) }
        case "button":
            if let b=e["code"] as? Int, (1...3).contains(b), let down=e["down"] as? Bool { sendButton(b,down) }
        case "wheel":
            let n=Int32(min(8,max(-8,e["value"] as? Int ?? 0)))
            let x=e["axis"] as? String=="horizontal"
            post(CGEvent(scrollWheelEvent2Source:nil,units:.line,wheelCount:2,wheel1:x ? 0 : n,wheel2:x ? -n : 0,wheel3:0))
        default: break
        }
    }
    func command(_ value: Message) {
        let op=value["op"] as? String ?? ""
        switch op {
        case "configure","side","edges":
            if op != "edges" { release() } else { cancelEdge() }
            if let target=value["role"] as? String { role=target }
            let mask=value["sides"] as? String ?? value["side"] as? String ?? ""
            sides=Set(mask.split(separator:",").map(String.init))
            idle()
        case "capture":
            guard !active, role=="duplex" || role=="send" else { return }
            guard permittedSession(), !IsSecureEventInputEnabled() else { finish("kvm_locked") }
            guard install(true), let p=CGEvent(source:nil)?.location else { finish("kvm_mac_input") }
            pin=p
            guard CGAssociateMouseAndMouseCursorPosition(0) == .success else { finish("kvm_native_failed") }
            capturing=true; hidden=CGDisplayHideCursor(main) == .success; arm()
        case "apply":
            guard !capturing, role=="duplex" || role=="receive", let id=value["session"] as? String,
                  !id.isEmpty, !ended.contains(id), let events=value["events"] as? [Message], events.count<=520 else { return }
            if received != id {
                if !received.isEmpty { release() }
                guard permittedSession(), !IsSecureEventInputEnabled() else { finish("kvm_locked") }
                guard install(true) else { finish("kvm_mac_input") }
                received=id; lastPoint=CGEvent(source:nil)?.location ?? .zero
                arm()
            }
            last=now()
            for event in events { apply(event) }
        case "pulse": if active { last=now() }
        case "release": release(value["point"] as? Message)
        case "query":
            let d=display
            emit(["event":"query","id":value["id"] as? Int ?? 0,"width":Int(d.width),"height":Int(d.height),
                  "capturing":capturing,"active":active,"held":keys.count+buttons.count,"forwarded_motion_events":forwarded,
                  "local_takeovers":takeovers,"watchdog_exits":timeouts])
        case "quit": finish()
        default: break
        }
    }
    private func input(_ e: Message) { emit(["event":"input","value":e]) }
    private func scroll(_ e: CGEvent) {
        let continuous=e.getIntegerValueField(.scrollWheelEventIsContinuous) != 0
        wheelY += continuous ? e.getDoubleValueField(.scrollWheelEventPointDeltaAxis1)/12 : e.getDoubleValueField(.scrollWheelEventDeltaAxis1)
        wheelX -= continuous ? e.getDoubleValueField(.scrollWheelEventPointDeltaAxis2)/12 : e.getDoubleValueField(.scrollWheelEventDeltaAxis2)
        for horizontal in [true,false] {
            let amount=horizontal ? wheelX : wheelY
            guard amount.isFinite, abs(amount)>=1 else { continue }
            let units=Int(max(-8,min(8,amount)))
            if horizontal { wheelX=amount.truncatingRemainder(dividingBy:1) }
            else { wheelY=amount.truncatingRemainder(dividingBy:1) }
            input(["type":"wheel","axis":horizontal ? "horizontal" : "vertical","value":units])
        }
    }
    func handle(_ type: CGEventType, _ event: CGEvent) -> Unmanaged<CGEvent>? {
        let pass=Unmanaged.passUnretained(event)
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            finish("kvm_input_unavailable")
        }
        if event.getIntegerValueField(.eventSourceUserData)==marker { return pass }
        if !active {
            if type == .mouseMoved { approach(event.location) }
            return pass
        }
        let dx=event.getIntegerValueField(.mouseEventDeltaX)
        let dy=event.getIntegerValueField(.mouseEventDeltaY)
        if !capturing {
            // Physical input has priority. Exclude our own synthetic events above.
            let moving=motion.contains(type)
            if moving {
                if now()-lastMotion>0.18 { travel=0 }
                travel+=hypot(Double(dx),Double(dy)); lastMotion=now()
            }
            if travel>=64 || [.keyDown,.leftMouseDown,.rightMouseDown,.otherMouseDown].contains(type) {
                takeovers+=1; release()
                emit(["event":"local","reason":type == .keyDown ? "keyboard_takeover" : "pointer_takeover"])
            }
            return pass
        }
        if motion.contains(type) {
            if dx != 0 || dy != 0 {
                forwarded+=1; emit(["event":"move","dx":dx,"dy":dy])
            }
        } else if type == .scrollWheel { scroll(event) }
        else if type == .keyDown || type == .keyUp || type == .flagsChanged {
            if IsSecureEventInputEnabled() { finish("kvm_locked") }
            let key=CGKeyCode(truncatingIfNeeded:event.getIntegerValueField(.keyboardEventKeycode))
            guard let scan=scans[key] else { return nil }
            var down=type == .keyDown
            if type == .flagsChanged {
                guard let flag=modifier[key] else { return nil }
                if key==57 {
                    input(["type":"key","code":scan,"down":true])
                    input(["type":"key","code":scan,"down":false])
                    return nil
                }
                down=event.flags.contains(flag) && !physical.contains(key)
            }
            if key==53 {
                if down && !physical.contains(key) {
                    if lastEscape>0 && now()-lastEscape<=0.4 { release(); emit(["event":"exit"]); return nil }
                    escape=now(); lastEscape=escape
                } else if !down { escape=0 }
            }
            if key==12 && down && event.flags.contains([.maskControl,.maskAlternate,.maskShift]) {
                release(); emit(["event":"exit"]); return nil
            }
            if down { physical.insert(key) } else { physical.remove(key) }
            var value: Message=["type":"key","code":scan,"down":down]
            if (71...83).contains(scan) { value["numlock"]=true }
            input(value)
        } else {
            let code=Int(event.getIntegerValueField(.mouseEventButtonNumber))+1
            if (1...3).contains(code) {
                input(["type":"button","code":code,"down":[CGEventType.leftMouseDown,.rightMouseDown,.otherMouseDown].contains(type)])
            }
        }
        return nil
    }
    func run() {
        let grants=permissions()
        guard grants["accessibility"]==true, grants["input"]==true else { finish("kvm_mac_input") }
        guard permittedSession() else { finish("kvm_locked") }
        let workspace=NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
            workspace.addObserver(forName:name,object:nil,queue:.main) { [weak self] _ in self?.finish("kvm_locked") }
        }
        let d=display
        emit(["event":"ready","width":Int(d.width),"height":Int(d.height),"points":true])
        DispatchQueue.global(qos:.userInitiated).async { [self] in
            while let line=readLine(), line.utf8.count<=262144,
                  let msg=try? JSONSerialization.jsonObject(with:Data(line.utf8)) as? Message {
                DispatchQueue.main.sync { self.command(msg) }
            }
            DispatchQueue.main.async { self.finish() }
        }
        RunLoop.main.run()
    }
}

switch CommandLine.arguments.dropFirst().first {
case "run": Adapter().run()
case "permissions": emit(permissions())
case "check":
    // No tap, no cursor access, no TCC request during packaging or CI.
    guard codes.count==scans.count, codes[0x148]==126, codes[0x15b]==55, codes[28]==36,
          normalized(0,1920)==0, normalized(1919,1920)==65535 else { exit(2) }
    emit(["ok":true,"physicalKeys":codes.count])
default: exit(2)
}
