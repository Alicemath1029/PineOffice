import CryptoKit
import Foundation

struct Origin: Equatable {
    let port: Int
    let entry: URL
    init?(_ line: String) {
        guard line.range(of: #"^http://127\.0\.0\.1:[1-9]\d{0,4}/#entry=[A-Za-z0-9_-]{32,128}$"#,
                         options: .regularExpression) != nil,
              let url = URL(string: line), let port = url.port, port <= 65535 else { return nil }
        self.entry = url
        self.port = port
    }
    func allows(_ url: URL) -> Bool {
        url.scheme == "http" && url.host == "127.0.0.1" && url.port == port &&
            url.user == nil && url.password == nil
    }
    func artifact(_ url: URL) -> Bool {
        allows(url) && url.path.range(
            of: #"^/api/workspaces/[a-zA-Z0-9_-]{1,90}/(?:artifacts/[a-zA-Z0-9_-]{1,90}|general/[a-zA-Z0-9_-]{1,90}/[a-f0-9]{64}/download)$"#,
            options: .regularExpression) != nil && url.query == nil && url.fragment == nil
    }
    static func pullRequest(_ url: URL) -> Bool {
        url.absoluteString.range(
            of: #"^https://github\.com/[a-zA-Z0-9-]+/[a-zA-Z0-9_-][a-zA-Z0-9._-]*/pull/[1-9][0-9]*$"#,
            options: .regularExpression) != nil
    }
}

enum UpdateError: Error { case invalid, current }
struct Release: Decodable {
    let version: String
    let arch: String
    let hash: String
    let bytes: Int64
    let url: String
}

struct UpdateTrust {
    let repository: String
    let arch: String
    let key: Curve25519.Signing.PublicKey
    let version: String

    init?(repository: String, arch: String, key: String, version: String) {
        guard repository.range(of: #"^[A-Za-z0-9-]{1,39}/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$"#,
                               options: .regularExpression) != nil,
              arch == "arm64" || arch == "x64",
              let data = Data(base64Encoded: key),
              let checked = try? Curve25519.Signing.PublicKey(rawRepresentation: data) else { return nil }
        self.repository = repository
        self.arch = arch
        self.key = checked
        self.version = version
    }
    var manifest: URL {
        URL(string: "https://github.com/\(repository)/releases/latest/download/PineOffice-\(arch).json")!
    }
    func allows(_ url: URL) -> Bool {
        guard url.scheme == "https", url.user == nil, url.password == nil, url.port == nil else { return false }
        if url.host == "github.com" { return url.path.hasPrefix("/\(repository)/releases/") }
        return ["release-assets.githubusercontent.com","objects.githubusercontent.com"].contains(url.host ?? "")
    }
    private func components(_ value: String) throws -> [Int] {
        guard value.range(of: #"^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$"#,
                          options: .regularExpression) != nil else { throw UpdateError.invalid }
        return value.split(separator: ".").compactMap { Int($0) }
    }

    // Authenticate the bytes signed in the release job before interpreting
    // the JSON. A manifest cannot redirect the updater to another publisher.
    func verify(_ data: Data) throws -> Release {
        struct Envelope: Decodable { let payload: Data; let signature: Data }
        guard data.count <= 16_384 else { throw UpdateError.invalid }
        let envelope = try JSONDecoder().decode(Envelope.self, from: data)
        guard key.isValidSignature(envelope.signature, for: envelope.payload) else { throw UpdateError.invalid }
        let release = try JSONDecoder().decode(Release.self, from: envelope.payload)
        let next = try components(release.version)
        guard release.arch == arch, release.bytes > 0, release.bytes <= 512 * 1024 * 1024,
              release.hash.range(of: #"^[a-f0-9]{64}$"#, options: .regularExpression) != nil,
              release.url == "https://github.com/\(repository)/releases/download/v\(release.version)/PineOffice-\(release.version)-\(arch).dmg"
        else { throw UpdateError.invalid }
        guard try components(version).lexicographicallyPrecedes(next) else { throw UpdateError.current }
        return release
    }
    func verifyFile(_ file: URL, release: Release) throws {
        let values = try file.resourceValues(forKeys:[.fileSizeKey,.isRegularFileKey,.isSymbolicLinkKey])
        guard let size = values.fileSize, size == release.bytes, values.isRegularFile == true,
              values.isSymbolicLink != true else { throw UpdateError.invalid }
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var sha = SHA256()
        var total: Int64 = 0
        while let chunk = try handle.read(upToCount: 512 * 1024), !chunk.isEmpty {
            total += Int64(chunk.count)
            guard total <= release.bytes else { throw UpdateError.invalid }
            sha.update(data: chunk)
        }
        let hash = sha.finalize().map { String(format: "%02x", $0) }.joined()
        guard total == release.bytes, hash == release.hash else { throw UpdateError.invalid }
    }
}

extension UpdateTrust {
    init?(info: [String:Any]) {
        self.init(repository:info["PineReleaseRepository"] as? String ?? "",
                  arch:info["PineArchitecture"] as? String ?? "",
                  key:info["PineReleaseKey"] as? String ?? "",
                  version:info["CFBundleShortVersionString"] as? String ?? "")
    }
}

enum UpdatePaths {
    static let setting = "PineAutomaticUpdates"
    static let files = FileManager.default
    static let home = files.homeDirectoryForCurrentUser
    static let directory = home.appendingPathComponent("Library/Caches/studio.pineoffice.mac/Updates")
    static let active = directory.appendingPathComponent("signed.json")
    static let failed = directory.appendingPathComponent("manual-install")
    static let rollbackName = ".PineOfficeRollbacks"
    static func archive(_ release:Release) -> URL {
        directory.appendingPathComponent("PineOffice-\(release.version)-\(release.arch).dmg")
    }
    static func prepare() throws {
        try files.createDirectory(at:directory,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        guard directory.resolvingSymlinksInPath().path == directory.path else { throw UpdateError.invalid }
    }
    static func exchange(_ installed:URL,_ candidate:URL) throws {
        guard installed.path != candidate.path, installed.pathExtension == "app",
              candidate.pathExtension == "app", installed.resolvingSymlinksInPath().path == installed.path,
              candidate.resolvingSymlinksInPath().path == candidate.path,
              renameatx_np(AT_FDCWD,installed.path,AT_FDCWD,candidate.path,UInt32(RENAME_SWAP)) == 0
        else { throw UpdateError.invalid }
    }
    static func pending(_ trust:UpdateTrust) throws -> Release {
        let values = try active.resourceValues(forKeys:[.fileSizeKey,.isRegularFileKey,.isSymbolicLinkKey])
        guard let bytes = values.fileSize, bytes <= 16384, values.isRegularFile == true,
              values.isSymbolicLink != true else { throw UpdateError.invalid }
        return try trust.verify(Data(contentsOf:active))
    }
}
