// Draws the app icon (the round share button with its rounded-square centre) for macOS and Android.
// Usage: swift make-icon.swift <out-dir>
import AppKit

let out = URL(fileURLWithPath: CommandLine.arguments[1])
let fm = FileManager.default

func color(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
            blue: CGFloat(hex & 0xff) / 255, alpha: alpha)
}

func circle(_ c: CGContext, _ x: CGFloat, _ y: CGFloat, _ r: CGFloat) {
    c.addEllipse(in: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
}

// The artwork on a 1024 grid (origin bottom-left), centred at 512,512.
func button(_ c: CGContext) {
    c.setStrokeColor(color(0xffffff, 0.16)); c.setLineWidth(18)
    circle(c, 512, 512, 372); c.strokePath()
    c.setStrokeColor(color(0xffffff, 0.34)); c.setLineWidth(20)
    circle(c, 512, 512, 304); c.strokePath()
    c.setFillColor(color(0x1d4a94)); circle(c, 512, 478, 236); c.fillPath()     // 3D base
    c.setFillColor(color(0xfffefb)); circle(c, 512, 512, 236); c.fillPath()     // face
    let square = CGRect(x: 512 - 92, y: 512 - 92, width: 184, height: 184)
    c.setFillColor(color(0x1f7a4d))
    c.addPath(CGPath(roundedRect: square.offsetBy(dx: 0, dy: -12), cornerWidth: 48, cornerHeight: 48, transform: nil))
    c.fillPath()
    c.setFillColor(color(0x2fa66a))
    c.addPath(CGPath(roundedRect: square, cornerWidth: 48, cornerHeight: 48, transform: nil))
    c.fillPath()
}

func background(_ c: CGContext) {
    c.setFillColor(color(0x3478e5)); c.fill(CGRect(x: 0, y: 0, width: 1024, height: 1024))
    c.setFillColor(color(0xffffff, 0.09)); circle(c, 190, 870, 390); c.fillPath()
    c.setFillColor(color(0x2fa66a, 0.30)); circle(c, 930, 170, 330); c.fillPath()
}

func png(_ size: Int, _ path: String, _ draw: (CGContext) -> Void) {
    let c = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                      space: CGColorSpace(name: CGColorSpace.sRGB)!,
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    c.scaleBy(x: CGFloat(size) / 1024, y: CGFloat(size) / 1024)
    draw(c)
    let url = out.appendingPathComponent(path)
    try! fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try! NSBitmapImageRep(cgImage: c.makeImage()!).representation(using: .png, properties: [:])!.write(to: url)
}

// macOS: rounded tile with the standard margin around it.
func macIcon(_ c: CGContext) {
    let tile = CGPath(roundedRect: CGRect(x: 100, y: 100, width: 824, height: 824), cornerWidth: 186, cornerHeight: 186, transform: nil)
    c.saveGState()
    c.addPath(tile); c.clip()
    c.translateBy(x: 100, y: 100); c.scaleBy(x: 824.0 / 1024, y: 824.0 / 1024)
    background(c); button(c)
    c.restoreGState()
}
for base in [16, 32, 128, 256, 512] {
    png(base, "AppIcon.iconset/icon_\(base)x\(base).png", macIcon)
    png(base * 2, "AppIcon.iconset/icon_\(base)x\(base)@2x.png", macIcon)
}

// Android adaptive icon: 108dp layers, artwork kept inside the 66dp safe zone.
// Legacy icon (Android 7): a plain rounded tile.
for (density, scale) in [("mdpi", 1.0), ("hdpi", 1.5), ("xhdpi", 2.0), ("xxhdpi", 3.0), ("xxxhdpi", 4.0)] {
    let layer = Int(108 * scale)
    png(layer, "android/mipmap-\(density)/ic_background.png", background)
    png(layer, "android/mipmap-\(density)/ic_foreground.png") { c in
        c.translateBy(x: 512, y: 512); c.scaleBy(x: 0.80, y: 0.80); c.translateBy(x: -512, y: -512)
        button(c)
    }
    png(Int(48 * scale), "android/mipmap-\(density)/ic_launcher.png") { c in
        c.addPath(CGPath(roundedRect: CGRect(x: 40, y: 40, width: 944, height: 944), cornerWidth: 220, cornerHeight: 220, transform: nil))
        c.clip()
        background(c); button(c)
    }
}
png(1024, "icon-1024.png", macIcon)
