import Foundation

// Run only after the native window and its Node service have stopped. This
// helper never elevates privileges or takes file locations from its caller.
@main struct Installer {
    static let files = FileManager.default
    static func main() {
        guard CommandLine.arguments.count == 2, let parent = Int32(CommandLine.arguments[1]),
              parent > 1, getppid() == parent || getppid() == 1 else { exit(1) }
        for _ in 0..<120 {
            if kill(parent,0) != 0 && errno == ESRCH { break }
            Thread.sleep(forTimeInterval:0.5)
        }
        guard kill(parent,0) != 0, errno == ESRCH else { exit(1) }
        do {
            try UpdatePaths.prepare()
            try install()
            try? files.removeItem(at:UpdatePaths.failed)
        } catch {
            try? Data().write(to:UpdatePaths.failed,options:.atomic)
            exit(1)
        }
    }
    static func execute(_ bin:String, _ arguments:[String]) throws {
        let child = Process()
        child.executableURL = URL(fileURLWithPath:bin)
        child.environment = ["PATH":"/usr/bin:/bin:/usr/sbin:/sbin","HOME":UpdatePaths.home.path]
        child.arguments = arguments
        child.standardInput = FileHandle.nullDevice
        child.standardOutput = FileHandle.nullDevice
        child.standardError = FileHandle.nullDevice
        try child.run()
        child.waitUntilExit()
        guard child.terminationStatus == 0 else { throw UpdateError.invalid }
    }
    static func signed(_ app:URL, _ team:String) throws {
        let rule = #"=anchor apple generic and identifier "studio.pineoffice.mac" and certificate leaf[subject.OU] = "\#(team)" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"#
        try execute("/usr/bin/codesign",["--verify","--deep","--strict","-R",rule,app.path])
    }
    static func install() throws {
        let host = URL(fileURLWithPath:CommandLine.arguments[0]).resolvingSymlinksInPath()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let parent = host.deletingLastPathComponent()
        guard host.pathExtension == "app",
              ["/Applications",UpdatePaths.home.appendingPathComponent("Applications").path].contains(parent.path),
              files.isWritableFile(atPath:parent.path),
              let info = Bundle(url:host)?.infoDictionary, let trust = UpdateTrust(info:info),
              let team = info["PineTeam"] as? String,
              team.range(of:#"^[A-Z0-9]{10}$"#,options:.regularExpression) != nil else { throw UpdateError.invalid }
        try signed(host,team)
        let release = try UpdatePaths.pending(trust)
        let image = UpdatePaths.archive(release)
        guard image.resolvingSymlinksInPath().path == image.path else { throw UpdateError.invalid }
        try trust.verifyFile(image,release:release)
        let tmp = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try files.createDirectory(at:tmp,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        let mount = tmp.appendingPathComponent("payload")
        try execute("/usr/bin/hdiutil",["attach",image.path,"-readonly","-nobrowse","-noautoopen","-mountpoint",mount.path])
        defer {
            // Never recursively remove a mount point after a failed detach.
            try? execute("/usr/bin/hdiutil",["detach",mount.path])
            _ = rmdir(mount.path)
            _ = rmdir(tmp.path)
        }
        let source = mount.appendingPathComponent("松屿工作室.app")
        guard source.resolvingSymlinksInPath().path == source.path else { throw UpdateError.invalid }
        try signed(source,team)
        let rollback = parent.appendingPathComponent(UpdatePaths.rollbackName)
        try files.createDirectory(at:rollback,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        guard rollback.resolvingSymlinksInPath().path == rollback.path,
              (try files.attributesOfItem(atPath:rollback.path)[.ownerAccountID] as? NSNumber)?.uint32Value == getuid()
        else { throw UpdateError.invalid }
        let saved = rollback.appendingPathComponent(trust.version+"-"+UUID().uuidString)
        try files.createDirectory(at:saved,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        let staged = saved.appendingPathComponent(host.lastPathComponent)
        var swapped = false
        defer { if !swapped { try? files.removeItem(at:saved) } }
        try execute("/usr/bin/ditto",[source.path,staged.path])
        try signed(staged,team)
        try execute("/usr/sbin/spctl",["--assess","--type","execute",staged.path])
        guard let candidate = Bundle(url:staged)?.infoDictionary,
              let next = UpdateTrust(info:candidate), next.version == release.version, next.arch == trust.arch,
              next.repository == trust.repository, next.key.rawRepresentation == trust.key.rawRepresentation,
              candidate["PineTeam"] as? String == team else { throw UpdateError.invalid }
        // The previous signed bundle moves to the rollback slot in the same
        // filesystem transaction; any failure before this leaves it untouched.
        try UpdatePaths.exchange(host,staged)
        swapped = true
        try? files.removeItem(at:UpdatePaths.active)
        try? files.removeItem(at:image)
    }
}
