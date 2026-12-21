
import Foundation
import Vision
import AppKit

var args = Array(CommandLine.arguments.dropFirst())
var customLangs: [String] = []
if let first = args.first, first.hasPrefix("--langs=") {
    customLangs = String(first.dropFirst("--langs=".count)).split(separator: ",").map { String($0) }
    args.removeFirst()
}
if args.isEmpty { exit(0) }

let probeReq = VNRecognizeTextRequest()
probeReq.recognitionLevel = .accurate
let supported = Set((try? probeReq.supportedRecognitionLanguages()) ?? ["en-US"])
let defaultOrder = ["zh-Hans", "zh-Hant", "ja-JP", "ko-KR", "th-TH", "vi-VT", "en-US"]
let rawLangs = customLangs.isEmpty ? defaultOrder : customLangs
let chosenLangs = rawLangs.filter { supported.contains($0) }
let finalLangs = chosenLangs.isEmpty ? ["en-US"] : chosenLangs

let lock = NSLock()
var outputs = Array(repeating: "", count: args.count)
let queue = OperationQueue()
queue.maxConcurrentOperationCount = 4

for (idx, filePath) in args.enumerated() {
    queue.addOperation {
        guard let img = NSImage(contentsOfFile: filePath),
              let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            return
        }
        let req = VNRecognizeTextRequest()
        req.recognitionLevel = .accurate
        req.recognitionLanguages = finalLangs
        req.usesLanguageCorrection = true
        let handler = VNImageRequestHandler(cgImage: cg, options: [:])
        try? handler.perform([req])
        // In a subtitle strip, a QR card or opening/ending credits can sit on the left/right edges.
        // Preserve centered lines, horizontally adjacent same-row fragments, and drop separate-row
        // English bilingual lines when a Chinese (Han) subtitle is present on the same frame.
        let boxes = req.results ?? []
        let countHan: (String) -> Int = { s in
            s.unicodeScalars.filter { (0x4E00...0x9FFF).contains($0.value) || (0x3400...0x4DBF).contains($0.value) }.count
        }
        let countLatin: (String) -> Int = { s in
            s.unicodeScalars.filter { (0x41...0x5A).contains($0.value) || (0x61...0x7A).contains($0.value) }.count
        }
        let hasHan: (String) -> Bool = { countHan($0) > 0 }
        let hasLatin: (String) -> Bool = { countLatin($0) > 0 }
        let isBilingualEnglishRow: (String) -> Bool = { s in
            let l = countLatin(s)
            let h = countHan(s)
            return l > 0 && (h == 0 || l >= 8)
        }
        let isCentered: (CGRect) -> Bool = { b in
            abs(b.midX - 0.5) < 0.22 || (b.minX < 0.55 && b.maxX > 0.45)
        }
        var centerIndices = boxes.enumerated().filter { isCentered($0.element.boundingBox) }.map { $0.offset }
        let centerPureHanBoxes = centerIndices.map { boxes[$0] }.filter {
            let s = $0.topCandidates(1).first?.string ?? ""
            return hasHan(s) && !isBilingualEnglishRow(s)
        }
        if !centerPureHanBoxes.isEmpty {
            // Drop separate-row English bilingual lines (even if a side credit glyph merged into the English box)
            // BEFORE expanding to side boxes, so upper-row side credits are never pulled in.
            centerIndices = centerIndices.filter { idx in
                let obs = boxes[idx]
                let s = obs.topCandidates(1).first?.string ?? ""
                if !isBilingualEnglishRow(s) { return true }
                let b = obs.boundingBox
                let separateRow = centerPureHanBoxes.allSatisfy { hb in
                    abs(b.midY - hb.boundingBox.midY) > min(b.height, hb.boundingBox.height) * 0.45
                }
                return !separateRow
            }
        }
        let centerHeight = centerIndices.map { boxes[$0].boundingBox.height }.max() ?? 0
        var keptIndices = Set<Int>(centerIndices)
        if keptIndices.isEmpty {
            for (i, obs) in boxes.enumerated() {
                let b = obs.boundingBox
                if b.width >= 0.35 && !(b.maxY >= 0.95 && b.midY > 0.60) {
                    keptIndices.insert(i)
                }
            }
        } else {
            var changed = true
            while changed {
                changed = false
                for (i, obs) in boxes.enumerated() where !keptIndices.contains(i) {
                    let b = obs.boundingBox
                    if b.height < max(0.095, centerHeight * 0.7) { continue }
                    // Skip vertical credit blocks clipped by the top edge of the subtitle strip
                    if b.maxY >= 0.95 && b.midY > 0.60 { continue }
                    let adjacent = keptIndices.contains { ki in
                        let c = boxes[ki].boundingBox
                        let sameRow = abs(b.midY - c.midY) < max(b.height, c.height) * 0.55
                        let horizClose = b.maxX >= c.minX - 0.08 && b.minX <= c.maxX + 0.08
                        return sameRow && horizClose
                    }
                    if adjacent {
                        keptIndices.insert(i)
                        changed = true
                    }
                }
            }
        }
        var kept = boxes.enumerated().filter { keptIndices.contains($0.offset) }.map { $0.element }
        let pureHanBoxes = kept.filter {
            let s = $0.topCandidates(1).first?.string ?? ""
            return hasHan(s) && !isBilingualEnglishRow(s)
        }
        if !pureHanBoxes.isEmpty {
            kept = kept.filter { obs in
                let s = obs.topCandidates(1).first?.string ?? ""
                if !isBilingualEnglishRow(s) { return true }
                let b = obs.boundingBox
                let separateRow = pureHanBoxes.allSatisfy { hb in
                    abs(b.midY - hb.boundingBox.midY) > min(b.height, hb.boundingBox.height) * 0.45
                }
                return !separateRow
            }
        }
        let lines = kept.compactMap { $0.topCandidates(1).first?.string }
        let text = lines.joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        lock.lock()
        outputs[idx] = text
        lock.unlock()
    }
}
queue.waitUntilAllOperationsAreFinished()
for (idx, filePath) in args.enumerated() {
    print("\(filePath)\t\(outputs[idx])")
}
