// nexus-ocr: on-device text recognition for picture clips (clips contract § "Text in pictures",
// roadmap step 7.5, measured in spike 0.11 with scripts/ocr-probe.swift). Built at release time,
// never on the person's machine:
//
//   swiftc -O scripts/nexus-ocr.swift -o dist/nexus-ocr
//
//   nexus-ocr recognize      reads one picture from stdin, prints {"v":1,"lines":[...]} on one line
//
// Vision's accurate level with language correction off (the spike: fast misses random tokens,
// correction turns 0 into @). Exit 0 with the lines; anything else (not a picture, too large,
// Vision failing, more lines or a longer line than the CLI checks) exits non-zero and prints
// nothing on stdout, which the CLI reads as "not checked". Nothing is dropped or cut silently.
// Only the first frame of a multi-frame picture is read.
import CoreGraphics
import Foundation
import ImageIO
import Vision

/// The store keeps no file over 50 MB; more on stdin is not a clip.
let maxInputBytes = 64 * 1024 * 1024
/// A picture with more pixels than this would take Vision too much memory to decode (a decompression bomb).
let maxPixels = 80_000_000
let maxLines = 2000
let maxLineChars = 4096

func fail(_ msg: String, _ code: Int32) -> Never {
  FileHandle.standardError.write(Data((msg + "\n").utf8))
  exit(code)
}

func readStdin() -> Data {
  var data = Data()
  let input = FileHandle.standardInput
  while true {
    let chunk = input.readData(ofLength: 1 << 20)
    if chunk.isEmpty { break }
    data.append(chunk)
    if data.count > maxInputBytes { fail("input over \(maxInputBytes) bytes", 3) }
  }
  return data
}

func recognize() {
  let data = readStdin()
  guard let src = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(src) > 0 else { fail("not a picture", 4) }
  guard let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
        let w = props[kCGImagePropertyPixelWidth] as? Int, let h = props[kCGImagePropertyPixelHeight] as? Int,
        w > 0, h > 0 else { fail("no picture size", 4) }
  if w.multipliedReportingOverflow(by: h).overflow || w * h > maxPixels { fail("picture over \(maxPixels) pixels", 5) }
  guard let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fail("cannot decode", 4) }
  let req = VNRecognizeTextRequest()
  req.recognitionLevel = .accurate
  req.usesLanguageCorrection = false
  do { try VNImageRequestHandler(cgImage: img, options: [:]).perform([req]) } catch { fail("vision: \(error)", 6) }
  let results = req.results ?? []
  if results.count > maxLines { fail("more than \(maxLines) lines", 7) }
  let lines = results.compactMap { $0.topCandidates(1).first?.string }
  // UTF-16 units, as the CLI counts a JavaScript string's length.
  if lines.contains(where: { $0.utf16.count > maxLineChars }) { fail("a line over \(maxLineChars) characters", 7) }
  guard let out = try? JSONSerialization.data(withJSONObject: ["v": 1, "lines": lines], options: []) else { fail("json", 6) }
  FileHandle.standardOutput.write(out)
  FileHandle.standardOutput.write(Data("\n".utf8))
}

let argv = Array(CommandLine.arguments.dropFirst())
if argv == ["recognize"] { recognize() } else { fail("usage: nexus-ocr recognize < picture", 2) }
