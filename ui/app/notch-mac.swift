// NotchShare · macOS local helper. Reads only bounded display summaries or
// clipboard change counts. No access to identity, tokens, chat or file contents.
import AppKit
import Foundation

func emit(_ value: [String:Any]) {
    guard var bytes = try? JSONSerialization.data(withJSONObject:value) else { return }
    bytes.append(10)
    FileHandle.standardOutput.write(bytes)
}

func watchInput(_ work: @escaping (Data)->Void) {
    DispatchQueue.global(qos:.utility).async {
        while true {
            let chunk=FileHandle.standardInput.availableData
            if chunk.isEmpty { DispatchQueue.main.async { exit(0) };return }
            DispatchQueue.main.async { work(chunk) }
        }
    }
}

final class IslandView: NSView {
    struct Summary: Decodable {
        struct Area: Decodable { let x,y,width,height:CGFloat }
        let text,sub,color,dock,name:String
        let hover,hidden,autoHide,offering:Bool
        let area,position:Area
    }
    var summary:Summary?
    var over=false
    var grab:(point:NSPoint,origin:NSPoint)?
    var moving=false
    var dragMonitor:Any?
    var offering=false
    func watchFiles(_ enabled:Bool){
        if !enabled {
            if let monitor=dragMonitor { NSEvent.removeMonitor(monitor);dragMonitor=nil }
            offering=false;return
        }
        if dragMonitor != nil { return }
        // Inspect declared URL types only while the primary button is dragging.
        // Resolve the paths for a real drop in performDragOperation below.
        dragMonitor=NSEvent.addGlobalMonitorForEvents(matching:[.leftMouseDragged,.leftMouseUp]) { [weak self] event in
            guard let s=self,s.grab==nil else {return}
            let offer=event.type == .leftMouseDragged &&
                (s.offering || NSPasteboard(name:.drag).availableType(from:[.fileURL]) != nil)
            if offer != s.offering {s.offering=offer; emit(["offer":offer])}
        }
    }
    var expanded:Bool { over && (summary?.hover ?? false) }
    var hoverArea:NSTrackingArea?
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let old=hoverArea { removeTrackingArea(old) }
        let next=NSTrackingArea(rect:.zero,options:[.mouseEnteredAndExited,.activeAlways,.inVisibleRect],owner:self,userInfo:nil)
        hoverArea=next
        addTrackingArea(next)
    }
    override func mouseEntered(with event:NSEvent){ over=true;position() }
    override func mouseExited(with event:NSEvent){ over=false;position() }
    override func acceptsFirstMouse(for event:NSEvent?) -> Bool { true }
    override func mouseDown(with event:NSEvent) {
        guard let panel=window else { return }
        grab=(NSEvent.mouseLocation,panel.frame.origin)
        moving=false;emit(["moving":true])
    }
    override func mouseDragged(with event:NSEvent) {
        guard let start=grab,let panel=window else { return }
        let p=NSEvent.mouseLocation,dx=p.x-start.point.x,dy=p.y-start.point.y
        if hypot(dx,dy)>4 {moving=true}
        if moving {panel.setFrameOrigin(NSPoint(x:start.origin.x+dx,y:start.origin.y+dy))}
    }
    override func mouseUp(with event:NSEvent) {
        guard grab != nil else { return }
        mouseDragged(with:event)
        grab=nil
        if moving,let panel=window,let primary=NSScreen.screens.first{
            emit(["moved":["x":panel.frame.minX,"y":primary.frame.maxY-panel.frame.maxY]])
        } else {emit(["moving":false]);emit(["open":true])}
        moving=false
    }
    override func accessibilityPerformPress() -> Bool { emit(["open":true]);return true }
    override func draggingEntered(_ sender:NSDraggingInfo) -> NSDragOperation {
        return sender.draggingPasteboard.canReadObject(forClasses:[NSURL.self], options:[.urlReadingFileURLsOnly:true]) ? .copy : []
    }
    override func performDragOperation(_ sender:NSDraggingInfo) -> Bool {
        guard let files = sender.draggingPasteboard.readObjects(forClasses:[NSURL.self], options:[.urlReadingFileURLsOnly:true]) as? [URL],
              !files.isEmpty && files.count<=64 && files.allSatisfy({$0.isFileURL}) else {return false}
        offering=false;emit(["offer":false])
        emit(["files":files.map{$0.path}]);return true
    }
    func position(){
        guard let v=summary,let parent=window,let primary=NSScreen.screens.first else{return}
        watchFiles(v.autoHide)
        guard grab == nil else {return}
        if v.hidden {over=false;parent.orderOut(nil);return}
        let a=v.area
        let w:CGFloat=212
        let h:CGFloat=expanded ? 66 : 36
        let x=v.position.x
        let top=max(a.y,min(a.y+a.height-h,v.position.y))
        parent.setFrame(NSRect(x:x.rounded(),y:(primary.frame.maxY-top-h).rounded(),width:w,height:h),display:true)
        if !parent.isVisible {parent.orderFrontRegardless()}
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(v.name+", "+v.text)
        needsDisplay=true
    }
    func drawLine(_ text:String, _ y:CGFloat, _ size:CGFloat, _ color:NSColor, _ weight:NSFont.Weight){
        let style=NSMutableParagraphStyle()
        style.alignment = .center
        style.lineBreakMode = .byTruncatingTail
        (text as NSString).draw(in:NSRect(x:13,y:y,width:bounds.width-26,height:20),withAttributes:[.font:NSFont.systemFont(ofSize:size,weight:weight),.foregroundColor:color,.paragraphStyle:style])
    }
    override func draw(_ dirtyRect:NSRect){
        guard let v=summary else {return}
        (v.offering ? NSColor.systemBlue : NSColor(srgbRed:0.062,green:0.082,blue:0.110,alpha:0.99)).setFill()
        NSBezierPath(roundedRect:bounds,xRadius:18,yRadius:18).fill()
        drawLine(v.text,bounds.height-29,12,.white,.semibold)
        let y=bounds.height-18
        NSColor.white.setStroke()
        let desktop=NSBezierPath(roundedRect:NSRect(x:19,y:y-3,width:15,height:10),xRadius:2,yRadius:2)
        desktop.lineWidth=1.3
        desktop.move(to:NSPoint(x:26.5,y:y-3));desktop.line(to:NSPoint(x:26.5,y:y-6))
        desktop.move(to:NSPoint(x:23,y:y-6));desktop.line(to:NSPoint(x:30,y:y-6));desktop.stroke()
        let wave=NSBezierPath()
        let pts:[CGFloat]=[0,0,4,-5,4,-1,1,0,0]
        for (i,p) in pts.enumerated(){
            let point=NSPoint(x:168+CGFloat(i)*3.3,y:y+p)
            if i==0 {wave.move(to:point)}else{wave.line(to:point)}
        }
        (v.color=="#56e8bc" ? NSColor.systemMint : v.color=="#ffbd60" ? NSColor.systemOrange : NSColor.lightGray).setStroke()
        wave.lineWidth=1.5;wave.lineJoinStyle = .round;wave.stroke()
        if expanded {drawLine(v.sub,7,11,.lightGray,.medium)}
    }
}
func island(){
    let application=NSApplication.shared
    application.setActivationPolicy(.accessory)
    let panel=NSPanel(contentRect:NSRect(x:0,y:0,width:212,height:36),styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
    panel.level = .floating
    panel.collectionBehavior=[.canJoinAllSpaces,.fullScreenAuxiliary,.ignoresCycle]
    panel.hidesOnDeactivate=false
    panel.hasShadow=false
    panel.isOpaque=false
    panel.backgroundColor = .clear
    panel.isReleasedWhenClosed=false
    let view=IslandView(frame:panel.contentRect(forFrameRect:panel.frame))
    view.registerForDraggedTypes([.fileURL])
    panel.contentView=view
    var buffer=Data()
    watchInput { chunk in
        buffer.append(chunk)
        if buffer.count>262144 {exit(1)}
        while let end=buffer.firstIndex(of:10){
            let line=Data(buffer[..<end]);buffer.removeSubrange(...end)
            guard let value=try? JSONDecoder().decode(IslandView.Summary.self,from:line) else {continue}
            view.summary=value
            view.position()
        }
    }
    application.run()
}
func clipboardWatch(){
    let clipboard=NSPasteboard.general
    var previous=clipboard.changeCount
    let protected=["org.nspasteboard.ConcealedType","org.nspasteboard.TransientType","org.nspasteboard.AutoGeneratedType","com.agilebits.onepassword"]
    watchInput { _ in }
    emit(["event":"ready"])
    let timer=Timer.scheduledTimer(withTimeInterval:0.55,repeats:true){ _ in
        autoreleasepool {
            let count=clipboard.changeCount
            guard previous != count else{return}
            previous=count
            let types=(clipboard.types ?? []).map{$0.rawValue}
            guard !types.contains(where:{protected.contains($0)}) else{return}
            emit(["event":"changed","source":NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""])
        }
    }
    timer.tolerance=0.12
    RunLoop.current.run()
}
switch CommandLine.arguments.last {
case "island":island()
case "clipboard":clipboardWatch()
case "probe":print("notch-mac-ready")
default:exit(2)
}
