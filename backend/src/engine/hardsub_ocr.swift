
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
        let lines = (req.results ?? []).compactMap { $0.topCandidates(1).first?.string }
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
