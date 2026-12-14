
import Foundation
import AppKit

struct CueInput: Codable {
    let index: Int
    let startMs: Double
    let endMs: Double
    let text: String
    let subText: String?
}
struct RenderConfig: Codable {
    let width: Int
    let height: Int
    let videoHeight: Int?
    let bottomMarginPx: Double?
    let captionStyle: String?
    let accentColor: String?
    let outDir: String
    let cues: [CueInput]
}

func colorFromHex(_ hex: String?, fallback: NSColor) -> NSColor {
    guard var s = hex?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else {
        return fallback
    }
    if s.hasPrefix("#") { s.removeFirst() }
    guard s.count == 6, let val = UInt64(s, radix: 16) else { return fallback }
    let r = CGFloat((val >> 16) & 0xFF) / 255.0
    let g = CGFloat((val >> 8) & 0xFF) / 255.0
    let b = CGFloat(val & 0xFF) / 255.0
    return NSColor(calibratedRed: r, green: g, blue: b, alpha: 1.0)
}

guard CommandLine.arguments.count > 1 else { exit(1) }
let cfgData = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let cfg = try JSONDecoder().decode(RenderConfig.self, from: cfgData)

let w = cfg.width
let h = cfg.height
let scale = Double(w) / 1280.0
let mainFontSize = CGFloat(max(24.0, 35.0 * scale))
let subFontSize = CGFloat(max(13.0, 18.0 * scale))

func resolveKhmerFont(size: CGFloat) -> NSFont {
    return NSFont(name: "Khmer Sangam MN", size: size)
        ?? NSFont(name: "Noto Sans Khmer", size: size)
        ?? NSFont(name: "Khmer MN", size: size)
        ?? NSFont(name: "Khmer OS Siemreap", size: size)
        ?? NSFont.boldSystemFont(ofSize: size)
}

func makeBitmap() -> (NSBitmapImageRep, NSGraphicsContext) {
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
    )!
    let ctx = NSGraphicsContext(bitmapImageRep: rep)!
    return (rep, ctx)
}

func writePng(bitmap: NSBitmapImageRep, to path: String) {
    if let data = bitmap.representation(using: .png, properties: [:]) {
        try? data.write(to: URL(fileURLWithPath: path))
    }
}

do {
    let (rep, ctx) = makeBitmap()
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = ctx
    NSColor.clear.setFill()
    NSRect(x: 0, y: 0, width: w, height: h).fill()
    NSGraphicsContext.restoreGraphicsState()
    writePng(bitmap: rep, to: (cfg.outDir as NSString).appendingPathComponent("blank.png"))
}

let para = NSMutableParagraphStyle()
para.alignment = .center
para.lineBreakMode = .byWordWrapping
para.lineSpacing = CGFloat(5.0 * scale)

for cue in cfg.cues {
    let (rep, ctx) = makeBitmap()
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = ctx
    NSColor.clear.setFill()
    NSRect(x: 0, y: 0, width: w, height: h).fill()

    let mainText = cue.text.trimmingCharacters(in: .whitespacesAndNewlines)
    if !mainText.isEmpty {
        let maxTextW = CGFloat(w) * 0.86
        let padX = CGFloat(28.0 * scale)
        let padY = CGFloat(14.0 * scale)
        let vidH = Double(cfg.videoHeight ?? (h * 3))
        let bottomMargin = CGFloat(cfg.bottomMarginPx ?? max(22.0 * scale, vidH * 0.032))
        let maxBoxH = max(CGFloat(60.0 * scale), CGFloat(h) - bottomMargin - CGFloat(6.0 * scale))

        var fitScale: CGFloat = 1.0
        var khmerFont = resolveKhmerFont(size: mainFontSize)
        var subFont = NSFont.systemFont(ofSize: subFontSize, weight: .medium)
        var mainRect = NSRect.zero
        var subAttr: NSAttributedString? = nil
        var subRect = NSRect.zero
        var gapY: CGFloat = 0

        for _ in 0..<5 {
            khmerFont = resolveKhmerFont(size: mainFontSize * fitScale)
            subFont = NSFont.systemFont(ofSize: subFontSize * fitScale, weight: .medium)
            let attrMeasure = NSAttributedString(string: mainText, attributes: [
                .font: khmerFont,
                .paragraphStyle: para
            ])
            mainRect = attrMeasure.boundingRect(
                with: NSSize(width: maxTextW, height: CGFloat(h) * 0.9),
                options: [.usesLineFragmentOrigin, .usesFontLeading]
            )

            subAttr = nil
            subRect = NSRect.zero
            if let st = cue.subText?.trimmingCharacters(in: .whitespacesAndNewlines), !st.isEmpty {
                let a = NSAttributedString(string: st, attributes: [
                    .font: subFont,
                    .foregroundColor: NSColor(white: 0.88, alpha: 0.96),
                    .paragraphStyle: para
                ])
                subAttr = a
                subRect = a.boundingRect(
                    with: NSSize(width: maxTextW, height: CGFloat(h) * 0.4),
                    options: [.usesLineFragmentOrigin, .usesFontLeading]
                )
            }

            gapY = subAttr != nil ? CGFloat(5.0 * scale) : 0
            let neededH = mainRect.height + (subAttr != nil ? subRect.height + gapY : 0) + padY * 2 + CGFloat(8.0 * scale)
            if neededH <= maxBoxH || fitScale <= 0.68 {
                break
            }
            fitScale = max(0.68, fitScale * (maxBoxH / neededH) * 0.96)
        }

        let boxW = min(CGFloat(w) - CGFloat(20.0 * scale), max(mainRect.width, subRect.width) + padX * 2)
        let contentH = mainRect.height + (subAttr != nil ? subRect.height + gapY : 0)
        let boxH = min(maxBoxH, contentH + padY * 2 + CGFloat(6.0 * scale))
        let boxX = (CGFloat(w) - boxW) / 2.0
        let boxY = bottomMargin

        let styleId = (cfg.captionStyle ?? "bold").lowercased()
        let accent = colorFromHex(cfg.accentColor, fallback: NSColor(calibratedRed: 0.99, green: 0.83, blue: 0.30, alpha: 1.0))

        let bgPath = NSBezierPath(
            roundedRect: NSRect(x: boxX, y: boxY, width: boxW, height: boxH),
            xRadius: CGFloat(14.0 * scale),
            yRadius: CGFloat(14.0 * scale)
        )
        if styleId == "box" {
            accent.withAlphaComponent(0.95).setFill()
            bgPath.fill()
        } else if styleId == "clean" || styleId == "editorial" || styleId == "highlight" {
            // No solid pill background for clean/editorial/highlight presets
        } else {
            NSColor(calibratedRed: 0.0, green: 0.0, blue: 0.0, alpha: styleId == "subtitle" ? 0.78 : 0.82).setFill()
            bgPath.fill()
            NSColor(white: 1.0, alpha: 0.12).setStroke()
            bgPath.lineWidth = CGFloat(1.0 * scale)
            bgPath.stroke()
        }

        let mainDrawY = boxY + padY + (subAttr != nil ? subRect.height + gapY : 0)
        let drawBox = NSRect(x: boxX + padX, y: mainDrawY, width: boxW - padX * 2, height: mainRect.height + CGFloat(10.0 * scale))

        let textColor: NSColor = {
            if styleId == "box" { return NSColor(calibratedRed: 0.04, green: 0.04, blue: 0.06, alpha: 1.0) }
            if styleId == "clean" || styleId == "subtitle" || styleId == "editorial" { return NSColor.white }
            return accent
        }()

        let usedFont: NSFont = styleId == "editorial"
            ? (NSFont(name: "Georgia-Italic", size: mainFontSize * fitScale) ?? khmerFont)
            : khmerFont

        if styleId != "box" {
            let strokePass = NSAttributedString(string: mainText, attributes: [
                .font: usedFont,
                .foregroundColor: NSColor.black,
                .strokeColor: NSColor.black,
                .strokeWidth: NSNumber(value: styleId == "highlight" ? 6.0 : 4.0),
                .paragraphStyle: para
            ])
            strokePass.draw(with: drawBox, options: [.usesLineFragmentOrigin, .usesFontLeading])
        }
        let fillPass = NSAttributedString(string: mainText, attributes: [
            .font: usedFont,
            .foregroundColor: textColor,
            .paragraphStyle: para
        ])
        fillPass.draw(with: drawBox, options: [.usesLineFragmentOrigin, .usesFontLeading])

        if let sa = subAttr {
            sa.draw(
                with: NSRect(x: boxX + padX, y: boxY + padY - 2, width: boxW - padX * 2, height: subRect.height + 6),
                options: [.usesLineFragmentOrigin, .usesFontLeading]
            )
        }
    }

    NSGraphicsContext.restoreGraphicsState()
    let name = String(format: "cue_%05d.png", cue.index)
    writePng(bitmap: rep, to: (cfg.outDir as NSString).appendingPathComponent(name))
}
