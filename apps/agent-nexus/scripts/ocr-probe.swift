// Spike 0.11 helper (road-to-one-bar-for-launch-copy-drop-and-shot): on-device text
// recognition from the shell with Vision. Driven by scripts/measure-ocr.mjs; non-interactive.
//
//   ocr-probe gen <dir>                       render synthetic test images + manifest.json into <dir>
//   ocr-probe ocr <image> [--level fast|accurate] [--correct on|off] [--runs N]
//                                             recognize text, print JSON with text and timings
//
// Every image is drawn here from fake data; nothing reads the person's screen or files.
import CoreGraphics
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

func fail(_ msg: String) -> Never {
  FileHandle.standardError.write(Data((msg + "\n").utf8))
  exit(2)
}

func jsonString(_ obj: Any) -> String {
  let data = try! JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
  return String(data: data, encoding: .utf8)!
}

// MARK: generation

struct SplitMix {
  var s: UInt64
  mutating func next() -> UInt64 {
    s &+= 0x9E37_79B9_7F4A_7C15
    var z = s
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    return z ^ (z >> 31)
  }
}

func randomString(_ rng: inout SplitMix, _ alphabet: String, _ n: Int) -> String {
  let chars = Array(alphabet)
  return String((0..<n).map { _ in chars[Int(rng.next() % UInt64(chars.count))] })
}

func render(width: Int, height: Int, lines: [(String, String, CGFloat)], path: String) {
  // lines: (text, font name, point size); drawn top-down on a dark or light background.
  let cs = CGColorSpaceCreateDeviceRGB()
  guard let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                            space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { fail("context") }
  ctx.setFillColor(CGColor(red: 0.08, green: 0.09, blue: 0.11, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
  var y = CGFloat(height) - 20
  for (text, fontName, size) in lines {
    let font = CTFontCreateWithName(fontName as CFString, size, nil)
    let attrs: [NSAttributedString.Key: Any] = [
      NSAttributedString.Key(kCTFontAttributeName as String): font,
      NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(red: 0.92, green: 0.93, blue: 0.95, alpha: 1),
    ]
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attrs))
    y -= size * 1.5
    if y < 0 { break }
    ctx.textPosition = CGPoint(x: 24, y: y)
    CTLineDraw(line, ctx)
  }
  writePNG(ctx.makeImage()!, path)
}

func writePNG(_ img: CGImage, _ path: String) {
  let url = URL(fileURLWithPath: path) as CFURL
  guard let dest = CGImageDestinationCreateWithURL(url, UTType.png.identifier as CFString, 1, nil) else { fail("png dest") }
  CGImageDestinationAddImage(dest, img, nil)
  if !CGImageDestinationFinalize(dest) { fail("png write") }
}

func generate(_ dir: String) {
  var rng = SplitMix(s: 0x11)
  let alnum = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
  let ghp = "ghp_" + randomString(&rng, alnum, 36)
  let akia = "AKIA" + randomString(&rng, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", 16)
  let ghp2 = "ghp_" + randomString(&rng, alnum, 36)
  let akia2 = "AKIA" + randomString(&rng, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", 16)
  func terminal(_ scale: CGFloat, _ g: String, _ a: String) -> [(String, String, CGFloat)] {
    let m = "Menlo-Regular"
    return [
      ("$ git push origin main", m, 18 * scale),
      ("Enumerating objects: 42, done.", m, 18 * scale),
      ("remote: Resolving deltas: 100% (17/17), completed with 6 local objects.", m, 18 * scale),
      ("$ export GITHUB_TOKEN=\(g)", m, 18 * scale),
      ("$ export AWS_ACCESS_KEY_ID=\(a)", m, 18 * scale),
      ("$ npm run build && node dist/index.js clip list --json", m, 18 * scale),
      ("build ok in 2.4 s, 0 warnings", m, 18 * scale),
    ]
  }
  let dm = "Menlo-Regular"
  render(width: 1440, height: 900, lines: terminal(1, ghp, akia), path: dir + "/screen-1440x900.png")
  render(width: 2880, height: 1800, lines: terminal(2, ghp2, akia2), path: dir + "/screen-2880x1800.png")
  render(width: 400, height: 120, lines: [("token:", dm, 14), (ghp, dm, 14)], path: dir + "/crop-400x120.png")
  render(width: 1440, height: 900, lines: [
    ("Settings > Developer settings > Personal access tokens", "HelveticaNeue", 22),
    ("Your new personal access token", "HelveticaNeue-Bold", 22),
    (ghp2, "HelveticaNeue", 20),
    ("Access key ID", "HelveticaNeue", 20),
    (akia, "HelveticaNeue", 20),
    ("Make sure to copy it now; you will not be able to see it again.", "HelveticaNeue", 16),
  ], path: dir + "/proportional-1440x900.png")
  render(width: 1440, height: 900, lines: [], path: dir + "/notext-1440x900.png")
  let manifest: [String: Any] = [
    "images": [
      ["file": "screen-1440x900.png", "tokens": [ghp, akia]],
      ["file": "screen-2880x1800.png", "tokens": [ghp2, akia2]],
      ["file": "crop-400x120.png", "tokens": [ghp]],
      ["file": "proportional-1440x900.png", "tokens": [ghp2, akia]],
      ["file": "notext-1440x900.png", "tokens": [String]()],
    ]
  ]
  try! jsonString(manifest).write(toFile: dir + "/manifest.json", atomically: true, encoding: .utf8)
  print(jsonString(["generated": 5]))
}

// MARK: recognition

func now() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1e6 }

func recognize(_ path: String, accurate: Bool, correct: Bool) -> (lines: [String], ms: Double, loadMs: Double) {
  let t0 = now()
  guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
        let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fail("cannot read image") }
  let t1 = now()
  let req = VNRecognizeTextRequest()
  req.recognitionLevel = accurate ? .accurate : .fast
  req.usesLanguageCorrection = correct
  let handler = VNImageRequestHandler(cgImage: img, options: [:])
  do { try handler.perform([req]) } catch { fail("vision: \(error)") }
  let t2 = now()
  let lines = (req.results ?? []).compactMap { $0.topCandidates(1).first?.string }
  return (lines, t2 - t1, t1 - t0)
}

func ocr(_ args: [String]) {
  guard let path = args.first else { fail("usage: ocr <image>") }
  var accurate = false, correct = false, runs = 1
  var i = 1
  while i < args.count {
    switch args[i] {
    case "--level": accurate = args[i + 1] == "accurate"; i += 2
    case "--correct": correct = args[i + 1] == "on"; i += 2
    case "--runs": runs = Int(args[i + 1]) ?? 1; i += 2
    default: fail("unknown flag \(args[i])")
    }
  }
  let started = now()
  var times: [Double] = []
  var last: (lines: [String], ms: Double, loadMs: Double) = ([], 0, 0)
  for _ in 0..<runs {
    last = recognize(path, accurate: accurate, correct: correct)
    times.append(last.ms)
  }
  print(jsonString([
    "level": accurate ? "accurate" : "fast", "correction": correct, "runs": runs,
    "recognizeMs": times, "loadMs": last.loadMs, "totalInProcessMs": now() - started,
    "text": last.lines.joined(separator: "\n"),
  ]))
}

let argv = Array(CommandLine.arguments.dropFirst())
switch argv.first {
case "gen": guard argv.count > 1 else { fail("usage: gen <dir>") }; generate(argv[1])
case "ocr": ocr(Array(argv.dropFirst()))
default: fail("usage: ocr-probe gen <dir> | ocr <image> [--level fast|accurate] [--correct on|off] [--runs N]")
}
