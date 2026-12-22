// From repo root: swift assets/icon.swift && iconutil -c icns target/MaxReader.iconset -o assets/MaxReader.icns
import AppKit

let folder = URL(fileURLWithPath: "target/MaxReader.iconset")
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
func color(_ hex: Int) -> NSColor {
    NSColor(srgbRed: CGFloat(hex >> 16)/255, green: CGFloat((hex >> 8)&255)/255,
            blue: CGFloat(hex&255)/255, alpha: 1)
}
func draw(_ size: Int) throws -> Data {
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    let graphics = NSGraphicsContext(bitmapImageRep: bitmap)!
    NSGraphicsContext.current = graphics
    let ctx = graphics.cgContext
    let scale = CGFloat(size)/1024
    ctx.scaleBy(x: scale, y: scale)
    let tile = NSBezierPath(roundedRect: NSRect(x: 100,y: 100,width: 824,height: 824), xRadius: 185,yRadius: 185)
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0,height: -13*scale), blur: 23*scale, color: NSColor.black.withAlphaComponent(0.36).cgColor)
    color(0x052336).setFill(); tile.fill()
    ctx.restoreGState()
    tile.addClip()
    NSGradient(starting: color(0x073349), ending: color(0x108785))!.draw(in: tile, angle: 78)
    color(0xffb67e).setFill()
    NSBezierPath(ovalIn: NSRect(x: 586,y: 630,width: 132,height: 132)).fill()
    // Rolling sea behind the page edges.
    for (height, ink): (CGFloat, Int) in [(496,0x075265),(416,0x06394d),(330,0x05283d)] {
        let sea = NSBezierPath()
        sea.move(to: NSPoint(x: 80,y: height))
        sea.curve(to: NSPoint(x: 944,y: height), controlPoint1: NSPoint(x: 355,y: height+148), controlPoint2: NSPoint(x: 700,y: height-141))
        sea.line(to: NSPoint(x: 944,y: 80)); sea.line(to: NSPoint(x: 80,y: 80)); sea.close()
        color(ink).setFill(); sea.fill()
    }
    let mint = color(0xd3ffe9)
    mint.setStroke(); mint.setFill()
    for side: CGFloat in [-1,1] {
        ctx.saveGState(); ctx.translateBy(x: 512,y: 0); ctx.scaleBy(x: side,y: 1)
        let page = NSBezierPath()
        page.move(to: NSPoint(x: 21,y: 327))
        page.curve(to: NSPoint(x: 235,y: 401), controlPoint1: NSPoint(x: 90,y: 377), controlPoint2: NSPoint(x: 148,y: 398))
        page.line(to: NSPoint(x: 235,y: 598))
        page.curve(to: NSPoint(x: 21,y: 524), controlPoint1: NSPoint(x: 148,y: 595), controlPoint2: NSPoint(x: 90,y: 574))
        page.close(); page.lineJoinStyle = .round; page.lineWidth = 9; page.fill(); page.stroke()
        let cover = NSBezierPath()
        cover.move(to: NSPoint(x: 0,y: 261))
        cover.curve(to: NSPoint(x: 295,y: 342), controlPoint1: NSPoint(x: 118,y: 328), controlPoint2: NSPoint(x: 189,y: 342))
        cover.line(to: NSPoint(x: 295,y: 538)); cover.lineCapStyle = .round; cover.lineJoinStyle = .round; cover.lineWidth = 33; cover.stroke()
        ctx.restoreGState()
    }
    for (i,h) in [52,118,188,100,152,72,42].enumerated() {
        let bar = NSRect(x: 310+i*39,y: 707-h/2,width: 24,height: h)
        NSBezierPath(roundedRect: bar,xRadius: 12,yRadius: 12).fill()
    }
    NSColor.white.withAlphaComponent(0.19).setStroke(); tile.lineWidth = 7; tile.stroke()
    return bitmap.representation(using: .png, properties: [:])!
}
for points in [16,32,128,256,512] {
    for scale in [1,2] {
        let suffix = scale == 1 ? "" : "@2x"
        try draw(points*scale).write(to: folder.appendingPathComponent("icon_\(points)x\(points)\(suffix).png"))
    }
}
