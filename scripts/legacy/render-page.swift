// Renders one page of a PDF to PNG using macOS PDFKit.
// Usage: render-page <in.pdf> <out.png> <pageIndex 0-based> <maxSide px>
// Prints "pages=<n>" so callers know how many pages the PDF has.
import AppKit
import PDFKit

let a = CommandLine.arguments
guard a.count == 5, let doc = PDFDocument(url: URL(fileURLWithPath: a[1])) else {
    FileHandle.standardError.write("usage: render-page in.pdf out.png pageIndex maxSide\n".data(using: .utf8)!)
    exit(2)
}
print("pages=\(doc.pageCount)")
let idx = Int(a[3]) ?? 0
guard idx < doc.pageCount, let page = doc.page(at: idx) else { exit(3) }

let box = page.bounds(for: .mediaBox)
let maxSide = CGFloat(Double(a[4]) ?? 1200)
let scale = maxSide / max(box.width, box.height)
let w = Int(box.width * scale), h = Int(box.height * scale)

guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                          space: CGColorSpaceCreateDeviceRGB(),
                          bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { exit(4) }
ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
ctx.scaleBy(x: scale, y: scale)
ctx.translateBy(x: -box.origin.x, y: -box.origin.y)
page.draw(with: .mediaBox, to: ctx)

guard let img = ctx.makeImage(),
      let png = NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:]) else { exit(5) }
try! png.write(to: URL(fileURLWithPath: a[2]))
