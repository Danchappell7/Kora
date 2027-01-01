import ImageIO
import UIKit
import UniformTypeIdentifiers

/// The pictures and files among what was shared. Each is kept for Kanbo as it comes (Shared/Brought.swift), a picture made smaller first.
/// Android's is Taking.java.
struct Taking {
    struct One: Identifiable {
        let file: Brought.One, look: UIImage?   // look: a small one, of a picture
        var id: String { file.id }
    }
    enum No: Error { case cant, big(String, Int) }

    var all: [One] = [], no: [String] = []
    var pictures: Int { all.filter { $0.look != nil }.count }

    /// What the window says about when they're there.
    var later: String? {
        all.isEmpty ? nil : pictures == all.count ? "The picture\(all.count == 1 ? " is" : "s are") added when you next open Kanbo." : "The file\(all.count == 1 ? " is" : "s are") added when you next open Kanbo."
    }

    /// One after the other: a window like this one gets little memory, and the phone closes it when it takes more.
    static func take(_ items: [NSItemProvider], for id: String) async -> Taking {
        var taken = Taking(), pictures = 0, files = 0
        guard !items.isEmpty else { return taken }
        guard let folder = Brought.begin(id) else {
            taken.no = ["This \(await inHand) couldn't keep what you shared. Make some room on it, and share it again."]
            return taken
        }
        for item in items.prefix(Brought.most) {
            let one = UUID().uuidString, to = folder.appendingPathComponent(one)
            do {
                if item.isPicture {
                    let size = try await item.picture(to)
                    taken.all.append(One(file: .init(id: one, name: clean((item.suggestedName as NSString?)?.deletingPathExtension, or: "Picture \(taken.all.count + 1)") + ".jpg", mime: "image/jpeg", size: size), look: Picture.look(to)))
                } else {
                    let (name, mime, size) = try await item.file(to)
                    taken.all.append(One(file: .init(id: one, name: clean(name, or: "File \(taken.all.count + 1)"), mime: mime, size: size), look: nil))
                }
            } catch {
                try? FileManager.default.removeItem(at: to)
                if case No.big(let name, let size) = error {
                    taken.no.append("“\(clean(name, or: "This file"))” is \((size + 1_048_575) / 1_048_576) MB. Kanbo takes files of up to \(Brought.biggest / 1_048_576) MB.")
                } else if item.isPicture { pictures += 1 } else { files += 1 }
            }
        }
        for (count, name) in [(pictures, "picture"), (files, "file")] where count > 0 { taken.no.append("\(count == 1 ? "This \(name)" : "\(count) \(name)s") can't be added. The task can.") }
        if items.count > Brought.most { taken.no.append("Only the first \(Brought.most) are added.") }
        return taken
    }

    /// A name that can be a file's everywhere.
    static func clean(_ name: String?, or other: String) -> String {
        let name = (name ?? "").components(separatedBy: CharacterSet(charactersIn: "/\\:*?\"<>|").union(.controlCharacters)).joined(separator: " ").trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        guard name.count > 120 else { return name.isEmpty ? other : name }
        let end = (name as NSString).pathExtension
        return end.isEmpty || end.count > 10 ? String(name.prefix(120)) : name.prefix(119 - end.count) + "." + end
    }
}

extension NSItemProvider {
    private func has(_ kind: UTType) -> Bool { hasItemConformingToTypeIdentifier(kind.identifier) }

    var isPicture: Bool { has(.image) }
    /// Not an address, and not words somebody has selected: those are what the task is called.
    var isFile: Bool { isPicture || has(.fileURL) || (!has(.url) && !has(.plainText) && kind != nil) }

    /// What it's given as, when that's the contents of a file.
    private var kind: String? {
        registeredTypeIdentifiers.first { name in
            guard let type = UTType(name) else { return false }
            return type.conforms(to: .data) && ![UTType.url, .html, .rtf, .rtfd, .flatRTFD, .propertyList].contains { type.conforms(to: $0) }
        }
    }

    /// A smaller copy of it at `to`, and how big that is.
    func picture(_ to: URL) async throws -> Int {
        let name = registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .image) == true } ?? UTType.image.identifier
        if let size = try? await opened(name, { try Picture.smaller(CGImageSourceCreateWithURL($0 as CFURL, nil), to) }) { return size }
        // (some apps have it in their memory only, and no file of it)
        let found = try await loadItem(forTypeIdentifier: name)
        if let at = found as? URL { return try reach(at) { try Picture.smaller(CGImageSourceCreateWithURL(at as CFURL, nil), to) } }
        if let data = (found as? Data) ?? (found as? UIImage)?.jpegData(compressionQuality: 0.95) { return try Picture.smaller(CGImageSourceCreateWithData(data as CFData, nil), to) }
        throw Taking.No.cant
    }

    /// A copy of it at `to`, unless it's more than Kanbo takes.
    func file(_ to: URL) async throws -> (name: String, mime: String, size: Int) {
        func copy(_ from: URL) throws -> (name: String, mime: String, size: Int) {
            let about = try from.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]), name = from.lastPathComponent
            guard about.isRegularFile == true, let size = about.fileSize, size > 0 else { throw Taking.No.cant }   // (a folder, or a page that's a folder inside)
            guard size <= Brought.biggest else { throw Taking.No.big(name, size) }
            try FileManager.default.copyItem(at: from, to: to)
            return (name, UTType(filenameExtension: from.pathExtension)?.preferredMIMEType ?? "application/octet-stream", size)
        }
        if let kind {
            do { return try await opened(kind, copy) } catch let no as Taking.No { throw no } catch { /* then by its address */ }
        }
        guard has(.fileURL), let at = try await loadItem(forTypeIdentifier: UTType.fileURL.identifier) as? URL else { throw Taking.No.cant }
        return try reach(at) { try copy(at) }
    }

    /// (the phone takes the file away again as soon as `use` is over)
    private func opened<T>(_ kind: String, _ use: @escaping (URL) throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { done in
            _ = loadFileRepresentation(forTypeIdentifier: kind) { at, why in
                done.resume(with: Result { guard let at else { throw why ?? Taking.No.cant }; return try use(at) })
            }
        }
    }
    private func reach<T>(_ at: URL, _ use: () throws -> T) rethrows -> T {
        let mine = at.startAccessingSecurityScopedResource()
        defer { if mine { at.stopAccessingSecurityScopedResource() } }
        return try use()
    }
}

/// A picture as Kanbo keeps it: at most 2,048 across, upright, and without where and with what it was taken. It's read small from the start,
/// never whole.
enum Picture {
    static let longest = 2048

    private static func small(_ from: CGImageSource, _ most: Int) -> CGImage? {
        CGImageSourceCreateThumbnailAtIndex(from, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: most
        ] as [CFString: Any] as CFDictionary)
    }

    static func smaller(_ from: CGImageSource?, _ to: URL) throws -> Int {
        guard let from, var picture = small(from, longest), let file = CGImageDestinationCreateWithURL(to as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { throw Taking.No.cant }
        // a JPEG can't be seen through: what was clear is white, as on the page it came from
        if ![.none, .noneSkipFirst, .noneSkipLast].contains(picture.alphaInfo), let space = CGColorSpace(name: CGColorSpace.sRGB),
           let paper = CGContext(data: nil, width: picture.width, height: picture.height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) {
            let all = CGRect(x: 0, y: 0, width: picture.width, height: picture.height)
            paper.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
            paper.fill(all)
            paper.draw(picture, in: all)
            picture = paper.makeImage() ?? picture
        }
        // (only the picture is handed on: what was written about it stays behind)
        CGImageDestinationAddImage(file, picture, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        guard CGImageDestinationFinalize(file), let size = try to.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 0 else { throw Taking.No.cant }
        return size
    }

    static func look(_ at: URL) -> UIImage? { CGImageSourceCreateWithURL(at as CFURL, nil).flatMap { small($0, 200) }.map { UIImage(cgImage: $0) } }
}
