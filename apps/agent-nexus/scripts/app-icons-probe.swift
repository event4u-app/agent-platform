// Spike 0.16 helper: reads application bundle paths (one per line on stdin), renders each
// icon through NSWorkspace into 32x32 and 64x64 bitmaps in memory, and prints timings
// as JSON. Writes nothing to disk. Names and paths are never printed.
import AppKit
import Foundation

func now() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1e6 }
func pct(_ a: [Double], _ p: Double) -> Double {
  if a.isEmpty { return 0 }
  let s = a.sorted()
  return s[min(s.count - 1, Int(p * Double(s.count)))]
}

let paths = (String(data: FileHandle.standardInput.readDataToEndOfFile(), encoding: .utf8) ?? "")
  .split(separator: "\n").map(String.init)

func render(_ img: NSImage, _ side: Int) -> Int {
  guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side, bitsPerSample: 8,
    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 0, bitsPerPixel: 0) else { return 0 }
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  img.draw(in: NSRect(x: 0, y: 0, width: side, height: side))
  NSGraphicsContext.restoreGraphicsState()
  return rep.bitmapData != nil ? 1 : 0
}

func pass(_ sizes: [Int]) -> (total: Double, per: [Double]) {
  var per: [Double] = []
  let t0 = now()
  for p in paths {
    let a = now()
    let img = NSWorkspace.shared.icon(forFile: p)
    for s in sizes { _ = render(img, s) }
    per.append(now() - a)
  }
  return (now() - t0, per)
}

// Icon path only: Info.plist CFBundleIconFile resolve, no decode.
func plistOnly() -> (total: Double, per: [Double], found: Int) {
  var per: [Double] = []
  var found = 0
  let t0 = now()
  for p in paths {
    let a = now()
    if let b = Bundle(path: p), let name = b.object(forInfoDictionaryKey: "CFBundleIconFile") as? String {
      let n = (name as NSString).deletingPathExtension
      if b.path(forResource: n, ofType: "icns") != nil { found += 1 }
    }
    per.append(now() - a)
  }
  return (now() - t0, per, found)
}

let mode = CommandLine.arguments.dropFirst().first ?? "icons"
if mode == "ten" {
  // Cold, first thing in this process: only the first 10 rows' icons at 32x32.
  let t0 = now()
  for p in paths.prefix(10) { let i = NSWorkspace.shared.icon(forFile: p); _ = render(i, 32) }
  print("{\"mode\":\"ten\",\"tenColdMs\":\(now() - t0)}")
} else if mode == "plist" {
  let r = plistOnly()
  print("{\"mode\":\"plist\",\"count\":\(paths.count),\"found\":\(r.found),\"totalMs\":\(r.total),\"medianMs\":\(pct(r.per, 0.5)),\"p90Ms\":\(pct(r.per, 0.9))}")
} else {
  let first = pass([32, 64])      // cold in this process
  let second = pass([32, 64])     // warm: same process, second pass
  let visible = Array(paths.prefix(10))
  let t0 = now()
  for p in visible { let i = NSWorkspace.shared.icon(forFile: p); _ = render(i, 32) }
  let ten = now() - t0
  print("{\"mode\":\"icons\",\"count\":\(paths.count),\"firstPassMs\":\(first.total),\"firstMedianMs\":\(pct(first.per, 0.5)),\"firstP90Ms\":\(pct(first.per, 0.9)),\"secondPassMs\":\(second.total),\"secondMedianMs\":\(pct(second.per, 0.5)),\"secondP90Ms\":\(pct(second.per, 0.9)),\"tenVisibleWarmMs\":\(ten)}")
}
