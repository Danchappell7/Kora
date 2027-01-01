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
                let came = item.isPicture ? try await item.picture(to) : try await item.file(to), number = taken.all.count + 1
                if let type = came.picture {
                    guard let look = Picture.look(to) else { throw No.cant }   // (it was broken)
                    let name = clean((came.name as NSString?)?.deletingPathExtension, or: "Picture \(number)") + (type == .png ? ".png" : ".jpg")
                    taken.all.append(One(file: .init(id: one, name: name, mime: type == .png ? "image/png" : "image/jpeg", size: came.size), look: look))
                } else {
                    taken.all.append(One(file: .init(id: one, name: clean(came.name, or: "File \(number)"), mime: came.mime, size: came.size), look: nil))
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

/// One that's at its place now. `picture`: it is one, of this kind.
struct Came { var name: String?, mime = "", size = 0, picture: UTType? }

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

    /// A smaller copy of it at `to`.
    func picture(_ to: URL) async throws -> Came {
        let name = registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .image) == true } ?? UTType.image.identifier, called = suggestedName
        func smaller(_ data: Data) throws -> Came { try Picture.smaller(data, to, called) }
        do { return try await opened(name) { try smaller(Data(contentsOf: $0, options: .alwaysMapped)) } } catch let no as Taking.No { if case .big = no { throw no } } catch { /* then another way */ }
        // (some apps have it in their memory only, and no file of it)
        let found = try await loadItem(forTypeIdentifier: name)
        if let at = found as? URL { return try reach(at) { try smaller(Data(contentsOf: at, options: .alwaysMapped)) } }
        if let data = (found as? Data) ?? (found as? UIImage)?.jpegData(compressionQuality: 0.95) { return try smaller(data) }
        throw Taking.No.cant
    }

    /// A copy of it at `to`, unless it's more than Kanbo takes. An app needn't say that it's a picture (it can give no more than an address):
    /// the file itself is asked, or its place would go along.
    func file(_ to: URL) async throws -> Came {
        func copy(_ from: URL) throws -> Came {
            let about = try from.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]), name = from.lastPathComponent
            guard about.isRegularFile == true, let size = about.fileSize, size > 0 else { throw Taking.No.cant }   // (a folder, or a page that's a folder inside)
            if Picture.isOne(from) { return try Picture.smaller(Data(contentsOf: from, options: .alwaysMapped), to, name) }
            guard size <= Brought.biggest else { throw Taking.No.big(name, size) }
            try FileManager.default.copyItem(at: from, to: to)
            return Came(name: name, mime: UTType(filenameExtension: from.pathExtension)?.preferredMIMEType ?? "application/octet-stream", size: size)
        }
        if let kind {
            do { return try await opened(kind, copy) } catch let no as Taking.No { throw no } catch { /* then by its address */ }
        }
        guard has(.fileURL) else { throw Taking.No.cant }
        // (an address comes as one, or as the letters of one)
        let found = try await loadItem(forTypeIdentifier: UTType.fileURL.identifier)
        guard let at = found as? URL ?? (found as? Data).flatMap({ URL(dataRepresentation: $0, relativeTo: nil) }), at.isFileURL else { throw Taking.No.cant }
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

/// A picture as Kanbo keeps it: at most 2,048 across, upright, and without where and with what it was taken. A long one (a whole conversation
/// in one screenshot) stays as wide as it was, or nobody could read it. Android's rules are in Taking.java: what comes out looks the same.
/// This window may have about 120 MB of memory, and the phone closes it when it takes more: so nothing large is ever in it whole.
enum Picture {
    static let longest = 2048
    /// The dots that may be unpacked at once. (What the phone needs for each, with what it's made into, is about 12 bytes)
    static let most = 5_500_000

    /// How long its longer side is asked for; 0 when it's too much to be drawn again, and is copied as it is. The phone unpacks a picture at a
    /// half, a quarter or an eighth of its size when that's still as large as what's asked for, and otherwise whole, to shrink it afterwards: 2,048 of
    /// a 4,032 long JPEG takes three times as much as 2,016. So that half is asked for. (A HEIC is unpacked in pieces, and needs none of this.
    /// Anything else is read at its half only for something smaller than that)
    static func asked(_ wide: Int, _ high: Int, jpeg: Bool, heic: Bool) -> Int {
        let long = max(wide, high), short = min(wide, high), dots = wide * high, less = jpeg || heic ? 0 : 1
        var part = 1
        if long * 2 > short * 5 {
            while part < 8 && short / (part * 2) >= 900 { part *= 2 }
            return part > 1 && dots / (part * part) <= most ? long / part - less : 0
        }
        if long <= longest || heic { return longest }
        while part < 8 && long / (part * 2) >= longest + less { part *= 2 }
        return dots / (part * part) <= most ? longest : long / (part * 2) - less
    }

    private static func source(_ data: Data) -> CGImageSource? { CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) }
    private static func about(_ from: CGImageSource) -> (wide: Int, high: Int, turned: Int)? {
        guard let all = CGImageSourceCopyPropertiesAtIndex(from, 0, nil) as? [CFString: Any], let wide = all[kCGImagePropertyPixelWidth] as? Int, let high = all[kCGImagePropertyPixelHeight] as? Int, wide > 0, high > 0 else { return nil }
        return (wide, high, all[kCGImagePropertyOrientation] as? Int ?? 1)
    }
    private static func small(_ from: CGImageSource, _ most: Int) -> CGImage? {
        CGImageSourceCreateThumbnailAtIndex(from, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: most
        ] as [CFString: Any] as CFDictionary)
    }

    static func isOne(_ at: URL) -> Bool {
        guard let from = CGImageSourceCreateWithURL(at as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary), let type = CGImageSourceGetType(from).flatMap({ UTType($0 as String) }) else { return false }
        return type.conforms(to: .image) && about(from) != nil
    }

    static func smaller(_ data: Data, _ to: URL, _ name: String?) throws -> Came {
        guard let from = source(data), let about = about(from) else { throw Taking.No.cant }
        let type = CGImageSourceGetType(from) as String?, jpeg = type == UTType.jpeg.identifier, heic = type == UTType.heic.identifier || type == UTType.heif.identifier
        let long = asked(about.wide, about.high, jpeg: jpeg, heic: heic)
        if long == 0, data.count <= Brought.biggest, let kind = try Bare.copy(data, to, turned: about.turned) { return Came(name: name, size: try size(to), picture: kind) }
        // (written as it's read, a piece at a time; but of some kinds the phone unpacks all of it first)
        guard long > 0 || jpeg || heic || about.wide * about.high <= 15_000_000 else { throw data.count > Brought.biggest ? Taking.No.big(name ?? "", data.count) : .cant }
        guard let picture = long > 0 ? small(from, long) : CGImageSourceCreateImageAtIndex(from, 0, [kCGImageSourceShouldCache: false] as CFDictionary),
              let file = CGImageDestinationCreateWithURL(to as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { throw Taking.No.cant }
        // only the picture is handed on: what was written about it stays behind. (A JPEG can't be seen through: what was clear is white, as on the page it came from)
        var how: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: 0.8, kCGImageDestinationBackgroundColor: CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)]
        if long == 0 { how[kCGImagePropertyOrientation] = about.turned }
        CGImageDestinationAddImage(file, picture, how as CFDictionary)
        guard CGImageDestinationFinalize(file) else { throw Taking.No.cant }
        let much = try size(to)
        guard much <= Brought.biggest else { throw Taking.No.big(name ?? "", much) }
        return Came(name: name, size: much, picture: .jpeg)
    }

    private static func size(_ of: URL) throws -> Int {
        guard let size = try of.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 0 else { throw Taking.No.cant }
        return size
    }

    /// (of a long one as much as makes 200 across: the window shows its middle)
    static func look(_ at: URL) -> UIImage? {
        guard let from = CGImageSourceCreateWithURL(at as CFURL, nil), let about = about(from) else { return nil }
        return small(from, min(2000, 200 * max(about.wide, about.high) / min(about.wide, about.high))).map { UIImage(cgImage: $0) }
    }
}

/// A PNG or a JPEG, piece by piece from one file into another, and only the pieces that make the picture: no place, camera, name or note, and
/// nothing that was put behind it. It's never unpacked. (ImageIO can copy one too, but leaves the place in a PNG.)
enum Bare {
    private static let png: Set<String> = ["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "cICP", "sBIT"]

    /// nil: it's neither, or not put together as it should be.
    static func copy(_ from: Data, _ to: URL, turned: Int) throws -> UTType? {
        let pieces: (UTType, [Range<Int>], Int)? = from.withUnsafeBytes { bytes in
            if bytes.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) { return turned == 1 ? pngs(bytes).map { (.png, $0, 0) } : nil }
            return bytes.starts(with: [0xFF, 0xD8]) ? jpegs(bytes).map { (.jpeg, $0.0, $0.1) } : nil
        }
        guard let (type, all, head) = pieces, FileManager.default.createFile(atPath: to.path, contents: nil) else { return nil }
        let out = try FileHandle(forWritingTo: to)
        defer { try? out.close() }
        for (i, piece) in all.enumerated() {
            // which way up it is, is all that's said about it
            if type == .jpeg, i == head, turned != 1 { try out.write(contentsOf: Data([0xFF, 0xE1, 0, 34] + Array("Exif\0\0MM\0*\0\0\0\u{8}\0\u{1}\u{1}\u{12}\0\u{3}\0\0\0\u{1}\0".utf8) + [UInt8(clamping: turned), 0, 0, 0, 0, 0, 0])) }
            try out.write(contentsOf: from[from.startIndex + piece.lowerBound ..< from.startIndex + piece.upperBound])
        }
        return type
    }

    private static func pngs(_ bytes: UnsafeRawBufferPointer) -> [Range<Int>]? {
        var all = [0..<8], at = 8
        while at + 12 <= bytes.count {
            let long = bytes[at..<at + 4].reduce(0) { $0 << 8 | Int($1) }, name = String(decoding: bytes[at + 4..<at + 8], as: UTF8.self), end = at + 12 + long
            guard end <= bytes.count else { return nil }
            if png.contains(name) { all.append(at..<end) }
            if name == "IEND" { return all }
            at = end
        }
        return nil
    }

    /// …and before which of them something about it belongs.
    private static func jpegs(_ bytes: UnsafeRawBufferPointer) -> ([Range<Int>], Int)? {
        var all = [0..<2], at = 2, head = 1
        func says(_ word: String) -> Bool { at + 4 + word.utf8.count <= bytes.count && bytes[(at + 4)...].starts(with: word.utf8) }
        while at + 4 <= bytes.count || (at + 2 == bytes.count && bytes[at + 1] == 0xD9) {
            guard bytes[at] == 0xFF else { return nil }
            let kind = bytes[at + 1]
            if kind == 0xFF { at += 1; continue }   // (one more, to fill up)
            if kind == 0xD9 { return (all + [at..<at + 2], head) }
            var end = at + 2 + Int(bytes[at + 2]) << 8 + Int(bytes[at + 3])
            guard end >= at + 4, end <= bytes.count else { return nil }
            if kind == 0xDA {
                // the picture itself: up to the next thing that's said, which is no zero and no mark of its own
                while end + 1 < bytes.count, bytes[end] != 0xFF || bytes[end + 1] == 0 || (0xD0...0xD7).contains(bytes[end + 1]) { end += 1 }
                guard end + 1 < bytes.count else { return (all + [at..<bytes.count], head) }   // (it was cut short: it stays as it is)
            }
            switch kind {
            case 0xE0 where says("JFIF\0"): all.append(at..<end); if all.count == 2 { head = 2 }
            case 0xE2 where says("ICC_PROFILE\0"), 0xEE where says("Adobe"): all.append(at..<end)
            case 0xE0...0xEF, 0xFE: break
            default: all.append(at..<end)
            }
            at = end
        }
        return nil
    }
}
