
import AppKit
import Foundation

struct OverlayConfig: Decodable {
    let badge: String
    let title: String
    let subtitle: String
    let cta: String
    let videoTopY: Int
    let videoHeight: Int
    let outputPath: String
}

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: reel_overlay <config.json>\n", stderr)
    exit(1)
}

let cfgPath = CommandLine.arguments[1]
let cfgData = try Data(contentsOf: URL(fileURLWithPath: cfgPath))
let cfg = try JSONDecoder().decode(OverlayConfig.self, from: cfgData)

let width = 1080
let height = 1920

let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: width,
    pixelsHigh: height,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
)!

NSGraphicsContext.saveGraphicsState()
let ctx = NSGraphicsContext(bitmapImageRep: rep)!
NSGraphicsContext.current = ctx
let cg = ctx.cgContext
cg.clear(CGRect(x: 0, y: 0, width: width, height: height))

// AppKit coordinates have y=0 at the bottom
let videoBottomAppKit = CGFloat(height - (cfg.videoTopY + cfg.videoHeight))
let videoTopAppKit = CGFloat(height - cfg.videoTopY)

// Crimson/gold accent divider lines above and below foreground video
cg.setStrokeColor(NSColor(calibratedRed: 0.95, green: 0.25, blue: 0.25, alpha: 0.88).cgColor)
cg.setLineWidth(4)
cg.move(to: CGPoint(x: 0, y: videoBottomAppKit - 2))
cg.addLine(to: CGPoint(x: CGFloat(width), y: videoBottomAppKit - 2))
cg.move(to: CGPoint(x: 0, y: videoTopAppKit + 2))
cg.addLine(to: CGPoint(x: CGFloat(width), y: videoTopAppKit + 2))
cg.strokePath()

func makeShadow(blur: CGFloat = 10, offsetY: CGFloat = -4, alpha: CGFloat = 0.9) -> NSShadow {
    let s = NSShadow()
    s.shadowColor = NSColor(white: 0, alpha: alpha)
    s.shadowBlurRadius = blur
    s.shadowOffset = NSSize(width: 0, height: offsetY)
    return s
}

func khmerFont(size: CGFloat, bold: Bool = true) -> NSFont {
    let candidates = ["Khmer Sangam MN", "Khmer MN", "Noto Sans Khmer", "Helvetica Neue"]
    for name in candidates {
        if let f = NSFont(name: name, size: size) {
            return bold ? NSFontManager.shared.convert(f, toHaveTrait: .boldFontMask) : f
        }
    }
    return bold ? NSFont.boldSystemFont(ofSize: size) : NSFont.systemFont(ofSize: size)
}

func drawCenteredText(_ text: String, y: CGFloat, font: NSFont, color: NSColor, outlineColor: NSColor? = nil, outlineWidth: CGFloat = 0, boxHeight: CGFloat = 140) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return }
    let style = NSMutableParagraphStyle()
    style.alignment = .center
    let rect = CGRect(x: 40, y: y, width: CGFloat(width - 80), height: boxHeight)
    if let oc = outlineColor, outlineWidth > 0 {
        let strokeAttrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .strokeColor: oc,
            .strokeWidth: outlineWidth,
            .paragraphStyle: style,
            .shadow: makeShadow(blur: 14, offsetY: -5, alpha: 0.95)
        ]
        NSAttributedString(string: trimmed, attributes: strokeAttrs).draw(in: rect)
    }
    let fillAttrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: color,
        .paragraphStyle: style,
        .shadow: outlineColor == nil ? makeShadow() : makeShadow(blur: 0, offsetY: 0, alpha: 0)
    ]
    NSAttributedString(string: trimmed, attributes: fillAttrs).draw(in: rect)
}

// 1. Top Pill Badge (clean separation above title)
if !cfg.badge.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    let pillY = min(CGFloat(height - 220), videoTopAppKit + 315)
    let pillRect = CGRect(x: 180, y: pillY, width: 720, height: 68)
    let pillPath = NSBezierPath(roundedRect: pillRect, xRadius: 34, yRadius: 34)
    NSColor(calibratedRed: 0.78, green: 0.08, blue: 0.14, alpha: 0.92).setFill()
    pillPath.fill()
    NSColor(calibratedRed: 1.0, green: 0.82, blue: 0.35, alpha: 0.92).setStroke()
    pillPath.lineWidth = 3
    pillPath.stroke()

    drawCenteredText(
        cfg.badge,
        y: pillY - 80,
        font: khmerFont(size: 34, bold: true),
        color: .white
    )
}

// 2. Main Khmer Hook Title (scaled cleanly so 2 lines never touch subtitle)
if !cfg.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    let len = cfg.title.count
    let titleSize: CGFloat = len > 44 ? 44 : (len > 32 ? 50 : (len > 20 ? 58 : 66))
    let titleY = videoTopAppKit + 82
    drawCenteredText(
        cfg.title,
        y: titleY,
        font: khmerFont(size: titleSize, bold: true),
        color: NSColor(calibratedRed: 1.0, green: 0.90, blue: 0.25, alpha: 1.0),
        outlineColor: .black,
        outlineWidth: 10.0,
        boxHeight: 205
    )
}

// 3. Secondary English / Episode Subtitle right above video (never overlaps title)
if !cfg.subtitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    let subLen = cfg.subtitle.count
    let subSize: CGFloat = subLen > 42 ? 25 : 29
    let subFont = NSFont(name: "Khmer Sangam MN", size: subSize).map {
        NSFontManager.shared.convert($0, toHaveTrait: .boldFontMask)
    } ?? (NSFont(name: "HelveticaNeue-Bold", size: subSize) ?? NSFont.boldSystemFont(ofSize: subSize))
    drawCenteredText(
        cfg.subtitle,
        y: videoTopAppKit - 74,
        font: subFont,
        color: NSColor(white: 0.95, alpha: 0.95),
        outlineColor: .black,
        outlineWidth: 5.0,
        boxHeight: 120
    )
}

// 4. Bottom CTA Pill right below video (safely above Facebook Reels bottom UI)
if !cfg.cta.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    let ctaY = max(440, videoBottomAppKit - 140)
    let ctaPill = CGRect(x: 110, y: ctaY, width: 860, height: 74)
    let ctaPath = NSBezierPath(roundedRect: ctaPill, xRadius: 37, yRadius: 37)
    NSColor(white: 0.0, alpha: 0.65).setFill()
    ctaPath.fill()
    NSColor(calibratedRed: 1.0, green: 0.85, blue: 0.3, alpha: 0.78).setStroke()
    ctaPath.lineWidth = 2.5
    ctaPath.stroke()

    drawCenteredText(
        cfg.cta,
        y: ctaY - 76,
        font: khmerFont(size: 33, bold: true),
        color: .white
    )
}

NSGraphicsContext.restoreGraphicsState()

let pngData = rep.representation(using: .png, properties: [:])!
try pngData.write(to: URL(fileURLWithPath: cfg.outputPath))
