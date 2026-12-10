import Foundation
import AppKit
import CoreText
import PDFKit

// 文档工具仅处理连接器传入的会议文件，不接受网络内容或执行文档脚本。
enum DocumentError: Error { case invalid(String) }

// 读取UTF8正文，限制大小，避免异常文档占用过多内存。
func readText(_ path: String) throws -> String {
    let data = try Data(contentsOf: URL(fileURLWithPath: path))
    guard data.count <= 500_000, let text = String(data: data, encoding: .utf8) else {
        throw DocumentError.invalid("文档正文过大或不是 UTF-8")
    }
    return text
}

// 将Markdown的标题与正文转为带中文字体回退的排版文本。
func styledText(_ value: String) -> NSAttributedString {
    let result = NSMutableAttributedString()
    for line in value.components(separatedBy: "\n") {
        let heading = line.hasPrefix("# ") || line.hasPrefix("## ") || line.hasPrefix("### ")
        let content = heading ? String(line.drop(while: { $0 == "#" || $0 == " " })) : line
        let style = NSMutableParagraphStyle()
        style.lineSpacing = 5
        style.paragraphSpacing = heading ? 12 : 6
        let font = heading ? NSFont.boldSystemFont(ofSize: line.hasPrefix("# ") ? 23 : 16) : NSFont.systemFont(ofSize: 11)
        result.append(NSAttributedString(string: content + "\n", attributes: [.font: font,
            .foregroundColor: NSColor.black, .paragraphStyle: style]))
    }
    return result
}

// 分页绘制PDF；限制最多80页，并保证每一轮都消费正文。
func writePDF(_ input: String, _ output: String) throws {
    let text = styledText(try readText(input))
    var page = CGRect(x: 0, y: 0, width: 595, height: 842)
    guard let context = CGContext(URL(fileURLWithPath: output) as CFURL, mediaBox: &page, nil) else {
        throw DocumentError.invalid("无法创建 PDF")
    }
    defer { context.closePDF() }
    let setter = CTFramesetterCreateWithAttributedString(text)
    let area = CGPath(rect: CGRect(x: 52, y: 54, width: 491, height: 734), transform: nil)
    var offset = 0
    var pages = 0
    while offset < text.length {
        guard pages < 80 else { throw DocumentError.invalid("PDF 超过80页，请拆分文档") }
        context.beginPDFPage(nil)
        let frame = CTFramesetterCreateFrame(setter, CFRange(location: offset, length: 0), area, nil)
        CTFrameDraw(frame, context)
        let used = CTFrameGetVisibleStringRange(frame).length
        context.endPDFPage()
        guard used > 0 else { throw DocumentError.invalid("PDF 排版无法继续") }
        offset += used
        pages += 1
    }
}

// 提取PDF已有文字；扫描件明确提示需要图像识别，不冒充已读到正文。
func extractPDF(_ input: String) throws {
    guard let doc = PDFDocument(url: URL(fileURLWithPath: input)), doc.pageCount <= 200 else {
        throw DocumentError.invalid("PDF 无法读取或超过200页")
    }
    let text = (0..<doc.pageCount).compactMap { doc.page(at: $0)?.string }.joined(separator: "\n")
    print(text.isEmpty ? "[此PDF没有可提取文字，可能是扫描件，需要查看页面图片。]" : String(text.prefix(150_000)))
}

// 生成指定PDF页的PNG，用于扫描件阅读与文档视觉检查。
func previewPDF(_ input: String, _ output: String, _ index: Int) throws {
    guard let doc = PDFDocument(url: URL(fileURLWithPath: input)), index >= 0,
          let page = doc.page(at: index) else { throw DocumentError.invalid("PDF页不存在") }
    let image = page.thumbnail(of: NSSize(width: 1200, height: 1600), for: .mediaBox)
    guard let tiff = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
          let png = bitmap.representation(using: .png, properties: [:]) else {
        throw DocumentError.invalid("无法渲染 PDF 页面")
    }
    try png.write(to: URL(fileURLWithPath: output))
}

// 检查参数后执行指定文档操作，错误输出到stderr且返回失败状态。
func main() throws {
    let args = CommandLine.arguments
    guard args.count >= 3 else { throw DocumentError.invalid("缺少文档操作或输入文件") }
    if args[1] == "pdf-text" { try extractPDF(args[2]); return }
    guard args.count >= 4 else { throw DocumentError.invalid("缺少输出文件") }
    if args[1] == "pdf" { try writePDF(args[2], args[3]); return }
    if args[1] == "preview" { try previewPDF(args[2], args[3], args.count > 4 ? Int(args[4]) ?? -1 : 0); return }
    throw DocumentError.invalid("未知文档操作")
}

do { try main() } catch {
    FileHandle.standardError.write(Data("文档处理失败：\(error)\n".utf8))
    exit(1)
}
